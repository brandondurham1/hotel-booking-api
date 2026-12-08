import mongoose, { Schema } from 'mongoose';
import { ref } from './helpers.js';

const { model } = mongoose;
import { TIERS } from './user.model.js';

// ---------- Transfers, tours & departure services ----------
export const TRAVEL_KINDS = ['Transfer', 'Tour', 'Departure'] as const;
const travelOptionSchema = new Schema(
  {
    hotelId: { type: String, required: true, index: true },
    kind: { type: String, enum: TRAVEL_KINDS, required: true },
    title: { type: String, required: true, maxlength: 100 },
    detail: { type: String, default: '', maxlength: 400 },
    duration: { type: String, default: '' },
    price: { type: Number, min: 0, default: 0 },
    currency: { type: String, default: 'USD' },
    perPerson: { type: Boolean, default: false },
    maxGuests: { type: Number, min: 1, max: 50, default: 4 },
    minTier: { type: String, enum: TIERS, default: 'Silver' },
    image: String,
    active: { type: Boolean, default: true },
  },
  { timestamps: true },
);
export const TravelOption = model('TravelOption', travelOptionSchema);

export const TRAVEL_BOOKING_STATUS = ['Requested', 'Confirmed', 'Completed', 'Cancelled'] as const;
const travelBookingSchema = new Schema(
  {
    guest: { ...ref('User'), required: true, index: true },
    hotelBooking: { ...ref('HotelBooking'), required: true, index: true },
    option: { ...ref('TravelOption'), required: true },
    kind: { type: String, enum: TRAVEL_KINDS },
    title: String,
    image: String,
    when: { type: Date, required: true },
    guests: { type: Number, min: 1 },
    price: Number,
    currency: String,
    note: { type: String, maxlength: 500 }, // flight number, pickup details…
    status: { type: String, enum: TRAVEL_BOOKING_STATUS, default: 'Requested', index: true },
    history: [{ status: String, at: Date, by: String, _id: false }],
  },
  { timestamps: true },
);
export const TravelBooking = model('TravelBooking', travelBookingSchema);
