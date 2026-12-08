import type { Request } from 'express';
import { Types } from 'mongoose';
import { type AuthedRequest } from '../middleware/auth.js';
import { Charge, Conversation, HotelBooking, Message, Ticket, type UserDoc } from '../models/index.js';
import { hotelDetails } from '../integrations/liteapi.js';
import { HttpError } from '../utils/httpError.js';

/**
 * A "stay" is a confirmed hotel booking seen from the guest's side: room, chats with the hotel team,
 * requests, community, transfers and the room bill. It unlocks once the booking is confirmed and
 * stays open until a few days after check-out (so late charges can still be settled).
 */
export type StayPhase = 'upcoming' | 'arriving' | 'in_house' | 'departed';
const DAY = 86_400_000;
const AFTER_CHECKOUT_DAYS = 3;
const ARRIVING_DAYS = 3;

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (s: string, n: number) => ymd(new Date(Date.parse(`${s}T12:00:00Z`) + n * DAY));

export function stayPhase(b: { checkin: string; checkout: string }, today = ymd(new Date())): StayPhase | null {
  if (today > addDays(b.checkout, AFTER_CHECKOUT_DAYS)) return null;
  if (today >= b.checkout) return 'departed';
  if (today >= b.checkin) return 'in_house';
  if (today >= addDays(b.checkin, -ARRIVING_DAYS)) return 'arriving';
  return 'upcoming';
}

/** Mongo filter for bookings whose stay hub is still open. */
export const openStayFilter = () => ({ status: 'Confirmed' as const, checkout: { $gte: addDays(ymd(new Date()), -AFTER_CHECKOUT_DAYS) } });

export type StayBooking = InstanceType<typeof HotelBooking>;

/** The signed-in guest's stay, or 404. Only confirmed bookings within the stay window qualify. */
export async function myStay(req: Request, id = String(req.params.id)): Promise<StayBooking> {
  const user = (req as AuthedRequest).user;
  if (!Types.ObjectId.isValid(id)) throw new HttpError(404, 'Stay not found.');
  const b = await HotelBooking.findOne({ _id: id, guest: user._id });
  if (!b) throw new HttpError(404, 'Stay not found.');
  if (b.status !== 'Confirmed') throw new HttpError(403, 'Stay services open once the booking is confirmed.');
  if (!stayPhase(b)) throw new HttpError(403, 'This stay has ended.');
  return b;
}

export const STAY_THREADS = [
  { kind: 'reception', title: 'Reception', subtitle: 'Front desk · check-in, keys, room changes', welcome: (h: string) => `Welcome! This is the front desk team for your stay at ${h}. Ask us about check-in, your room, or anything you need.` },
  { kind: 'concierge', title: 'Concierge', subtitle: 'Restaurants, tickets & local tips', welcome: () => 'Hi! We can book restaurants, tours and transfers, or suggest something special nearby. Just ask.' },
  { kind: 'housekeeping', title: 'Housekeeping', subtitle: 'Cleaning, linens & amenities', welcome: () => 'Hello! Let us know when you would like your room serviced, or if you need towels, pillows or toiletries.' },
] as const;

/** Creates the stay's reception/concierge/housekeeping threads and joins the hotel's guest group. Idempotent. */
export async function ensureStayThreads(b: StayBooking, guest: Pick<UserDoc, '_id'>) {
  const hotelName = b.hotelName ?? 'your hotel';
  for (const t of STAY_THREADS) {
    const exists = await Conversation.exists({ scope: 'stay', hotelBooking: b._id, kind: t.kind });
    if (exists) continue;
    const conv = await Conversation.create({
      scope: 'stay', kind: t.kind, title: t.title, subtitle: `${hotelName} · ${t.subtitle}`,
      guest: guest._id, hotelBooking: b._id, hotelId: b.hotelId, hotelName,
    });
    await Message.create({ conversation: conv._id, authorName: `${t.title} · ${hotelName}`, fromStaff: true, text: t.welcome(hotelName) });
  }
  await Conversation.findOneAndUpdate(
    { scope: 'group', hotelId: b.hotelId },
    {
      $setOnInsert: { kind: 'group', title: `${hotelName} guests`, subtitle: 'Guests staying at this hotel', hotelName, lastMessageAt: new Date() },
      $addToSet: { members: guest._id },
    },
    { upsert: true },
  );
}

/** Group membership ends a few days after check-out: drop guests whose last open stay at that hotel has ended. */
export async function pruneGroupMembers(hotelId: string) {
  const group = await Conversation.findOne({ scope: 'group', hotelId });
  if (!group) return;
  const active = new Set((await HotelBooking.find({ hotelId, ...openStayFilter() }).select('guest').lean()).map((b) => String(b.guest)));
  const keep = group.members.filter((m) => active.has(String(m)));
  if (keep.length !== group.members.length) {
    group.members = keep as typeof group.members;
    await group.save();
  }
}

/** The guest-facing view of a stay, with live counters for the hub. */
export async function stayView(b: StayBooking, userId: Types.ObjectId) {
  const [pending, openTickets, threads, hotel] = await Promise.all([
    Charge.aggregate([{ $match: { hotelBooking: b._id, status: 'Pending' } }, { $group: { _id: '$currency', total: { $sum: '$amount' } } }]),
    Ticket.countDocuments({ hotelBooking: b._id, status: { $ne: 'Resolved' } }),
    Conversation.find({ scope: 'stay', hotelBooking: b._id }).lean(),
    hotelDetails(b.hotelId).catch(() => null),
  ]);
  const unreadCounts = await Promise.all(threads.map((c) => {
    const since = (c.lastReadAt as unknown as Record<string, Date> | undefined)?.[String(userId)];
    return Message.countDocuments({ conversation: c._id, fromStaff: true, ...(since ? { createdAt: { $gt: since } } : {}) });
  }));
  return {
    id: String(b._id),
    phase: stayPhase(b),
    hotelId: b.hotelId, hotelName: b.hotelName, hotelPhoto: b.hotelPhoto, address: b.address, city: b.city, country: b.country,
    checkin: b.checkin, checkout: b.checkout, adults: b.adults, childrenAges: b.childrenAges,
    roomName: b.roomName, boardName: b.boardName,
    location: hotel?.latitude ? { lat: hotel.latitude, lng: hotel.longitude, address: [hotel.address, hotel.city].filter(Boolean).join(', ') } : null,
    room: b.stay?.room ?? null, roomNote: b.stay?.roomNote ?? null,
    checkedInAt: b.stay?.checkedInAt ?? null, checkedOutAt: b.stay?.checkedOutAt ?? null,
    balance: pending.map((p) => ({ currency: p._id as string, amount: Math.round(p.total * 100) / 100 })),
    openTickets,
    unread: unreadCounts.reduce((a, n) => a + n, 0),
    threads: threads.map((c) => ({ id: String(c._id), kind: c.kind, title: c.title })),
  };
}
