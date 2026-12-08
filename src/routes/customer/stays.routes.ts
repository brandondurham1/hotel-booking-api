import { Router, type Request } from 'express';
import { z } from 'zod';
import { HttpError } from '../../utils/httpError.js';
import { currentUser, requireAuth } from '../../middleware/auth.js';
import { track } from '../../services/activity.service.js';
import { publicOrigin } from '../../services/hotelBooking.service.js';
import { hotelDetails } from '../../integrations/liteapi.js';
import { ensureStayThreads, myStay, openStayFilter, stayPhase, stayView, type StayBooking } from '../../services/stay.service.js';
import { staySearch, type StayPlace } from '../../services/search/staySearch.service.js';
import { settlePayment, startCheckout } from '../../services/payment.service.js';
import { absoluteUrl, saveBase64Image } from '../../utils/uploads.js';
import { toObjectId } from '../../utils/objectId.js';
import {
  Charge, HotelBooking, Payment, Place, Post, POST_TAGS, PRIORITIES, Ticket, TICKET_CATEGORIES, TIERS, TravelBooking, TravelOption,
} from '../../models/index.js';

/** Everything a guest does during a confirmed stay. Mounted at /api/stays. */
export const staysRoutes = Router();
staysRoutes.use(requireAuth('guest'));

const firstName = (n: string) => n.split(' ')[0];

// ---------------- Stays ----------------
staysRoutes.get('/', async (req, res) => {
  const bookings = await HotelBooking.find({ guest: currentUser(req)._id, ...openStayFilter() }).sort({ checkin: 1 });
  const open = bookings.filter((b) => stayPhase(b));
  // The "My stay" tab shows the hotel chats straight from this list, so make sure they exist (idempotent).
  for (const b of open) await ensureStayThreads(b, currentUser(req));
  res.json(await Promise.all(open.map((b) => stayView(b, currentUser(req)._id))));
});

staysRoutes.get('/:id', async (req, res) => {
  const b = await myStay(req);
  await ensureStayThreads(b, currentUser(req));
  res.json(await stayView(b, currentUser(req)._id));
});

// ---------------- Reception: service requests for this stay ----------------
staysRoutes.get('/:id/tickets', async (req, res) => {
  const b = await myStay(req);
  res.json(await Ticket.find({ hotelBooking: b._id }).sort({ createdAt: -1 }).limit(100));
});

const STAY_CATEGORIES = ['Front desk', 'Housekeeping', 'Maintenance', 'Amenities', 'Billing'] as const;
staysRoutes.post('/:id/tickets', async (req, res) => {
  const b = await myStay(req);
  const body = z.object({
    category: z.enum([...STAY_CATEGORIES, ...TICKET_CATEGORIES]),
    title: z.string().trim().min(2, 'Describe what you need in a few words.').max(200),
    note: z.string().trim().max(1000).optional(),
    priority: z.enum(PRIORITIES).default('Normal'),
  }).parse(req.body);
  const u = currentUser(req);
  const ticket = await Ticket.create({
    ...body, code: `T-${Date.now().toString(36).slice(-5).toUpperCase()}`, guest: u._id, guestName: u.name,
    hotelBooking: b._id, room: b.stay?.room, history: [{ status: 'Open', at: new Date(), by: u.name }],
  });
  track(req, u, 'service_request', `Request at ${b.hotelName}${b.stay?.room ? ` (room ${b.stay.room})` : ''}: ${body.title}`, { bookingId: String(b._id), category: body.category, priority: body.priority });
  res.status(201).json(ticket);
});

// ---------------- Community: guests at the same hotel ----------------
const serializePost = (p: Record<string, any>, uid: string, req: Request) => ({
  id: String(p._id), authorName: p.authorName, authorAvatar: p.authorAvatar, official: p.official, room: p.room,
  text: p.text, tag: p.tag, when: p.when, location: p.location, capacity: p.capacity, image: absoluteUrl(req, p.image), at: p.createdAt,
  likes: p.likes.length, liked: p.likes.some((x: unknown) => String(x) === uid),
  going: p.going.length, joined: p.going.some((x: unknown) => String(x) === uid),
  mine: String(p.author) === uid,
  comments: p.comments.map((c: Record<string, any>) => ({ id: String(c._id), authorName: c.authorName, text: c.text, at: c.createdAt })),
});

