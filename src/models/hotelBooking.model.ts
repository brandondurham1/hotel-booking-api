import mongoose, { Schema } from 'mongoose';
import { ref } from './helpers.js';

const { model } = mongoose;

// ---------- Real hotel reservations (via the hotel supplier, see integrations/liteapi.ts) ----------
export const HOTEL_BOOKING_STATUS = ['Awaiting payment', 'Processing', 'Confirmed', 'Cancelled', 'Failed'] as const;
const hotelBookingSchema = new Schema(
  {
    guest: { ...ref('User'), required: true, index: true },
    guestName: String,
    status: { type: String, enum: HOTEL_BOOKING_STATUS, default: 'Awaiting payment', index: true },
    hotelId: { type: String, required: true },
    hotelName: String,
    hotelPhoto: String,
    address: String,
    city: String,
    country: String,
    checkin: { type: String, required: true }, // YYYY-MM-DD (hotel local date)
    checkout: { type: String, required: true },
    adults: Number,
    childrenAges: { type: [Number], default: [] },
    roomName: String,
    boardName: String,
    price: Number,
    currency: String,
    refundable: Boolean,
    freeCancelUntil: String,
    holder: { firstName: String, lastName: String, email: String, phone: String, _id: false },
    paymentMode: { type: String, enum: ['sdk', 'account'] },
    offerId: String,
    prebookId: String,
    // Secrets for the hosted payment form — never sent to the app.
    transactionId: { type: String, select: false },
    paymentSecret: { type: String, select: false },
    payToken: { type: String, select: false, index: true },
    returnUrl: { type: String, select: false },
    supplierBookingId: { type: String, index: true },
    hotelConfirmationCode: String,
    cancellation: { fee: Number, refund: Number, currency: String, at: Date, by: String, _id: false },
    error: String,
    sandbox: Boolean,
    /** Set by staff in the admin panel once the hotel allocates a room. */
    stay: {
      room: String,
      roomNote: String,
      assignedBy: String,
      assignedAt: Date,
      checkedInAt: Date,
      checkedOutAt: Date,
      _id: false,
    },
  },
  { timestamps: true },
);
export const HotelBooking = model('HotelBooking', hotelBookingSchema);
