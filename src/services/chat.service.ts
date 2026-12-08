import { Types } from 'mongoose';
import { Conversation, Message, CONVERSATION_KINDS } from '../models/index.js';

/** Read-marker key staff share in Conversation.lastReadAt. */
export const STAFF_KEY = 'staff';

/** Last time `key` (a user id or STAFF_KEY) read the conversation. Works on documents and lean objects. */
export const lastRead = (c: { lastReadAt?: unknown }, key: string) =>
  (c.lastReadAt instanceof Map ? c.lastReadAt.get(key) : (c.lastReadAt as Record<string, Date> | undefined)?.[key]) as Date | undefined;

/** Kinds handled by staff (support & stay threads). */
export const SUPPORT_KINDS: (typeof CONVERSATION_KINDS)[number][] = ['reception', 'concierge', 'housekeeping'];
/** Support & stay threads: unread = staff replies. Groups: unread = other guests' messages. */
export async function unreadIn(conv: { _id: Types.ObjectId; scope?: string | null }, since: Date | undefined, userId: Types.ObjectId) {
  const who = conv.scope === 'group' ? { sender: { $ne: userId } } : { fromStaff: true };
  return Message.countDocuments({ conversation: conv._id, ...who, ...(since ? { createdAt: { $gt: since } } : {}) });
}
export const myThreadsFilter = (userId: Types.ObjectId) => ({
  $or: [{ guest: userId, kind: { $in: SUPPORT_KINDS } }, { scope: 'group' as const, members: userId }],
});
export async function unreadFor(userId: Types.ObjectId) {
  const convs = await Conversation.find(myThreadsFilter(userId)).lean();
  const counts = await Promise.all(convs.map((c) => unreadIn(c, (c.lastReadAt as unknown as Record<string, Date>)?.[String(userId)], userId)));
  return counts.reduce((a, b) => a + b, 0);
}
