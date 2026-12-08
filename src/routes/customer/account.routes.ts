import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { currentUser, signToken } from '../../middleware/auth.js';
import { User, Ticket, HotelBooking, type UserDoc } from '../../models/index.js';
import { track } from '../../services/activity.service.js';
import { unreadFor } from '../../services/chat.service.js';
import { HttpError } from '../../utils/httpError.js';
import { publicUser } from './serializers.js';

/** The signed-in customer's profile and home summary. */
export const accountRoutes = Router();

accountRoutes.get('/me', async (req, res) => {
  const user = currentUser(req);
  const today = new Date().toISOString().slice(0, 10);
  const [openTickets, unread, upcomingTrips] = await Promise.all([
    Ticket.countDocuments({ guest: user._id, status: { $ne: 'Resolved' } }),
    unreadFor(user._id),
    HotelBooking.countDocuments({ guest: user._id, status: 'Confirmed', checkout: { $gte: today } }),
    User.updateOne({ _id: user._id }, { lastSeenAt: new Date() }),
  ]);
  res.json({ user: publicUser(user), summary: { openTickets, unread, upcomingTrips } });
});

accountRoutes.patch('/me', async (req, res) => {
  const patch = z.object({
    name: z.string().trim().min(2).max(80).optional(),
    phone: z.string().trim().max(30).optional(),
  }).parse(req.body);
  const user = await User.findByIdAndUpdate(currentUser(req)._id, patch, { new: true }).lean<UserDoc>();
  res.json({ user: publicUser(user!) });
});

/**
 * Change my password. Every other device is signed out; this device gets a fresh session token
 * (issued after the change, so it stays valid).
 */
accountRoutes.post('/me/password', async (req, res) => {
  const body = z.object({
    currentPassword: z.string().min(1, 'Enter your current password.'),
    newPassword: z.string().min(6, 'Your new password must be at least 6 characters.').max(128),
  }).parse(req.body);
  if (body.currentPassword === body.newPassword) throw new HttpError(400, 'Choose a password different from your current one.');
  const user = await User.findById(currentUser(req)._id).select('+passwordHash');
  if (!user || !(await bcrypt.compare(body.currentPassword, user.passwordHash))) throw new HttpError(400, 'Your current password is incorrect.');
  user.passwordHash = await bcrypt.hash(body.newPassword, 10);
  user.passwordChangedAt = new Date();
  await user.save();
  track(req, user, 'password_changed', 'Changed their password (other devices signed out)');
  res.json({ token: signToken(user) });
});

/** Sign out on every device, including this one. */
accountRoutes.post('/me/sign-out-everywhere', async (req, res) => {
  const user = currentUser(req);
  await User.updateOne({ _id: user._id }, { passwordChangedAt: new Date() });
  track(req, user, 'signed_out_everywhere', 'Signed out on all devices');
  res.json({ ok: true });
});
