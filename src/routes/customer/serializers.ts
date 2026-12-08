import { type UserDoc } from '../../models/index.js';
import { nextTier } from '../../services/onboarding.service.js';

/** The customer's own profile as the app sees it. */
export const publicUser = (u: UserDoc) => ({
  id: String(u._id), role: u.role, email: u.email, name: u.name, phone: u.phone, avatar: u.avatar, tier: u.tier, points: u.points,
  nextTier: nextTier(u.points ?? 0), createdAt: (u as { createdAt?: Date }).createdAt,
});
