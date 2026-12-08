import { Router, type Request } from 'express';
import { z } from 'zod';
import { randomBytes } from 'node:crypto';
import { config } from '../../config/index.js';
import * as supplier from '../../integrations/liteapi.js';
import { currentUser, requireAuth } from '../../middleware/auth.js';
import { HotelBooking } from '../../models/index.js';
import { track } from '../../services/activity.service.js';
import { cancelHotelBooking, finalizeBooking, nights, publicBooking, publicOrigin } from '../../services/hotelBooking.service.js';
import { HttpError } from '../../utils/httpError.js';
import { toObjectId } from '../../utils/objectId.js';

/** Real hotel search & reservations for signed-in customers. Mounted at /api/hotels. */
export const hotelsRoutes = Router();
hotelsRoutes.use(requireAuth('guest'));

const bookingId = (id: string) => toObjectId(id, 'Booking not found.');

// ---------- Stay parameters (shared by search, rates and booking) ----------
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates must be YYYY-MM-DD.');
const stayShape = {
  checkin: ymd,
  checkout: ymd,
  adults: z.coerce.number().int().min(1).max(8).default(2),
  // "8,12" in a query string, or [8, 12] in a JSON body
  children: z.preprocess(
    (v) => (typeof v === 'string' ? v.split(',').filter(Boolean).map(Number) : v ?? []),
    z.array(z.number().int().min(0).max(17)).max(4),
  ),
  currency: z.string().trim().length(3).toUpperCase().optional(),
  nationality: z.string().trim().length(2).toUpperCase().optional(),
};
function toStay(v: { checkin: string; checkout: string; adults: number; children: number[]; currency?: string; nationality?: string }): supplier.StayQuery {
  const today = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10); // allow "today" in any timezone
  if (v.checkin < today) throw new HttpError(400, 'Check-in date is in the past.');
  const n = nights(v.checkin, v.checkout);
  if (!(n >= 1)) throw new HttpError(400, 'Check-out must be after check-in.');
  if (n > 30) throw new HttpError(400, 'Stays are limited to 30 nights.');
  return { checkin: v.checkin, checkout: v.checkout, adults: v.adults, childrenAges: v.children, currency: v.currency ?? config.hotels.currency, nationality: v.nationality ?? config.hotels.defaultNationality };
}

// ---------- Catalog ----------
hotelsRoutes.get('/config', (_req, res) => {
  res.json({ enabled: !!config.hotels.apiKey, sandbox: supplier.isSandbox(), paymentMode: config.hotels.paymentMode, currency: config.hotels.currency });
});

hotelsRoutes.get('/countries', async (_req, res) => {
  res.json(await supplier.listCountries());
});

hotelsRoutes.get('/cities', async (req, res) => {
  const country = z.string().trim().length(2).toUpperCase().parse(req.query.country);
  res.json(await supplier.listCities(country));
});

/** Search by GPS position (?lat&lng&radius km) or by country (+ optional city). */
hotelsRoutes.get('/search', async (req, res) => {
  const q = z.object({
    ...stayShape,
    lat: z.coerce.number().min(-90).max(90).optional(),
    lng: z.coerce.number().min(-180).max(180).optional(),
    radius: z.coerce.number().min(1).max(100).default(10),
    country: z.string().trim().length(2).toUpperCase().optional(),
    city: z.string().trim().max(80).optional(),
    minStars: z.coerce.number().int().min(1).max(5).optional(),
    limit: z.coerce.number().int().min(1).max(40).default(40),
    place: z.string().trim().max(120).optional(), // human label from the app, for the activity log
  }).parse(req.query);
  const stay = toStay(q);
  let where: supplier.Where;
  if (q.lat != null && q.lng != null) where = { kind: 'near', lat: q.lat, lng: q.lng, radiusKm: q.radius };
  else if (q.country && q.city) where = { kind: 'city', countryCode: q.country, cityName: q.city };
  else if (q.country) where = { kind: 'country', countryCode: q.country };
  else throw new HttpError(400, 'Choose a destination or use your current location.');

  const hotels = await supplier.searchHotels(where, stay, { minStars: q.minStars, limit: q.limit });
  const label = where.kind === 'near' ? `near ${q.place || `${q.lat!.toFixed(3)}, ${q.lng!.toFixed(3)}`} (${q.radius} km)` : [q.city, q.country].filter(Boolean).join(', ');
  const available = hotels.filter((h) => h.price != null).length;
  track(req, currentUser(req), 'hotel_search', `Searched hotels ${label} · ${stay.checkin} → ${stay.checkout} · ${stay.adults} adult${stay.adults > 1 ? 's' : ''}${stay.childrenAges.length ? ` + ${stay.childrenAges.length} child` : ''} · ${available} available`,
    { mode: where.kind, country: q.country, city: q.city, radiusKm: where.kind === 'near' ? q.radius : undefined, place: q.place, ...stay, results: hotels.length, available },
    where.kind === 'near' ? { lat: q.lat!, lng: q.lng! } : undefined);
  res.json({ nights: nights(stay.checkin, stay.checkout), currency: stay.currency, hotels });
});

// ---------- My reservations (before /:hotelId so "bookings" isn't read as a hotel id) ----------
hotelsRoutes.get('/bookings', async (req, res) => {
  const list = await HotelBooking.find({ guest: currentUser(req)._id }).sort({ checkin: -1, createdAt: -1 }).limit(100);
  res.json(list.map(publicBooking));
});

async function myBooking(req: Request) {
  const b = await HotelBooking.findOne({ _id: bookingId(String(req.params.id)), guest: currentUser(req)._id });
  if (!b) throw new HttpError(404, 'Booking not found.');
  return b;
}

hotelsRoutes.get('/bookings/:id', async (req, res) => {
  res.json(publicBooking(await myBooking(req)));
});

