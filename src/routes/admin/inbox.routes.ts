import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { currentUser } from '../../middleware/auth.js';
import { Conversation, Message, HotelBooking } from '../../models/index.js';
import { STAFF_KEY, SUPPORT_KINDS, lastRead } from '../../services/chat.service.js';
import { publicBooking } from '../../services/hotelBooking.service.js';
import { HttpError } from '../../utils/httpError.js';
import { toObjectId } from '../../utils/objectId.js';
import { ymd } from '../../utils/time.js';

/** Staff inbox for support and stay chats. */
export const inboxRoutes = Router();

inboxRoutes.get('/conversations', async (_req, res) => {
  const convs = await Conversation.find({ kind: { $in: SUPPORT_KINDS } }).sort({ lastMessageAt: -1 }).limit(300)
    .populate('guest', 'name email avatar').populate('hotelBooking', 'hotelName stay.room checkin checkout').lean();
  res.json(await Promise.all(convs.map(async (c) => {
    const since = lastRead(c, STAFF_KEY);
    const [last, unread] = await Promise.all([
      Message.findOne({ conversation: c._id }).sort({ createdAt: -1 }).lean(),
      Message.countDocuments({ conversation: c._id, fromStaff: false, ...(since ? { createdAt: { $gt: since } } : {}) }),
    ]);
    const g = c.guest as unknown as { _id: unknown; name: string; email: string; avatar?: string } | null;
    return {
      id: String(c._id), kind: c.kind, scope: c.scope ?? 'support', title: c.title, unread,
      stay: c.hotelBooking ? (() => {
        const hb = c.hotelBooking as unknown as { _id: unknown; hotelName?: string; stay?: { room?: string }; checkin: string; checkout: string };
        return { id: String(hb._id), hotelName: hb.hotelName, room: hb.stay?.room, checkin: hb.checkin, checkout: hb.checkout };
      })() : null,
      guest: g ? { id: String(g._id), name: g.name, email: g.email, avatar: g.avatar } : null,
      lastMessage: last ? { text: last.text, fromStaff: last.fromStaff, at: last.createdAt } : null,
    };
  })));
});

inboxRoutes.get('/conversations/:id/messages', async (req, res) => {
  const conv = await Conversation.findById(toObjectId(String(req.params.id))).populate('guest', 'name email phone avatar tier');
  if (!conv || !SUPPORT_KINDS.includes(conv.kind as (typeof SUPPORT_KINDS)[number])) throw new HttpError(404, 'Conversation not found.');
  conv.lastReadAt.set(STAFF_KEY, new Date());
  await conv.save();
  const g = conv.guest as unknown as { _id: Types.ObjectId; name: string; email: string; phone?: string; avatar?: string; tier?: string } | null;
  const [messages, nextStay] = await Promise.all([
    Message.find({ conversation: conv._id }).sort({ createdAt: 1 }).limit(1000).lean(),
    conv.hotelBooking
      ? HotelBooking.findById(conv.hotelBooking).lean()
      : g ? HotelBooking.findOne({ guest: g._id, status: { $in: ['Confirmed', 'Awaiting payment'] }, checkout: { $gte: ymd(new Date()) } }).sort({ checkin: 1 }).lean() : null,
  ]);
  const guestRead = g ? conv.lastReadAt.get(String(g._id)) : undefined;
  res.json({
    conversation: {
      id: String(conv._id), kind: conv.kind, scope: conv.scope ?? 'support', title: conv.title, hotelName: conv.hotelName,
      guest: g ? { id: String(g._id), name: g.name, email: g.email, phone: g.phone, avatar: g.avatar, tier: g.tier } : null,
      nextStay: nextStay ? { ...publicBooking(nextStay), room: nextStay.stay?.room ?? null } : null,
    },
    messages: messages.map((m) => ({
      id: String(m._id), text: m.text, authorName: m.authorName, fromStaff: m.fromStaff, at: m.createdAt,
      read: m.fromStaff ? !!guestRead && guestRead >= m.createdAt : true,
    })),
  });
});

inboxRoutes.post('/conversations/:id/messages', async (req, res) => {
  const { text } = z.object({ text: z.string().trim().min(1).max(2000) }).parse(req.body);
  const conv = await Conversation.findById(toObjectId(String(req.params.id)));
  if (!conv || !SUPPORT_KINDS.includes(conv.kind as (typeof SUPPORT_KINDS)[number])) throw new HttpError(404, 'Conversation not found.');
  const s = currentUser(req);
  const team = conv.scope === 'stay' ? `${conv.title} · ${conv.hotelName ?? 'Hotel'}` : conv.title;
  const msg = await Message.create({ conversation: conv._id, sender: s._id, authorName: `${s.name.split(' ')[0]} · ${team}`, authorAvatar: s.avatar, fromStaff: true, text });
  conv.lastMessageAt = msg.createdAt;
  conv.lastReadAt.set(STAFF_KEY, new Date());
  await conv.save();
  res.status(201).json({ id: String(msg._id), text: msg.text, authorName: msg.authorName, fromStaff: true, at: msg.createdAt, read: false });
});
