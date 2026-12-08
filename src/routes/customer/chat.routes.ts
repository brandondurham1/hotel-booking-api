import { Router, type Request } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { currentUser } from '../../middleware/auth.js';
import { Conversation, Message, HotelBooking, CONVERSATION_KINDS } from '../../models/index.js';
import { unreadIn, myThreadsFilter } from '../../services/chat.service.js';
import { openStayFilter } from '../../services/stay.service.js';
import { HttpError } from '../../utils/httpError.js';

/** Chats with Azure Bay support, the hotel team during a stay, and hotel guest groups. */
export const chatRoutes = Router();

chatRoutes.get('/conversations', async (req, res) => {
  const uid = currentUser(req)._id;
  const convs = await Conversation.find(myThreadsFilter(uid)).sort({ lastMessageAt: -1 }).lean();
  res.json(await Promise.all(convs.map(async (c) => {
    const last = await Message.findOne({ conversation: c._id }).sort({ createdAt: -1 }).lean();
    return {
      id: String(c._id), kind: c.kind, scope: c.scope ?? 'support', title: c.title, subtitle: c.subtitle, image: c.image,
      hotelName: c.hotelName, stayId: c.hotelBooking ? String(c.hotelBooking) : undefined, members: c.members?.length ?? 0,
      lastMessage: last ? { text: last.text, authorName: last.authorName, mine: String(last.sender) === String(uid), at: last.createdAt } : null,
      unread: await unreadIn(c, (c.lastReadAt as unknown as Record<string, Date>)?.[String(uid)], uid),
    };
  })));
});

/** :id is a conversation id, or a kind ("reception", "concierge") for deep links. */
async function myConversation(req: Request) {
  const uid = currentUser(req)._id;
  const key = String(req.params.id);
  const conv = Types.ObjectId.isValid(key)
    ? await Conversation.findOne({ _id: key, $or: [{ guest: uid }, { scope: 'group', members: uid }] })
    : await Conversation.findOne({ kind: key as (typeof CONVERSATION_KINDS)[number], guest: uid, scope: { $ne: 'stay' } });
  if (!conv) throw new HttpError(404, 'Conversation not found.');
  return conv;
}

chatRoutes.get('/conversations/:id/messages', async (req, res) => {
  const conv = await myConversation(req);
  const uid = String(currentUser(req)._id);
  const messages = await Message.find({ conversation: conv._id }).sort({ createdAt: 1 }).limit(500).lean();
  conv.lastReadAt.set(uid, new Date());
  await conv.save();
  const staffRead = conv.lastReadAt.get('staff');
  res.json({
    conversation: { id: String(conv._id), kind: conv.kind, scope: conv.scope ?? 'support', title: conv.title, subtitle: conv.subtitle, image: conv.image, hotelName: conv.hotelName, stayId: conv.hotelBooking ? String(conv.hotelBooking) : undefined, members: conv.members?.length ?? 0 },
    messages: messages.map((m) => ({
      id: String(m._id), text: m.text, authorName: m.authorName, authorAvatar: m.authorAvatar, fromStaff: m.fromStaff,
      mine: String(m.sender) === uid, at: m.createdAt,
      read: conv.scope === 'group' || m.fromStaff ? undefined : !!staffRead && staffRead >= m.createdAt,
    })),
  });
});

chatRoutes.post('/conversations/:id/messages', async (req, res) => {
  const { text, clientId } = z.object({
    text: z.string().trim().min(1).max(2000),
    clientId: z.string().trim().min(1).max(64).optional(),
  }).parse(req.body);
  const conv = await myConversation(req);
  const user = currentUser(req);
  // Group chats are for guests currently staying at that hotel.
  if (conv.scope === 'group' && !(await HotelBooking.exists({ guest: user._id, hotelId: conv.hotelId, ...openStayFilter() }))) {
    throw new HttpError(403, 'This group is for guests currently staying at the hotel.');
  }
  const toJson = (m: { _id: unknown; text: string; authorName: string; createdAt: Date }) =>
    ({ id: String(m._id), text: m.text, authorName: m.authorName, mine: true, fromStaff: false, at: m.createdAt, read: false });
  const findDuplicate = () => (clientId ? Message.findOne({ sender: user._id, clientId }).lean() : null);

  // A repeated clientId means the same send fired twice: return the original instead of storing a copy.
  const existing = await findDuplicate();
  if (existing) {
    res.json(toJson(existing));
    return;
  }
  let msg;
  try {
    msg = await Message.create({ conversation: conv._id, sender: user._id, authorName: conv.scope === 'group' ? user.name.split(' ')[0] : user.name, authorAvatar: user.avatar, text, clientId });
  } catch (e) {
    // Two identical requests raced past the check above; the unique index kept only one.
    const raced = (e as { code?: number }).code === 11000 ? await findDuplicate() : null;
    if (!raced) throw e;
    res.json(toJson(raced));
    return;
  }
  conv.lastMessageAt = msg.createdAt;
  conv.lastReadAt.set(String(user._id), new Date());
  await conv.save();
  res.status(201).json(toJson(msg));
});
