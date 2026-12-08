/** Response shapes shared by several admin routes. */
import { Types } from 'mongoose';

export function serializeActivity(a: Record<string, unknown>) {
  return {
    id: String(a._id), user: a.user ? String(a.user) : null, userName: a.userName, userEmail: a.userEmail, type: a.type, summary: a.summary,
    meta: a.meta, location: a.location, ip: a.ip, platform: a.platform, at: a.createdAt,
  };
}

export function serializeTicket(t: Record<string, unknown>) {
  const b = t.hotelBooking as { _id: unknown; hotelName?: string; checkin?: string } | Types.ObjectId | null | undefined;
  return {
    id: String(t._id), code: t.code, guest: String(t.guest), guestName: t.guestName, category: t.category, title: t.title, note: t.note,
    priority: t.priority, status: t.status, assignee: t.assignee, room: t.room,
    // Tickets created before manual ordering existed sort by creation time.
    position: typeof t.position === 'number' ? t.position : new Date(t.createdAt as Date).getTime(), history: t.history, createdAt: t.createdAt, updatedAt: t.updatedAt,
    booking: b && typeof b === 'object' && 'hotelName' in b ? { id: String(b._id), hotelName: b.hotelName, checkin: b.checkin } : null,
  };
}

export function serializeTravelBooking(t: Record<string, any>) {
  const g = t.guest && typeof t.guest === 'object' && 'name' in t.guest ? { id: String(t.guest._id), name: t.guest.name, email: t.guest.email } : undefined;
  const hb = t.hotelBooking && typeof t.hotelBooking === 'object' && 'hotelName' in t.hotelBooking ? { id: String(t.hotelBooking._id), hotelName: t.hotelBooking.hotelName, room: t.hotelBooking.stay?.room } : undefined;
  return {
    id: String(t._id), kind: t.kind, title: t.title, when: t.when, guests: t.guests, price: t.price, currency: t.currency, note: t.note,
    status: t.status, history: t.history, createdAt: t.createdAt, guest: g, stay: hb ?? { id: String(t.hotelBooking) },
  };
}
