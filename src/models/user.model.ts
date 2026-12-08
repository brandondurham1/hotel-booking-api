import mongoose, { Schema, type InferSchemaType, type Types } from 'mongoose';

const { model } = mongoose;

// ---------- Users (customers + staff) ----------
export const TIERS = ['Silver', 'Gold', 'Platinum'] as const;
const userSchema = new Schema(
  {
    role: { type: String, enum: ['guest', 'staff'], default: 'guest', index: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    name: { type: String, required: true, trim: true },
    phone: { type: String, default: '' },
    avatar: { type: String, default: '' },
    department: { type: String, default: '' }, // staff only
    // Loyalty: customers earn 1 point per currency unit of confirmed stays.
    tier: { type: String, enum: TIERS, default: 'Silver' },
    points: { type: Number, default: 0 },
    lastSeenAt: Date,
    /** Sessions (JWTs) issued before this moment are rejected — set when a password is reset. */
    passwordChangedAt: Date,
  },
  { timestamps: true },
);
export type UserDoc = InferSchemaType<typeof userSchema> & { _id: Types.ObjectId };
export const User = model('User', userSchema);
