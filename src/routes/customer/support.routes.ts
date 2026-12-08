import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { currentUser } from '../../middleware/auth.js';
import { Ticket, HotelBooking, TICKET_CATEGORIES, PRIORITIES } from '../../models/index.js';
import { HttpError } from '../../utils/httpError.js';
import { toObjectId } from '../../utils/objectId.js';

/** Support requests (tickets) about bookings, payments and the account. */
export const supportRoutes = Router();

supportRoutes.get('/tickets', async (req, res) => {
  res.json(await Ticket.find({ guest: currentUser(req)._id }).sort({ createdAt: -1 }).limit(100).populate('hotelBooking', 'hotelName checkin checkout'));
});

supportRoutes.post('/tickets', async (req, res) => {
  const body = z.object({
    category: z.enum(TICKET_CATEGORIES),
    title: z.string().trim().min(2, 'Describe the problem in a few words.').max(200),
    note: z.string().trim().max(1000).optional(),
    priority: z.enum(PRIORITIES).default('Normal'),
    hotelBookingId: z.string().optional(),
  }).parse(req.body);
  const u = currentUser(req);
  let hotelBooking: Types.ObjectId | undefined;
  if (body.hotelBookingId) {
    const b = await HotelBooking.findOne({ _id: toObjectId(body.hotelBookingId), guest: u._id }).select('_id').lean();
    if (!b) throw new HttpError(404, 'Booking not found.');
    hotelBooking = b._id;
  }
  const code = `T-${Date.now().toString(36).slice(-5).toUpperCase()}`;
  const ticket = await Ticket.create({
    category: body.category, title: body.title, note: body.note, priority: body.priority, hotelBooking,
    code, guest: u._id, guestName: u.name, history: [{ status: 'Open', at: new Date(), by: u.name }],
  });
  res.status(201).json(ticket);
});
