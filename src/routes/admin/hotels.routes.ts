import { Router } from 'express';
import { z } from 'zod';
import { config } from '../../config/index.js';
import { currentUser } from '../../middleware/auth.js';
import { HotelBooking, Post, Place, TravelOption, TravelBooking, TIERS, PLACE_CATEGORIES, TRAVEL_KINDS } from '../../models/index.js';
import { track } from '../../services/activity.service.js';
import { openStayFilter } from '../../services/stay.service.js';
import { HttpError } from '../../utils/httpError.js';
import { toObjectId } from '../../utils/objectId.js';
import { absoluteUrl } from '../../utils/uploads.js';

/** Per-hotel setup: places & services (AI search), transfer/tour options, community. */
export const hotelsRoutes = Router();

hotelsRoutes.get('/hotels', async (_req, res) => {
  const rows = await HotelBooking.aggregate([
    { $match: { status: 'Confirmed' } },
    { $sort: { createdAt: -1 } },
    { $group: { _id: '$hotelId', name: { $first: '$hotelName' }, city: { $first: '$city' }, country: { $first: '$country' }, photo: { $first: '$hotelPhoto' }, stays: { $sum: 1 } } },
    { $sort: { stays: -1 } }, { $limit: 300 },
  ]);
  const ids = rows.map((r) => r._id as string);
  const [places, options, posts, open] = await Promise.all([
    Place.aggregate([{ $match: { hotelId: { $in: ids } } }, { $group: { _id: '$hotelId', n: { $sum: 1 } } }]),
    TravelOption.aggregate([{ $match: { hotelId: { $in: ids } } }, { $group: { _id: '$hotelId', n: { $sum: 1 } } }]),
    Post.aggregate([{ $match: { hotelId: { $in: ids } } }, { $group: { _id: '$hotelId', n: { $sum: 1 } } }]),
    HotelBooking.aggregate([{ $match: { hotelId: { $in: ids }, ...openStayFilter() } }, { $group: { _id: '$hotelId', n: { $sum: 1 } } }]),
  ]);
  const count = (list: { _id: string; n: number }[]) => new Map(list.map((r) => [r._id, r.n]));
  const [pl, op, po, os] = [count(places), count(options), count(posts), count(open)];
  res.json(rows.map((r) => ({ id: r._id, name: r.name, city: r.city, country: r.country, photo: r.photo, stays: r.stays, openStays: os.get(r._id) ?? 0, places: pl.get(r._id) ?? 0, travelOptions: op.get(r._id) ?? 0, posts: po.get(r._id) ?? 0 })));
});

const placeBody = z.object({
  category: z.enum(PLACE_CATEGORIES),
  name: z.string().trim().min(2).max(80),
  blurb: z.string().trim().max(400).default(''),
  location: z.string().trim().max(80).default(''),
  hours: z.tuple([z.number().int().min(0).max(24), z.number().int().min(0).max(24)]).nullable().optional(),
  price: z.number().int().min(0).max(3).default(0),
  tags: z.array(z.string().trim().toLowerCase().max(30)).max(20).default([]),
  family: z.boolean().default(false),
  image: z.string().url().max(500).optional().or(z.literal('')),
  route: z.enum(['reception', 'concierge', 'housekeeping', 'travel', 'bill', 'community']).nullable().optional(),
});

hotelsRoutes.get('/hotels/:hotelId/places', async (req, res) => {
  res.json(await Place.find({ hotelId: String(req.params.hotelId) }).sort({ category: 1, name: 1 }));
});
hotelsRoutes.post('/hotels/:hotelId/places', async (req, res) => {
  const body = placeBody.parse(req.body);
  res.status(201).json(await Place.create({ ...body, hours: body.hours ?? undefined, image: body.image || undefined, route: body.route ?? undefined, hotelId: String(req.params.hotelId) }));
});
hotelsRoutes.patch('/places/:id', async (req, res) => {
  const body = placeBody.partial().parse(req.body);
  const set: Record<string, unknown> = { ...body };
  const unset: Record<string, 1> = {};
  if (body.hours === null) { delete set.hours; unset.hours = 1; }
  if (body.route === null) { delete set.route; unset.route = 1; }
  if (body.image === '') { delete set.image; unset.image = 1; }
  const p = await Place.findByIdAndUpdate(toObjectId(String(req.params.id)), { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) }, { new: true, runValidators: true });
  if (!p) throw new HttpError(404, 'Place not found.');
  res.json(p);
});
hotelsRoutes.delete('/places/:id', async (req, res) => {
  await Place.deleteOne({ _id: toObjectId(String(req.params.id)) });
  res.json({ ok: true });
});

