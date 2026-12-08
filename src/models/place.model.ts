import mongoose, { Schema } from 'mongoose';

const { model } = mongoose;

// ---------- Hotel places & services (AI search catalog, curated by staff) ----------
export const PLACE_CATEGORIES = ['Dining', 'Drinks', 'Services', 'Meetings', 'Travel', 'Activities'] as const;
const placeSchema = new Schema(
  {
    hotelId: { type: String, required: true, index: true },
    category: { type: String, enum: PLACE_CATEGORIES, required: true },
    name: { type: String, required: true, maxlength: 80 },
    blurb: { type: String, default: '', maxlength: 400 },
    location: { type: String, default: '', maxlength: 80 },
    hours: { type: [Number], default: undefined }, // [open, close] in local hours; [0, 24] = always open
    price: { type: Number, min: 0, max: 3, default: 0 }, // 0 free … 3 premium
    tags: { type: [String], default: [] },
    family: { type: Boolean, default: false },
    image: String,
    route: { type: String, enum: ['reception', 'concierge', 'housekeeping', 'travel', 'bill', 'community'] },
  },
  { timestamps: true },
);
export const Place = model('Place', placeSchema);
