import { Conversation, Message, TIERS, User, type UserDoc } from '../models/index.js';

/** Support threads every new customer gets. Staff answer them from the admin panel inbox. */
export const SUPPORT_THREADS = [
  {
    kind: 'reception', title: 'Customer support', subtitle: 'Bookings, payments & changes · 24/7',
    author: 'Azure Bay Support',
    welcome: (first: string) => `Hi ${first}, welcome to Azure Bay! Message us here about any booking, payment or change — we reply around the clock.`,
  },
  {
    kind: 'concierge', title: 'Travel concierge', subtitle: 'Hotel tips & special requests',
    author: 'Azure Bay Concierge',
    welcome: () => 'Need help choosing a hotel, or have a special request for your stay (late arrival, crib, quiet room)? Just ask.',
  },
] as const;

/** Creates the customer's support conversations. Idempotent: safe to call again. */
export async function onboardGuest(guest: Pick<UserDoc, '_id' | 'name'>) {
  const first = guest.name.split(' ')[0];
  for (const t of SUPPORT_THREADS) {
    if (await Conversation.exists({ guest: guest._id, kind: t.kind })) continue;
    const conv = await Conversation.create({ kind: t.kind, title: t.title, subtitle: t.subtitle, guest: guest._id });
    await Message.create({ conversation: conv._id, authorName: t.author, fromStaff: true, text: t.welcome(first) });
  }
  return User.findById(guest._id).lean<UserDoc>();
}

const TIER_MIN: Record<(typeof TIERS)[number], number> = { Silver: 0, Gold: 2_000, Platinum: 10_000 };
export const tierFor = (points: number) => [...TIERS].reverse().find((t) => points >= TIER_MIN[t])!;
export const nextTier = (points: number) => TIERS.map((t) => ({ tier: t, min: TIER_MIN[t] })).find((t) => t.min > points) ?? null;
