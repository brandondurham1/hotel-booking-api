/**
 * Creates (or resets the password of) the staff accounts for the admin panel.
 * Never touches customers, bookings or messages — safe to run against a live database.
 *
 *   npm run seed                 → admin@hotel.com / 123456
 *   SEED_ADMIN_PASSWORD=… npm run seed   (use a strong password outside development)
 */
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { connectDb } from '../config/index.js';
import { User } from '../models/index.js';

const STAFF = [
  { email: 'admin@hotel.com', name: 'Maya Chen', department: 'Customer support' },
];

async function main() {
  await connectDb();
  const password = process.env.SEED_ADMIN_PASSWORD ?? '123456';
  const passwordHash = await bcrypt.hash(password, 10);
  for (const s of STAFF) {
    await User.updateOne({ email: s.email }, { $set: { ...s, role: 'staff', passwordHash } }, { upsert: true });
    console.log(`[seed] staff account ready: ${s.email}`);
  }
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
