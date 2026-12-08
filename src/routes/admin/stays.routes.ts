import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { config } from '../../config/index.js';
import { currentUser } from '../../middleware/auth.js';
import { User, Conversation, Message, Ticket, HotelBooking, TravelBooking, Charge, Payment, TRAVEL_BOOKING_STATUS, OUTLETS } from '../../models/index.js';
import { publicBooking } from '../../services/hotelBooking.service.js';
import { ensureStayThreads, openStayFilter, stayPhase } from '../../services/stay.service.js';
import { HttpError } from '../../utils/httpError.js';
import { round2 } from '../../utils/number.js';
import { toObjectId } from '../../utils/objectId.js';
import { DAY } from '../../utils/time.js';
import { serializeTicket, serializeTravelBooking } from './serializers.js';

/** In-stay operations: rooms, check-in/out, room bill, payments, transfer requests. */
export const staysRoutes = Router();

const sumPending = async (bookingIds: Types.ObjectId[]) => {
  const rows = await Charge.aggregate([{ $match: { hotelBooking: { $in: bookingIds }, status: 'Pending' } }, { $group: { _id: '$hotelBooking', total: { $sum: '$amount' } } }]);
  return new Map(rows.map((r) => [String(r._id), round2(r.total)]));
};

staysRoutes.get('/stays', async (_req, res) => {
  const bookings = await HotelBooking.find(openStayFilter()).sort({ checkin: 1 }).limit(500).populate('guest', 'name email phone avatar tier').lean();
  const ids = bookings.map((b) => b._id);
  const [pending, tickets, travel] = await Promise.all([
    sumPending(ids),
    Ticket.aggregate([{ $match: { hotelBooking: { $in: ids }, status: { $ne: 'Resolved' } } }, { $group: { _id: '$hotelBooking', n: { $sum: 1 } } }]),
    TravelBooking.aggregate([{ $match: { hotelBooking: { $in: ids }, status: 'Requested' } }, { $group: { _id: '$hotelBooking', n: { $sum: 1 } } }]),
  ]);
  const t = new Map(tickets.map((r) => [String(r._id), r.n as number]));
  const tr = new Map(travel.map((r) => [String(r._id), r.n as number]));
  res.json(bookings.filter((b) => stayPhase(b)).map((b) => {
    const g = b.guest as unknown as { _id: unknown; name: string; email: string; phone?: string; avatar?: string; tier?: string } | null;
    return {
      ...publicBooking(b), phase: stayPhase(b), room: b.stay?.room ?? null, roomNote: b.stay?.roomNote ?? null,
      checkedInAt: b.stay?.checkedInAt ?? null, checkedOutAt: b.stay?.checkedOutAt ?? null,
      guest: g ? { id: String(g._id), name: g.name, email: g.email, phone: g.phone, avatar: g.avatar, tier: g.tier } : null,
      balance: pending.get(String(b._id)) ?? 0, openTickets: t.get(String(b._id)) ?? 0, travelRequests: tr.get(String(b._id)) ?? 0,
    };
  }));
});

async function stayBooking(id: string) {
  const b = await HotelBooking.findOne({ _id: toObjectId(id), status: 'Confirmed' });
  if (!b) throw new HttpError(404, 'Stay not found.');
  return b;
}

staysRoutes.get('/stays/:id', async (req, res) => {
  const b = await stayBooking(String(req.params.id));
  const [guest, charges, payments, travel, tickets] = await Promise.all([
    User.findById(b.guest).lean(),
    Charge.find({ hotelBooking: b._id }).sort({ postedAt: -1 }).lean(),
    Payment.find({ hotelBooking: b._id }).sort({ createdAt: -1 }).lean(),
    TravelBooking.find({ hotelBooking: b._id }).sort({ when: 1 }).lean(),
    Ticket.find({ hotelBooking: b._id }).sort({ createdAt: -1 }).lean(),
  ]);
  res.json({
    stay: { ...publicBooking(b), phase: stayPhase(b), room: b.stay?.room ?? null, roomNote: b.stay?.roomNote ?? null, assignedBy: b.stay?.assignedBy, assignedAt: b.stay?.assignedAt, checkedInAt: b.stay?.checkedInAt ?? null, checkedOutAt: b.stay?.checkedOutAt ?? null },
    guest: guest ? { id: String(guest._id), name: guest.name, email: guest.email, phone: guest.phone, tier: guest.tier } : null,
    charges: charges.map((c) => ({ id: String(c._id), label: c.label, outlet: c.outlet, amount: c.amount, currency: c.currency, status: c.status, postedBy: c.postedBy, postedAt: c.postedAt })),
    payments: payments.map((p) => ({ id: String(p._id), amount: p.amount, currency: p.currency, status: p.status, reference: p.reference, paidAt: p.paidAt, createdAt: p.createdAt })),
    travel: travel.map(serializeTravelBooking),
    tickets: tickets.map(serializeTicket),
  });
});