staysRoutes.get('/:id/posts', async (req, res) => {
  const b = await myStay(req);
  const posts = await Post.find({ hotelId: b.hotelId }).sort({ createdAt: -1 }).limit(100).lean();
  res.json(posts.map((p) => serializePost(p, String(currentUser(req)._id), req)));
});

staysRoutes.post('/:id/posts', async (req, res) => {
  const b = await myStay(req);
  const body = z.object({
    text: z.string().trim().min(2, 'Write a little more.').max(1000),
    tag: z.enum(POST_TAGS).exclude(['Event']),
    when: z.coerce.date().optional(),
    location: z.string().trim().max(120).optional(),
    capacity: z.number().int().min(2).max(500).optional(),
    showRoom: z.boolean().default(false),
    image: z.object({ base64: z.string().min(10), mimeType: z.string().optional() }).optional(),
  }).parse(req.body);
  const u = currentUser(req);
  const image = body.image ? await saveBase64Image(body.image.base64, body.image.mimeType) : undefined;
  const post = await Post.create({
    hotelId: b.hotelId, hotelName: b.hotelName, author: u._id, authorName: u.name, authorAvatar: u.avatar,
    room: body.showRoom ? b.stay?.room : undefined, text: body.text, tag: body.tag, when: body.when, location: body.location, capacity: body.capacity, image,
  });
  track(req, u, 'community_post', `Posted in ${b.hotelName} community: ${body.text.slice(0, 80)}`, { bookingId: String(b._id), tag: body.tag });
  res.status(201).json(serializePost(post.toObject(), String(u._id), req));
});

async function hotelPost(b: StayBooking, postId: string) {
  const post = await Post.findOne({ _id: toObjectId(postId, 'Post not found.'), hotelId: b.hotelId });
  if (!post) throw new HttpError(404, 'Post not found.');
  return post;
}

staysRoutes.post('/:id/posts/:postId/like', async (req, res) => {
  const b = await myStay(req);
  const post = await hotelPost(b, String(req.params.postId));
  const uid = currentUser(req)._id;
  const liked = post.likes.some((x) => x.equals(uid));
  await Post.updateOne({ _id: post._id }, liked ? { $pull: { likes: uid } } : { $addToSet: { likes: uid } });
  res.json(serializePost((await Post.findById(post._id).lean())!, String(uid), req));
});

staysRoutes.post('/:id/posts/:postId/join', async (req, res) => {
  const b = await myStay(req);
  const post = await hotelPost(b, String(req.params.postId));
  const uid = currentUser(req)._id;
  const joined = post.going.some((x) => x.equals(uid));
  if (!joined && post.capacity && post.going.length >= post.capacity) throw new HttpError(409, 'This one is full.');
  await Post.updateOne({ _id: post._id }, joined ? { $pull: { going: uid } } : { $addToSet: { going: uid } });
  res.json(serializePost((await Post.findById(post._id).lean())!, String(uid), req));
});

staysRoutes.post('/:id/posts/:postId/comments', async (req, res) => {
  const b = await myStay(req);
  const { text } = z.object({ text: z.string().trim().min(1).max(500) }).parse(req.body);
  const post = await hotelPost(b, String(req.params.postId));
  const u = currentUser(req);
  await Post.updateOne({ _id: post._id }, { $push: { comments: { author: u._id, authorName: firstName(u.name), text } } });
  res.status(201).json(serializePost((await Post.findById(post._id).lean())!, String(u._id), req));
});

staysRoutes.delete('/:id/posts/:postId', async (req, res) => {
  const b = await myStay(req);
  const post = await hotelPost(b, String(req.params.postId));
  if (!post.author?.equals(currentUser(req)._id)) throw new HttpError(403, 'You can only delete your own posts.');
  await post.deleteOne();
  res.json({ ok: true });
});