/** Called by the app when the payment window closes; confirms the reservation if payment went through. */
hotelsRoutes.post('/bookings/:id/finalize', async (req, res) => {
  const b = await myBooking(req);
  res.json(publicBooking(await finalizeBooking(req, String(b._id))));
});

/** Re-open the hosted payment form for an unpaid booking. */
hotelsRoutes.post('/bookings/:id/pay', async (req, res) => {
  const b = await HotelBooking.findOne({ _id: bookingId(String(req.params.id)), guest: currentUser(req)._id }).select('+payToken');
  if (!b) throw new HttpError(404, 'Booking not found.');
  if (b.status !== 'Awaiting payment' || b.paymentMode !== 'sdk') throw new HttpError(400, 'This booking is not waiting for payment.');
  res.json({ paymentUrl: `${publicOrigin(req)}/pay/${b._id}?t=${b.payToken}` });
});

hotelsRoutes.post('/bookings/:id/cancel', async (req, res) => {
  const b = await myBooking(req);
  res.json(publicBooking(await cancelHotelBooking(req, b, 'customer')));
});

// ---------- Book ----------
const ALLOWED_RETURN = ['azurebay:', 'exp:', 'exps:', 'http:', 'https:'];
hotelsRoutes.post('/book', async (req, res) => {
  const body = z.object({
    ...stayShape,
    hotelId: z.string().trim().min(1).max(40),
    offerId: z.string().trim().min(1).max(4000),
    /** Total the customer saw; the booking stops if the final price is higher. */
    expectedPrice: z.number().positive(),
    holder: z.object({
      firstName: z.string().trim().min(1, 'Enter the first name.').max(60),
      lastName: z.string().trim().min(1, 'Enter the last name.').max(60),
      email: z.string().trim().toLowerCase().email('Enter a valid email address.'),
      phone: z.string().trim().min(5, 'Enter a phone number the hotel can reach.').max(30),
    }),
    /** Deep link the payment page sends the customer back to (the app). */
    returnUrl: z.string().url().max(500).optional(),
  }).parse(req.body);
  const stay = toStay(body);
  if (body.returnUrl && !ALLOWED_RETURN.includes(new URL(body.returnUrl).protocol)) throw new HttpError(400, 'Invalid return link.');
  const mode = config.hotels.paymentMode;
  const user = currentUser(req);

  const [hotel, pb] = await Promise.all([
    supplier.hotelDetails(body.hotelId).catch(() => null),
    supplier.prebook(body.offerId, mode === 'sdk'),
  ]);
  if (pb.price > body.expectedPrice + 0.5) {
    throw new HttpError(409, `The price for this room changed to ${pb.currency} ${pb.price.toFixed(2)} (was ${body.expectedPrice.toFixed(2)}). Please review the room again.`);
  }
  if (mode === 'sdk' && (!pb.secretKey || !pb.transactionId)) throw new HttpError(502, 'The hotel supplier did not open a payment session. Please try again.');

  const booking = await HotelBooking.create({
    guest: user._id, guestName: user.name, status: 'Awaiting payment',
    hotelId: body.hotelId, hotelName: hotel?.name ?? body.hotelId, hotelPhoto: hotel?.photo, address: hotel?.address, city: hotel?.city, country: hotel?.country,
    checkin: stay.checkin, checkout: stay.checkout, adults: stay.adults, childrenAges: stay.childrenAges,
    roomName: pb.roomName, boardName: pb.boardName, price: pb.price, currency: pb.currency, refundable: pb.refundable, freeCancelUntil: pb.freeCancelUntil,
    holder: body.holder, paymentMode: mode, offerId: body.offerId, prebookId: pb.prebookId,
    transactionId: pb.transactionId, paymentSecret: pb.secretKey, payToken: randomBytes(24).toString('base64url'), returnUrl: body.returnUrl,
    sandbox: supplier.isSandbox(),
  });
  track(req, user, 'booking_started', `Started booking ${booking.hotelName} · ${pb.roomName ?? 'room'} · ${stay.checkin} → ${stay.checkout} · ${pb.currency} ${pb.price}`,
    { bookingId: String(booking._id), hotelId: body.hotelId, price: pb.price, currency: pb.currency, mode });

  if (mode === 'account') {
    const done = await finalizeBooking(req, String(booking._id));
    res.status(201).json({ booking: publicBooking(done) });
    return;
  }
  res.status(201).json({ booking: publicBooking(booking), paymentUrl: `${publicOrigin(req)}/pay/${booking._id}?t=${booking.payToken}` });
});

// ---------- One hotel ----------
hotelsRoutes.get('/:hotelId', async (req, res) => {
  const h = await supplier.hotelDetails(String(req.params.hotelId));
  track(req, currentUser(req), 'hotel_view', `Viewed ${h.name}${h.city ? `, ${h.city}` : ''}`, { hotelId: h.id, city: h.city, country: h.country });
  res.json(h);
});

hotelsRoutes.post('/:hotelId/rates', async (req, res) => {
  const stay = toStay(z.object(stayShape).parse(req.body));
  const hotelId = String(req.params.hotelId);
  const [offers, hotel] = await Promise.all([supplier.hotelRates(hotelId, stay), supplier.hotelDetails(hotelId).catch(() => null)]);
  track(req, currentUser(req), 'rates_check', `Checked rooms at ${hotel?.name ?? hotelId} · ${stay.checkin} → ${stay.checkout} · ${offers.length} offers${offers[0] ? ` from ${offers[0].currency} ${offers[0].price}` : ''}`,
    { hotelId, ...stay, offers: offers.length, from: offers[0]?.price });
  res.json({ nights: nights(stay.checkin, stay.checkout), offers });
});