staysRoutes.patch('/stays/:id', async (req, res) => {
  const body = z.object({ room: z.string().trim().max(20).nullable().optional(), roomNote: z.string().trim().max(200).nullable().optional() }).parse(req.body);
  const b = await stayBooking(String(req.params.id));
  const s = currentUser(req);
  const prevRoom = b.stay?.room;
  b.stay = { ...(b.stay ?? {}), ...(body.room !== undefined ? { room: body.room || undefined, assignedBy: s.name, assignedAt: new Date() } : {}), ...(body.roomNote !== undefined ? { roomNote: body.roomNote || undefined } : {}) };
  await b.save();
  // Open requests follow the guest's room.
  if (body.room !== undefined) await Ticket.updateMany({ hotelBooking: b._id, status: { $ne: 'Resolved' } }, { $set: { room: body.room || undefined } });
  if (body.room && body.room !== prevRoom) {
    await ensureStayThreads(b, { _id: b.guest as Types.ObjectId });
    const conv = await Conversation.findOne({ scope: 'stay', hotelBooking: b._id, kind: 'reception' });
    if (conv) {
      const msg = await Message.create({ conversation: conv._id, sender: s._id, authorName: `${s.name.split(' ')[0]} · Reception · ${b.hotelName}`, fromStaff: true, text: `Your room is ready: room ${body.room}${b.stay.roomNote ? ` (${b.stay.roomNote})` : ''}. Enjoy your stay!` });
      conv.lastMessageAt = msg.createdAt;
      await conv.save();
    }
  }
  res.json({ ok: true, room: b.stay?.room ?? null, roomNote: b.stay?.roomNote ?? null });
});

staysRoutes.post('/stays/:id/check-in', async (req, res) => {
  const b = await stayBooking(String(req.params.id));
  if (!b.stay?.room) throw new HttpError(400, 'Assign a room before checking the guest in.');
  b.stay = { ...b.stay, checkedInAt: new Date(), checkedOutAt: undefined };
  await b.save();
  res.json({ ok: true });
});

staysRoutes.post('/stays/:id/check-out', async (req, res) => {
  const b = await stayBooking(String(req.params.id));
  const pending = await Charge.countDocuments({ hotelBooking: b._id, status: 'Pending' });
  b.stay = { ...(b.stay ?? {}), checkedOutAt: new Date() };
  await b.save();
  res.json({ ok: true, pendingCharges: pending });
});

// ---------- Room bill ----------
staysRoutes.post('/stays/:id/charges', async (req, res) => {
  const body = z.object({
    label: z.string().trim().min(2).max(120),
    outlet: z.enum(OUTLETS),
    amount: z.number().positive().max(100_000),
  }).parse(req.body);
  const b = await stayBooking(String(req.params.id));
  const charge = await Charge.create({ guest: b.guest, hotelBooking: b._id, label: body.label, outlet: body.outlet, amount: round2(body.amount), currency: b.currency ?? config.hotels.currency, postedBy: currentUser(req).name });
  res.status(201).json(charge);
});

staysRoutes.post('/charges/:id/void', async (req, res) => {
  const c = await Charge.findOneAndUpdate({ _id: toObjectId(String(req.params.id)), status: 'Pending' }, { status: 'Void' }, { new: true });
  if (!c) throw new HttpError(400, 'Only pending charges can be voided.');
  res.json(c);
});

staysRoutes.get('/payments', async (_req, res) => {
  const list = await Payment.find().sort({ createdAt: -1 }).limit(300).populate('guest', 'name email').populate('hotelBooking', 'hotelName stay.room').lean();
  res.json(list.map((p) => {
    const g = p.guest as unknown as { _id: unknown; name: string; email: string } | null;
    const hb = p.hotelBooking as unknown as { _id: unknown; hotelName?: string; stay?: { room?: string } } | null;
    return {
      id: String(p._id), amount: p.amount, currency: p.currency, status: p.status, reference: p.reference, method: p.method, provider: p.provider,
      paidAt: p.paidAt, createdAt: p.createdAt, charges: p.charges.length,
      guest: g ? { id: String(g._id), name: g.name, email: g.email } : null,
      stay: hb ? { id: String(hb._id), hotelName: hb.hotelName, room: hb.stay?.room } : null,
    };
  }));
});

// ---------- Transfers & tours requested by guests ----------

staysRoutes.get('/travel-bookings', async (_req, res) => {
  const list = await TravelBooking.find({ $or: [{ status: { $in: ['Requested', 'Confirmed'] } }, { updatedAt: { $gte: new Date(Date.now() - 30 * DAY) } }] })
    .sort({ when: 1 }).limit(500).populate('guest', 'name email').populate('hotelBooking', 'hotelName stay.room').lean();
  res.json(list.map(serializeTravelBooking));
});

staysRoutes.post('/travel-bookings/:id/status', async (req, res) => {
  const { status } = z.object({ status: z.enum(TRAVEL_BOOKING_STATUS) }).parse(req.body);
  const tb = await TravelBooking.findById(toObjectId(String(req.params.id)));
  if (!tb) throw new HttpError(404, 'Request not found.');
  const s = currentUser(req);
  if (tb.status !== status) {
    tb.status = status;
    tb.history.push({ status, at: new Date(), by: s.name });
    await tb.save();
  }
  // Confirming bills the guest; cancelling removes an unpaid charge.
  if (status === 'Confirmed' && (tb.price ?? 0) > 0 && !(await Charge.exists({ travelBooking: tb._id, status: { $ne: 'Void' } }))) {
    await Charge.create({ guest: tb.guest, hotelBooking: tb.hotelBooking, label: tb.title ?? 'Travel', outlet: 'Travel', amount: tb.price ?? 0, currency: tb.currency ?? config.hotels.currency, travelBooking: tb._id, postedBy: s.name });
  }
  if (status === 'Cancelled') await Charge.updateMany({ travelBooking: tb._id, status: 'Pending' }, { status: 'Void' });
  const fresh = await TravelBooking.findById(tb._id).populate('guest', 'name email').populate('hotelBooking', 'hotelName stay.room').lean();
  res.json(serializeTravelBooking(fresh!));
});
