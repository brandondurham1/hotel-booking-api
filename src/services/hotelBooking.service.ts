import type { Request } from 'express';
import { config } from '../config/index.js';
import * as supplier from '../integrations/liteapi.js';
import { HotelBooking, User } from '../models/index.js';
import { HttpError } from '../utils/httpError.js';
import { track } from './activity.service.js';
import { tierFor } from './onboarding.service.js';

type BookingDoc = InstanceType<typeof HotelBooking>;

const PUBLIC_FIELDS = [
  'status', 'hotelId', 'hotelName', 'hotelPhoto', 'address', 'city', 'country', 'checkin', 'checkout', 'adults', 'childrenAges',
  'roomName', 'boardName', 'price', 'currency', 'refundable', 'freeCancelUntil', 'holder', 'paymentMode', 'supplierBookingId',
  'hotelConfirmationCode', 'cancellation', 'error', 'sandbox', 'createdAt', 'updatedAt',
] as const;

/** The booking as the app/console may see it — never includes payment secrets. */
export function publicBooking(b: BookingDoc | Record<string, unknown>) {
  const o = ('toObject' in b && typeof b.toObject === 'function' ? b.toObject() : b) as Record<string, unknown>;
  const out: Record<string, unknown> = { id: String(o._id) };
  for (const k of PUBLIC_FIELDS) out[k] = o[k];
  return out;
}

/** Loyalty: 1 point per currency unit of a confirmed stay; taken back on cancellation. */
export async function adjustPoints(userId: unknown, delta: number) {
  if (!delta) return;
  const u = await User.findByIdAndUpdate(userId, { $inc: { points: delta } }, { new: true });
  if (!u) return;
  if (u.points < 0) u.points = 0;
  u.tier = tierFor(u.points);
  await u.save();
}

export const nights =(checkin: string, checkout: string) => Math.round((Date.parse(checkout) - Date.parse(checkin)) / 86_400_000);

/**
 * Turns a prebooked (and, in card mode, paid) offer into a confirmed reservation with the supplier.
 * Safe to call repeatedly: only one caller moves the booking out of "Awaiting payment".
 */
export async function finalizeBooking(req: Request, id: string) {
  const claimed = await HotelBooking.findOneAndUpdate({ _id: id, status: 'Awaiting payment' }, { status: 'Processing', error: '' }, { new: true }).select('+transactionId');
  if (!claimed) {
    const current = await HotelBooking.findById(id);
    if (!current) throw new HttpError(404, 'Booking not found.');
    return current;
  }
  const user = await User.findById(claimed.guest).lean();
  const who = user ?? { _id: claimed.guest, name: claimed.guestName };
  try {
    const res = await supplier.book({
      prebookId: claimed.prebookId!,
      clientReference: String(claimed._id),
      holder: claimed.holder as supplier.Person,
      payment: claimed.paymentMode === 'account' ? { method: 'ACC_CREDIT_CARD' } : { method: 'TRANSACTION_ID', transactionId: claimed.transactionId! },
    });
    claimed.status = res.status === 'CONFIRMED' ? 'Confirmed' : 'Failed';
    claimed.supplierBookingId = res.bookingId;
    claimed.hotelConfirmationCode = res.hotelConfirmationCode ?? '';
    if (res.price) claimed.price = Number(res.price);
    if (res.status !== 'CONFIRMED') claimed.error = `Supplier returned status ${res.status}.`;
    await claimed.save();
    if (claimed.status === 'Confirmed') await adjustPoints(claimed.guest, Math.round(claimed.price ?? 0));
    track(req, who, claimed.status === 'Confirmed' ? 'booking_confirmed' : 'booking_failed',
      `${claimed.status === 'Confirmed' ? 'Booked' : 'Booking failed at'} ${claimed.hotelName} · ${claimed.checkin} → ${claimed.checkout} · ${claimed.currency} ${claimed.price}`,
      { bookingId: String(claimed._id), supplierBookingId: res.bookingId, hotelId: claimed.hotelId, price: claimed.price, currency: claimed.currency });
  } catch (err) {
    const message = (err as Error).message;
    // Card mode: usually the payment wasn't completed yet — let the customer retry the payment form.
    // Account mode: nothing the customer can do, so it is final.
    claimed.status = claimed.paymentMode === 'sdk' ? 'Awaiting payment' : 'Failed';
    claimed.error = message;
    await claimed.save();
    track(req, who, 'booking_failed', `Booking not completed at ${claimed.hotelName}: ${message}`, { bookingId: String(claimed._id), hotelId: claimed.hotelId });
  }
  return claimed;
}

/** Cancels with the supplier (refund per the rate's policy) or drops an unpaid hold. */
export async function cancelHotelBooking(req: Request, b: BookingDoc, by: string) {
  if (b.status === 'Awaiting payment' || b.status === 'Failed') {
    b.status = 'Cancelled';
    b.cancellation = { fee: 0, refund: 0, currency: b.currency ?? undefined, at: new Date(), by };
  } else if (b.status === 'Confirmed' && b.supplierBookingId) {
    const r = await supplier.cancelBooking(b.supplierBookingId);
    await adjustPoints(b.guest, -Math.round(b.price ?? 0));
    b.status = 'Cancelled';
    b.cancellation = { fee: Number(r.cancellation_fee ?? 0), refund: Number(r.refund_amount ?? 0), currency: r.currency ?? b.currency ?? undefined, at: new Date(), by };
  } else {
    throw new HttpError(400, `A ${b.status.toLowerCase()} booking cannot be cancelled.`);
  }
  await b.save();
  const user = await User.findById(b.guest).lean();
  track(req, user ?? { _id: b.guest, name: b.guestName }, 'booking_cancelled',
    `Cancelled ${b.hotelName} (${b.checkin}) by ${by}${b.cancellation?.refund ? ` · refund ${b.cancellation.currency} ${b.cancellation.refund}` : ''}`,
    { bookingId: String(b._id), fee: b.cancellation?.fee, refund: b.cancellation?.refund });
  return b;
}

/** Pulls the latest status / hotel confirmation code from the supplier. */
export async function syncFromSupplier(b: BookingDoc) {
  if (!b.supplierBookingId) return b;
  const s = await supplier.getBooking(b.supplierBookingId);
  if (s.hotelConfirmationCode) b.hotelConfirmationCode = s.hotelConfirmationCode;
  if (/CANCEL/i.test(s.status) && b.status !== 'Cancelled') b.status = 'Cancelled';
  await b.save();
  return b;
}

/** Origin the customer's browser can reach this server on (for the hosted payment page). */
export const publicOrigin = (req: Request) => config.publicUrl || `${req.protocol}://${req.get('host')}`;
