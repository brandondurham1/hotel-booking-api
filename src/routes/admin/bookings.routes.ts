import { Router } from 'express';
import { z } from 'zod';
import { currentUser } from '../../middleware/auth.js';
import { HotelBooking, HOTEL_BOOKING_STATUS } from '../../models/index.js';
import { cancelHotelBooking, publicBooking, syncFromSupplier } from '../../services/hotelBooking.service.js';
import { HttpError } from '../../utils/httpError.js';
import { round2 } from '../../utils/number.js';
import { toObjectId } from '../../utils/objectId.js';

/** Hotel reservations made through the supplier. */
export const bookingsRoutes = Router();

bookingsRoutes.get('/hotel-bookings', async (req, res) => {
  const q = z.object({ status: z.enum(HOTEL_BOOKING_STATUS).optional(), guest: z.string().optional() }).parse(req.query);
  const filter: Record<string, unknown> = {};
  if (q.status) filter.status = q.status;
  if (q.guest) filter.guest = toObjectId(q.guest);
  const [list, totals] = await Promise.all([
    HotelBooking.find(filter).sort({ createdAt: -1 }).limit(500).populate('guest', 'name email').lean(),
    HotelBooking.aggregate([{ $group: { _id: { status: '$status', currency: '$currency' }, n: { $sum: 1 }, amount: { $sum: '$price' } } }]),
  ]);
  res.json({
    bookings: list.map((b) => {
      const g = b.guest as unknown as { _id: unknown; name: string; email: string } | null;
      return { ...publicBooking(b), guest: g ? { id: String(g._id), name: g.name, email: g.email } : null };
    }),
    totals: totals.map((t) => ({ status: t._id.status, currency: t._id.currency, count: t.n, amount: round2(t.amount) })),
  });
});

async function hotelBooking(id: string) {
  const b = await HotelBooking.findById(toObjectId(id));
  if (!b) throw new HttpError(404, 'Booking not found.');
  return b;
}

bookingsRoutes.post('/hotel-bookings/:id/sync', async (req, res) => {
  res.json(publicBooking(await syncFromSupplier(await hotelBooking(String(req.params.id)))));
});

bookingsRoutes.post('/hotel-bookings/:id/cancel', async (req, res) => {
  const b = await hotelBooking(String(req.params.id));
  res.json(publicBooking(await cancelHotelBooking(req, b, `staff (${currentUser(req).name})`)));
});
