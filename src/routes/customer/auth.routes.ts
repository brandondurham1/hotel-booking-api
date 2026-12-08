import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { signToken } from '../../middleware/auth.js';
import { User, type UserDoc } from '../../models/index.js';
import { track } from '../../services/activity.service.js';
import { onboardGuest } from '../../services/onboarding.service.js';
import { HttpError } from '../../utils/httpError.js';
import { publicUser } from './serializers.js';

/** Sign up and sign in (public). */
export const authRoutes = Router();

const credentials = z.object({ email: z.string().trim().toLowerCase().email('Enter a valid email address.'), password: z.string().min(6, 'Password must be at least 6 characters.') });

authRoutes.post('/auth/register', async (req, res) => {
  const body = credentials.extend({ name: z.string().trim().min(2, 'Enter your full name.').max(80) }).parse(req.body);
  if (await User.exists({ email: body.email })) throw new HttpError(409, 'An account with this email already exists. Sign in instead.');
  const created = await User.create({ email: body.email, name: body.name, passwordHash: await bcrypt.hash(body.password, 10), role: 'guest' });
  const user = await onboardGuest(created);
  track(req, created, 'register', `New account: ${created.name} <${created.email}>`);
  res.status(201).json({ token: signToken(created), user: publicUser(user!) });
});

authRoutes.post('/auth/login', async (req, res) => {
  const body = credentials.parse(req.body);
  const user = await User.findOne({ email: body.email }).select('+passwordHash').lean<UserDoc & { passwordHash: string }>();
  if (!user || !(await bcrypt.compare(body.password, user.passwordHash))) throw new HttpError(401, 'Email or password is incorrect.');
  if (user.role === 'guest') {
    await onboardGuest(user); // accounts created before support chats existed get them now
    track(req, user, 'sign_in', `Signed in: ${user.name}`);
  }
  res.json({ token: signToken(user), user: publicUser(user) });
});