const travelOptionBody = z.object({
  kind: z.enum(TRAVEL_KINDS),
  title: z.string().trim().min(2).max(100),
  detail: z.string().trim().max(400).default(''),
  duration: z.string().trim().max(30).default(''),
  price: z.number().min(0).max(100_000),
  currency: z.string().trim().length(3).toUpperCase().default(config.hotels.currency),
  perPerson: z.boolean().default(false),
  maxGuests: z.number().int().min(1).max(50).default(4),
  minTier: z.enum(TIERS).default('Silver'),
  image: z.string().url().max(500).optional().or(z.literal('')),
  active: z.boolean().default(true),
});
hotelsRoutes.get('/hotels/:hotelId/travel-options', async (req, res) => {
  res.json(await TravelOption.find({ hotelId: String(req.params.hotelId) }).sort({ kind: 1, price: 1 }));
});
hotelsRoutes.post('/hotels/:hotelId/travel-options', async (req, res) => {
  const body = travelOptionBody.parse(req.body);
  res.status(201).json(await TravelOption.create({ ...body, image: body.image || undefined, hotelId: String(req.params.hotelId) }));
});
hotelsRoutes.patch('/travel-options/:id', async (req, res) => {
  const body = travelOptionBody.partial().parse(req.body);
  const o = await TravelOption.findByIdAndUpdate(toObjectId(String(req.params.id)), { $set: { ...body, ...(body.image === '' ? { image: undefined } : {}) } }, { new: true, runValidators: true });
  if (!o) throw new HttpError(404, 'Option not found.');
  res.json(o);
});
hotelsRoutes.delete('/travel-options/:id', async (req, res) => {
  // Keep history intact: options that were booked are only deactivated.
  const used = await TravelBooking.exists({ option: toObjectId(String(req.params.id)) });
  if (used) await TravelOption.updateOne({ _id: toObjectId(String(req.params.id)) }, { active: false });
  else await TravelOption.deleteOne({ _id: toObjectId(String(req.params.id)) });
  res.json({ ok: true, deactivated: !!used });
});

hotelsRoutes.get('/hotels/:hotelId/posts', async (req, res) => {
  const posts = await Post.find({ hotelId: String(req.params.hotelId) }).sort({ createdAt: -1 }).limit(200).lean();
  res.json(posts.map((p) => ({
    id: String(p._id), authorName: p.authorName, official: p.official, room: p.room, text: p.text, tag: p.tag, when: p.when, location: p.location,
    capacity: p.capacity, image: absoluteUrl(req, p.image), likes: p.likes.length, going: p.going.length, comments: p.comments.length, at: p.createdAt,
  })));
});
hotelsRoutes.post('/hotels/:hotelId/posts', async (req, res) => {
  const body = z.object({
    text: z.string().trim().min(2).max(1000),
    when: z.coerce.date().optional(),
    location: z.string().trim().max(120).optional(),
    capacity: z.number().int().min(1).max(500).optional(),
    image: z.string().url().max(500).optional(),
  }).parse(req.body);
  const hotelId = String(req.params.hotelId);
  const hb = await HotelBooking.findOne({ hotelId }).select('hotelName').lean();
  res.status(201).json(await Post.create({ ...body, hotelId, hotelName: hb?.hotelName, tag: 'Event', official: true, authorName: `${hb?.hotelName ?? 'Hotel'} team`, author: currentUser(req)._id }));
});
hotelsRoutes.delete('/posts/:id', async (req, res) => {
  const p = await Post.findByIdAndDelete(toObjectId(String(req.params.id)));
  if (p) track(req, currentUser(req), 'community_post', `Staff removed a post in ${p.hotelName ?? p.hotelId}: ${p.text.slice(0, 60)}`, { postId: String(p._id) });
  res.json({ ok: true });
});
