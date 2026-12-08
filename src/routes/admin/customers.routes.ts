import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { currentUser } from '../../middleware/auth.js';
import { config } from '../../config/index.js';
import { User, Conversation, Ticket, HotelBooking, Activity } from '../../models/index.js';
import { track } from '../../services/activity.service.js';
import { SUPPORT_KINDS } from '../../services/chat.service.js';
import { publicBooking } from '../../services/hotelBooking.service.js';
import { HttpError } from '../../utils/httpError.js';
import { round2 } from '../../utils/number.js';
import { toObjectId } from '../../utils/objectId.js';
import { serializeActivity, serializeTicket } from './serializers.js';

/** Customer list and 360° profile. */
export const customersRoutes = Router();

customersRoutes.get('/customers', async (req, res) => {
  const q = z.object({ q: z.string().trim().max(80).optional() }).parse(req.query);
  const filter: Record<string, unknown> = { role: 'guest' };
  if (q.q) {
    const rx = new RegExp(q.q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ name: rx }, { email: rx }, { phone: rx }];
  }
  const users = await User.find(filter).sort({ createdAt: -1 }).limit(500).lean();
  const ids = users.map((u) => u._id);
  const [bookings, activity, tickets] = await Promise.all([
    HotelBooking.aggregate([
      { $match: { guest: { $in: ids } } },
      { $group: {
        _id: '$guest',
        total: { $sum: 1 },
        confirmed: { $sum: { $cond: [{ $eq: ['$status', 'Confirmed'] }, 1, 0] } },
        spent: { $sum: { $cond: [{ $eq: ['$status', 'Confirmed'] }, '$price', 0] } },
        currency: { $first: '$currency' },
        lastBooking: { $max: '$createdAt' },
      } },
    ]),
    Activity.aggregate([{ $match: { user: { $in: ids } } }, { $group: { _id: '$user', last: { $max: '$createdAt' }, actions: { $sum: 1 } } }]),
    Ticket.aggregate([{ $match: { guest: { $in: ids }, status: { $ne: 'Resolved' } } }, { $group: { _id: '$guest', n: { $sum: 1 } } }]),
  ]);
  const by = <T extends { _id: unknown }>(rows: T[]) => new Map(rows.map((r) => [String(r._id), r]));
  const b = by(bookings);
  const a = by(activity);
  const t = by(tickets);
  res.json(users.map((u) => {
    const id = String(u._id);
    const bk = b.get(id);
    const act = a.get(id);
    return {
      id, name: u.name, email: u.email, phone: u.phone, avatar: u.avatar, tier: u.tier, points: u.points, createdAt: (u as { createdAt?: Date }).createdAt,
      bookings: bk?.total ?? 0, confirmed: bk?.confirmed ?? 0, spent: round2(bk?.spent ?? 0), currency: bk?.currency ?? config.hotels.currency,
      lastBooking: bk?.lastBooking ?? null,
      lastActive: [act?.last, u.lastSeenAt].filter(Boolean).sort().pop() ?? null,
      actions: act?.actions ?? 0, openTickets: t.get(id)?.n ?? 0,
    };
  }));
});

customersRoutes.get('/customers/:id', async (req, res) => {
  const user = await User.findOne({ _id: toObjectId(String(req.params.id)), role: 'guest' }).lean();
  if (!user) throw new HttpError(404, 'Customer not found.');
  const [bookings, tickets, convs, activity] = await Promise.all([
    HotelBooking.find({ guest: user._id }).sort({ createdAt: -1 }).limit(100).lean(),
    Ticket.find({ guest: user._id }).sort({ createdAt: -1 }).limit(50).lean(),
    Conversation.find({ guest: user._id, kind: { $in: SUPPORT_KINDS } }).sort({ lastMessageAt: -1 }).lean(),
    Activity.find({ user: user._id }).sort({ createdAt: -1 }).limit(150).lean(),
  ]);
  const confirmed = bookings.filter((b) => b.status === 'Confirmed');
  res.json({
    customer: {
      id: String(user._id), name: user.name, email: user.email, phone: user.phone, avatar: user.avatar, tier: user.tier, points: user.points,
      createdAt: (user as { createdAt?: Date }).createdAt, lastSeenAt: user.lastSeenAt,
    },
    stats: {
      bookings: bookings.length, confirmed: confirmed.length,
      spent: round2(confirmed.reduce((n, b) => n + (b.price ?? 0), 0)), currency: confirmed[0]?.currency ?? config.hotels.currency,
      cancelled: bookings.filter((b) => b.status === 'Cancelled').length,
      searches: activity.filter((a) => a.type === 'hotel_search').length,
    },
    bookings: bookings.map((b) => publicBooking(b)),
    tickets: tickets.map(serializeTicket),
    conversations: convs.map((c) => ({ id: String(c._id), title: c.title, lastMessageAt: c.lastMessageAt })),
    activity: activity.map(serializeActivity),
  });
});

/** Unambiguous characters (no 0/O, 1/l/I) so a password read out over the phone is typed correctly. */
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
const generatePassword = (length = 10) => Array.from({ length }, () => PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)]).join('');

/**
 * Staff reset a customer's password: either the one they type, or a generated temporary one.
 * The customer is signed out of every device. The new password is returned once and never stored in plain text.
 */
customersRoutes.post('/customers/:id/password', async (req, res) => {
  const body = z.object({
    password: z.string().min(6, 'The password must be at least 6 characters.').max(128).optional(),
  }).parse(req.body ?? {});
  const user = await User.findOne({ _id: toObjectId(String(req.params.id), 'Customer not found.'), role: 'guest' });
  if (!user) throw new HttpError(404, 'Customer not found.');

  const generated = !body.password;
  const password = body.password ?? generatePassword();
  user.passwordHash = await bcrypt.hash(password, 10);
  user.passwordChangedAt = new Date();
  await user.save();

  const staff = currentUser(req);
  track(req, user, 'password_reset', `Password reset by ${staff.name}${generated ? ' (temporary password generated)' : ''}`, { by: String(staff._id), generated });
  res.json({ password, generated, signedOutAt: user.passwordChangedAt });
});
