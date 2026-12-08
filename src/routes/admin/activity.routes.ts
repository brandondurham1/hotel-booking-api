import { Router } from 'express';
import { z } from 'zod';
import { Activity, ACTIVITY_TYPES } from '../../models/index.js';
import { toObjectId } from '../../utils/objectId.js';
import { DAY, startOfDay } from '../../utils/time.js';
import { serializeActivity } from './serializers.js';

/** Live customer activity feed. */
export const activityRoutes = Router();

activityRoutes.get('/activity', async (req, res) => {
  const q = z.object({
    user: z.string().optional(),
    type: z.enum(ACTIVITY_TYPES).optional(),
    before: z.coerce.date().optional(),
    limit: z.coerce.number().int().min(1).max(500).default(150),
  }).parse(req.query);
  const filter: Record<string, unknown> = {};
  if (q.user) filter.user = toObjectId(q.user);
  if (q.type) filter.type = q.type;
  if (q.before) filter.createdAt = { $lt: q.before };
  const weekAgo = new Date(Date.now() - 7 * DAY);
  const [items, byType, destinations, customers] = await Promise.all([
    Activity.find(filter).sort({ createdAt: -1 }).limit(q.limit).lean(),
    Activity.aggregate([{ $match: { createdAt: { $gte: startOfDay() } } }, { $group: { _id: '$type', n: { $sum: 1 } } }]),
    Activity.aggregate([
      { $match: { type: 'hotel_search', createdAt: { $gte: weekAgo } } },
      { $group: { _id: { $ifNull: ['$meta.city', { $ifNull: ['$meta.place', 'Near me'] }] }, country: { $first: '$meta.country' }, n: { $sum: 1 } } },
      { $sort: { n: -1 } }, { $limit: 8 },
    ]),
    Activity.aggregate([
      { $sort: { createdAt: -1 } },
      { $group: { _id: '$user', name: { $first: '$userName' }, email: { $first: '$userEmail' }, last: { $first: '$createdAt' }, lastSummary: { $first: '$summary' }, n: { $sum: 1 } } },
      { $sort: { last: -1 } }, { $limit: 200 },
    ]),
  ]);
  res.json({
    items: items.map(serializeActivity),
    today: Object.fromEntries(byType.map((t) => [t._id, t.n])),
    topDestinations: destinations.map((d) => ({ name: d._id, country: d.country, searches: d.n })),
    customers: customers.filter((c) => c._id).map((c) => ({ id: String(c._id), name: c.name, email: c.email, lastActive: c.last, lastAction: c.lastSummary, actions: c.n })),
  });
});