// ---------------- Explore: places + AI search ----------------
async function placesFor(b: StayBooking): Promise<StayPlace[]> {
  const rows = await Place.find({ hotelId: b.hotelId }).sort({ category: 1, name: 1 }).lean();
  return rows.map((p) => ({
    id: String(p._id), key: String(p._id), category: p.category, name: p.name, blurb: p.blurb ?? '', location: p.location ?? '',
    hours: p.hours?.length === 2 ? p.hours : undefined, price: p.price ?? 0, tags: p.tags ?? [], family: !!p.family, image: p.image ?? undefined, route: p.route ?? undefined,
  }));
}

staysRoutes.get('/:id/explore', async (req, res) => {
  const b = await myStay(req);
  const [places, hotel] = await Promise.all([placesFor(b), hotelDetails(b.hotelId).catch(() => null)]);
  res.json({
    places,
    facilities: hotel?.facilities ?? [],
    checkIn: hotel?.checkIn ?? '', checkOut: hotel?.checkOut ?? '',
    description: hotel?.description.slice(0, 600) ?? '',
  });
});

staysRoutes.post('/:id/search', async (req, res) => {
  const b = await myStay(req);
  const body = z.object({
    q: z.string().trim().min(1).max(200),
    hour: z.number().int().min(0).max(23).optional(), // guest's local hour, for "open now"
    localTime: z.string().max(60).optional(),
  }).parse(req.body);
  const [places, hotel] = await Promise.all([placesFor(b), hotelDetails(b.hotelId).catch(() => null)]);
  const hour = body.hour ?? new Date().getHours();
  const out = await staySearch({ query: body.q, hotel, places, hour, localTime: body.localTime ?? `${hour}:00` });
  track(req, currentUser(req), 'stay_search', `Asked at ${b.hotelName}: “${body.q}” → ${out.results.length} places, ${out.facilities.length} facilities (${out.source})`, { bookingId: String(b._id), q: body.q, source: out.source });
  res.json(out);
});

// ---------------- Travel: transfers, tours, departure ----------------
const TIER_RANK = Object.fromEntries(TIERS.map((t, i) => [t, i])) as Record<(typeof TIERS)[number], number>;

staysRoutes.get('/:id/travel', async (req, res) => {
  const b = await myStay(req);
  const [options, bookings] = await Promise.all([
    TravelOption.find({ hotelId: b.hotelId, active: true }).sort({ kind: 1, price: 1 }).lean(),
    TravelBooking.find({ hotelBooking: b._id }).sort({ when: 1 }).lean(),
  ]);
  res.json({
    options: options.map((o) => ({ ...o, id: String(o._id), _id: undefined })),
    bookings: bookings.map((t) => ({ ...t, id: String(t._id), _id: undefined, option: String(t.option) })),
  });
});

staysRoutes.post('/:id/travel', async (req, res) => {
  const b = await myStay(req);
  const body = z.object({
    optionId: z.string(),
    when: z.coerce.date(),
    guests: z.number().int().min(1).max(50),
    note: z.string().trim().max(500).optional(),
  }).parse(req.body);
  const u = currentUser(req);
  const opt = await TravelOption.findOne({ _id: toObjectId(body.optionId, 'Option not found.'), hotelId: b.hotelId, active: true }).lean();
  if (!opt) throw new HttpError(404, 'Option not found.');
  if (TIER_RANK[u.tier as keyof typeof TIER_RANK] < TIER_RANK[opt.minTier as keyof typeof TIER_RANK]) throw new HttpError(403, `${opt.title} is for ${opt.minTier} members and above.`);
  if (body.guests > opt.maxGuests) throw new HttpError(400, `Up to ${opt.maxGuests} guests for this option.`);
  if (body.when.getTime() < Date.now() + 30 * 60_000) throw new HttpError(400, 'Choose a time at least 30 minutes from now.');
  const price = Math.round((opt.perPerson ? opt.price * body.guests : opt.price) * 100) / 100;
  const tb = await TravelBooking.create({
    guest: u._id, hotelBooking: b._id, option: opt._id, kind: opt.kind, title: opt.title, image: opt.image, when: body.when,
    guests: body.guests, price, currency: opt.currency, note: body.note, status: 'Requested', history: [{ status: 'Requested', at: new Date(), by: u.name }],
  });
  track(req, u, 'travel_requested', `Requested ${opt.title} for ${body.when.toISOString().slice(0, 16).replace('T', ' ')} · ${body.guests} guests · ${opt.currency} ${price}`, { bookingId: String(b._id), travelBookingId: String(tb._id) });
  res.status(201).json({ ...tb.toObject(), id: String(tb._id) });
});

