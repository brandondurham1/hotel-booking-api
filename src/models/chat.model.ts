import mongoose, { Schema } from 'mongoose';
import { ref } from './helpers.js';

const { model } = mongoose;

// ---------- Support chat (customer ↔ staff) ----------
// 'housekeeping' and 'group' are legacy kinds kept so older records still load.
export const CONVERSATION_KINDS = ['reception', 'concierge', 'housekeeping', 'group'] as const;
const conversationSchema = new Schema(
  {
    kind: { type: String, enum: CONVERSATION_KINDS, required: true },
    title: { type: String, required: true },
    subtitle: { type: String, default: '' },
    image: { type: String, default: '' },
    scope: { type: String, enum: ['support', 'stay', 'group'], default: 'support', index: true },
    guest: { ...ref('User'), index: true },
    hotelBooking: { ...ref('HotelBooking'), index: true }, // stay threads
    hotelId: { type: String, index: true }, // group chats are per hotel
    hotelName: String,
    members: [ref('User')],
    lastMessageAt: { type: Date, default: Date.now, index: true },
    lastReadAt: { type: Map, of: Date, default: {} }, // userId | "staff" -> Date
  },
  { timestamps: true },
);
export const Conversation = model('Conversation', conversationSchema);

const messageSchema = new Schema(
  {
    conversation: { ...ref('Conversation'), required: true, index: true },
    sender: ref('User'),
    authorName: { type: String, required: true },
    authorAvatar: { type: String, default: '' },
    fromStaff: { type: Boolean, default: false },
    text: { type: String, required: true, maxlength: 2000 },
    /** Client-generated idempotency key so a double-fired send is stored only once. */
    clientId: { type: String, maxlength: 64 },
  },
  { timestamps: true },
);
messageSchema.index({ sender: 1, clientId: 1 }, { unique: true, partialFilterExpression: { clientId: { $type: 'string' } } });
export const Message = model('Message', messageSchema);
