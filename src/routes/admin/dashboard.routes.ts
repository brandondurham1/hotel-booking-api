import { Router } from 'express';
import { type PipelineStage } from 'mongoose';
import { config } from '../../config/index.js';
import { User, Conversation, Message, Ticket, HotelBooking, Activity } from '../../models/index.js';
import { STAFF_KEY, SUPPORT_KINDS, lastRead } from '../../services/chat.service.js';
import { publicBooking } from '../../services/hotelBooking.service.js';
import { round2 } from '../../utils/number.js';
import { DAY, startOfDay, ymd } from '../../utils/time.js';
import { serializeActivity } from './serializers.js';

/** KPIs, trends and lists for the admin dashboard. */
export const dashboardRoutes = Router();

dashboardRoutes.get('/dashboard', async (_req, res) => {
  const now = Date.now();
  const d30 = new Date(now - 30 * DAY);
  const d60 = new Date(now - 60 * DAY);
  const d7 = new Date(now - 7 * DAY);
  const seriesFrom = startOfDay(new Date(now - 13 * DAY));
  const today = ymd(new Date());

  const bookingWindow = (from: Date, to: Date): PipelineStage[] => [
    { $match: { status: 'Confirmed', createdAt: { $gte: from, $lt: to } } },
    { $group: { _id: '$currency', count: { $sum: 1 }, revenue: { $sum: '$price' } } },
  ];

  const [
    cur, prev, customers30, customersPrev, active7, started30, openTickets, awaitingPayment,
    series, upcoming, recent, destinations, latest, staffConvs,
  ] = await Promise.all([
    HotelBooking.aggregate(bookingWindow(d30, new Date(now + 1))),
    HotelBooking.aggregate(bookingWindow(d60, d30)),
    User.countDocuments({ role: 'guest', createdAt: { $gte: d30 } }),
    User.countDocuments({ role: 'guest', createdAt: { $gte: d60, $lt: d30 } }),
    Activity.distinct('user', { createdAt: { $gte: d7 } }),
    Activity.countDocuments({ type: 'booking_started', createdAt: { $gte: d30 } }),
    Ticket.countDocuments({ status: { $ne: 'Resolved' } }),
    HotelBooking.countDocuments({ status: { $in: ['Awaiting payment', 'Processing'] } }),
    Activity.aggregate([
      { $match: { createdAt: { $gte: seriesFrom }, type: { $in: ['hotel_search', 'booking_confirmed', 'register'] } } },
      { $group: { _id: { day: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, type: '$type' }, n: { $sum: 1 } } },
    ]),
    HotelBooking.find({ status: 'Confirmed', checkin: { $gte: today } }).sort({ checkin: 1 }).limit(6).populate('guest', 'name email').lean(),
    HotelBooking.find().sort({ createdAt: -1 }).limit(8).populate('guest', 'name email').lean(),
    Activity.aggregate([
      { $match: { type: 'hotel_search', createdAt: { $gte: d30 } } },
      { $group: { _id: { $ifNull: ['$meta.city', { $ifNull: ['$meta.place', 'Near me'] }] }, country: { $first: '$meta.country' }, n: { $sum: 1 } } },
      { $sort: { n: -1 } }, { $limit: 6 },
    ]),
    Activity.find().sort({ createdAt: -1 }).limit(8).lean(),
    Conversation.find({ kind: { $in: SUPPORT_KINDS } }).select('lastReadAt').lean(),
  ]);

  const unreadCounts = await Promise.all(staffConvs.map((c) => {
    const since = lastRead(c, STAFF_KEY);
    return Message.countDocuments({ conversation: c._id, fromStaff: false, ...(since ? { createdAt: { $gt: since } } : {}) });
  }));

  const pick = (rows: { _id: string; count: number; revenue: number }[]) => {
    const main = rows.find((r) => r._id === config.hotels.currency) ?? rows[0];
    return { count: rows.reduce((n, r) => n + r.count, 0), revenue: round2(main?.revenue ?? 0), currency: main?._id ?? config.hotels.currency };
  };
  const c = pick(cur);
  const p = pick(prev);
  const days = Array.from({ length: 14 }, (_, i) => ymd(new Date(seriesFrom.getTime() + i * DAY)));
  const count = (day: string, type: string) => series.find((s) => s._id.day === day && s._id.type === type)?.n ?? 0;
  const withGuest = (b: Record<string, unknown>) => {
    const g = b.guest as { _id: unknown; name: string; email: string } | null;
    return { ...publicBooking(b), guest: g ? { id: String(g._id), name: g.name, email: g.email } : null };
  };

  res.json({
    currency: c.currency,
    kpis: {
      revenue30: c.revenue, revenuePrev30: p.revenue,
      bookings30: c.count, bookingsPrev30: p.count,
      newCustomers30: customers30, newCustomersPrev30: customersPrev,
      activeCustomers7: active7.filter(Boolean).length,
      conversion30: started30 ? round2((c.count / started30) * 100) : null,
      openTickets, unreadMessages: unreadCounts.reduce((a, b) => a + b, 0), awaitingPayment,
    },
    series: days.map((day) => ({ day, searches: count(day, 'hotel_search'), bookings: count(day, 'booking_confirmed'), signups: count(day, 'register') })),
    upcoming: upcoming.map(withGuest),
    recent: recent.map(withGuest),
    topDestinations: destinations.map((d) => ({ name: d._id, country: d.country, searches: d.n })),
    latestActivity: latest.map(serializeActivity),
  });
});