staysRoutes.post('/:id/travel/:tbId/cancel', async (req, res) => {
  const b = await myStay(req);
  const tb = await TravelBooking.findOne({ _id: toObjectId(String(req.params.tbId)), hotelBooking: b._id, status: { $in: ['Requested', 'Confirmed'] } });
  if (!tb) throw new HttpError(404, 'Booking not found.');
  if (tb.when.getTime() < Date.now() + 2 * 3600_000) throw new HttpError(400, 'Less than 2 hours to go — please message the concierge to cancel.');
  tb.status = 'Cancelled';
  tb.history.push({ status: 'Cancelled', at: new Date(), by: currentUser(req).name });
  await tb.save();
  await Charge.updateMany({ travelBooking: tb._id, status: 'Pending' }, { status: 'Void' });
  res.json({ ...tb.toObject(), id: String(tb._id) });
});

// ---------------- Room bill & card payments ----------------
staysRoutes.get('/:id/bill', async (req, res) => {
  const b = await myStay(req);
  const [charges, payments] = await Promise.all([
    Charge.find({ hotelBooking: b._id, status: { $ne: 'Void' } }).sort({ postedAt: -1 }).lean(),
    Payment.find({ hotelBooking: b._id, status: 'Paid' }).sort({ paidAt: -1 }).lean(),
  ]);
  res.json({
    charges: charges.map((c) => ({ id: String(c._id), label: c.label, outlet: c.outlet, amount: c.amount, currency: c.currency, status: c.status, postedAt: c.postedAt })),
    payments: payments.map((p) => ({ id: String(p._id), amount: p.amount, currency: p.currency, reference: p.reference, paidAt: p.paidAt, method: p.method })),
  });
});

staysRoutes.post('/:id/payments', async (req, res) => {
  const b = await myStay(req);
  const body = z.object({ chargeIds: z.array(z.string()).min(1).max(100), returnUrl: z.string().url().max(500).optional() }).parse(req.body);
  if (body.returnUrl && !['azurebay:', 'exp:', 'exps:', 'http:', 'https:'].includes(new URL(body.returnUrl).protocol)) throw new HttpError(400, 'Invalid return link.');
  const u = currentUser(req);
  const charges = await Charge.find({ _id: { $in: body.chargeIds.map((id) => toObjectId(id)) }, hotelBooking: b._id, status: 'Pending' }).lean();
  if (charges.length !== body.chargeIds.length) throw new HttpError(409, 'Some charges were already paid or changed. Please refresh.');
  const { payment, url } = await startCheckout({
    guestId: u._id, guestEmail: u.email, bookingId: b._id, hotelName: b.hotelName ?? 'Hotel', charges, origin: publicOrigin(req), appReturnUrl: body.returnUrl,
  });
  res.status(201).json({ paymentId: String(payment._id), checkoutUrl: url });
});

/** The app calls this when the payment window closes, in case Stripe's redirect never reached the server. */
staysRoutes.post('/:id/payments/:paymentId/check', async (req, res) => {
  const b = await myStay(req);
  const p = await Payment.findOne({ _id: toObjectId(String(req.params.paymentId)), hotelBooking: b._id });
  if (!p) throw new HttpError(404, 'Payment not found.');
  const settled = await settlePayment(p._id);
  if (settled?.status === 'Paid' && p.status === 'Pending') {
    track(req, currentUser(req), 'bill_paid', `Paid ${settled.currency} ${settled.amount} at ${b.hotelName} (${settled.reference})`, { bookingId: String(b._id), paymentId: String(p._id) });
  }
  res.json({ id: String(p._id), status: settled?.status ?? p.status, amount: p.amount, currency: p.currency, reference: p.reference });
});
