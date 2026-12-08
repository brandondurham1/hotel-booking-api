import mongoose, { Schema } from 'mongoose';
import { ref } from './helpers.js';

const { model } = mongoose;

// ---------- Support requests (admin kanban) ----------
export const TICKET_FLOW = ['Open', 'Assigned', 'In progress', 'Resolved'] as const;
export const TICKET_CATEGORIES = ['Booking', 'Payment', 'Cancellation', 'Hotel issue', 'Account', 'Other'] as const;
const LEGACY_CATEGORIES = ['Front desk', 'Housekeeping', 'Maintenance', 'Amenities', 'Billing'];
export const PRIORITIES = ['Low', 'Normal', 'High', 'Urgent'] as const;
const ticketSchema = new Schema(
  {
    code: { type: String, required: true, unique: true },
    guest: { ...ref('User'), required: true, index: true },
    guestName: String,
    hotelBooking: ref('HotelBooking'),
    room: String, // legacy
    category: { type: String, enum: [...TICKET_CATEGORIES, ...LEGACY_CATEGORIES], required: true },
    title: { type: String, required: true, maxlength: 200 },
    note: { type: String, maxlength: 1000 },
    priority: { type: String, enum: PRIORITIES, default: 'Normal' },
    status: { type: String, enum: TICKET_FLOW, default: 'Open', index: true },
    /** Manual order inside a kanban column (lower = higher up). */
    position: { type: Number, default: () => Date.now() },
    assignee: String,
    history: [{ status: String, at: Date, by: String, _id: false }],
  },
  { timestamps: true },
);
export const Ticket = model('Ticket', ticketSchema);
