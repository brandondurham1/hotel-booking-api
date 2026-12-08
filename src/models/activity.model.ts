import mongoose, { Schema } from 'mongoose';
import { ref } from './helpers.js';

const { model } = mongoose;

// ---------- Customer activity log (what customers search, view and book) ----------
export const ACTIVITY_TYPES = [
  'sign_in', 'register', 'hotel_search', 'hotel_view', 'rates_check',
  'booking_started', 'booking_confirmed', 'booking_failed', 'booking_cancelled',
  'stay_search', 'service_request', 'travel_requested', 'bill_paid', 'community_post',
  'password_reset', 'password_changed', 'signed_out_everywhere', 'assistant_chat',
] as const;
const activitySchema = new Schema(
  {
    user: { ...ref('User'), index: true },
    userName: String,
    userEmail: String,
    type: { type: String, enum: ACTIVITY_TYPES, required: true, index: true },
    summary: { type: String, required: true },
    meta: { type: Schema.Types.Mixed, default: {} },
    location: { lat: Number, lng: Number, _id: false },
    ip: String,
    platform: String,
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
activitySchema.index({ createdAt: -1 });
export const Activity = model('Activity', activitySchema);
