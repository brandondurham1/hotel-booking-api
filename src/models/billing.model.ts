import mongoose, { Schema } from 'mongoose';
import { ref } from './helpers.js';

const { model } = mongoose;

// ---------- Room bill ----------
export const OUTLETS = ['Room', 'Dining', 'Bar', 'Spa', 'Travel', 'Minibar', 'Laundry', 'Other'] as const;
const chargeSchema = new Schema(
  {
    guest: { ...ref('User'), required: true, index: true },
    hotelBooking: { ...ref('HotelBooking'), index: true },
    label: { type: String, required: true, maxlength: 120 },
    outlet: { type: String, enum: OUTLETS, required: true },
    amount: { type: Number, required: true, min: 0 },
    currency: { type: String, default: 'USD' },
    status: { type: String, enum: ['Pending', 'Paid', 'Void'], default: 'Pending', index: true },
    travelBooking: ref('TravelBooking'),
    payment: ref('Payment'),
    postedBy: String,
    postedAt: { type: Date, default: Date.now },
  },
  { timestamps: true },
);
export const Charge = model('Charge', chargeSchema);

/** One card payment (Stripe Checkout session) covering one or more charges. */
const paymentSchema = new Schema(
  {
    guest: { ...ref('User'), required: true, index: true },
    hotelBooking: ref('HotelBooking'),
    charges: [ref('Charge')],
    amount: Number,
    currency: String,
    provider: { type: String, default: 'stripe' },
    method: { type: String, default: 'card' },
    status: { type: String, enum: ['Pending', 'Paid', 'Expired', 'Failed'], default: 'Pending', index: true },
    stripeSessionId: { type: String, index: true },
    stripePaymentIntent: String,
    returnToken: { type: String, select: false },
    appReturnUrl: { type: String, select: false },
    reference: String,
    paidAt: Date,
  },
  { timestamps: true },
);
export const Payment = model('Payment', paymentSchema);
