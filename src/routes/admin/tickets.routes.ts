import { Router } from 'express';
import { z } from 'zod';
import { currentUser } from '../../middleware/auth.js';
import { Ticket, TICKET_FLOW, PRIORITIES } from '../../models/index.js';
import { HttpError } from '../../utils/httpError.js';
import { toObjectId } from '../../utils/objectId.js';
import { DAY } from '../../utils/time.js';
import { serializeTicket } from './serializers.js';

/** Support tickets (drag-and-drop kanban). */
export const ticketsRoutes = Router();

ticketsRoutes.get('/tickets', async (_req, res) => {
  const since = new Date(Date.now() - 30 * DAY);
  const list = await Ticket.find({ $or: [{ status: { $ne: 'Resolved' } }, { updatedAt: { $gte: since } }] })
    .sort({ position: 1, createdAt: 1 }).limit(500).populate('hotelBooking', 'hotelName checkin').lean();
  res.json(list.map(serializeTicket));
});

/** Drag & drop: move a ticket to a column and/or a new position within it. */
ticketsRoutes.post('/tickets/:id/move', async (req, res) => {
  const body = z.object({ status: z.enum(TICKET_FLOW), position: z.number().finite() }).parse(req.body);
  const ticket = await Ticket.findById(toObjectId(String(req.params.id)));
  if (!ticket) throw new HttpError(404, 'Request not found.');
  const s = currentUser(req);
  const update: Record<string, unknown> = { position: body.position };
  const push: Record<string, unknown> = {};
  if (ticket.status !== body.status) {
    update.status = body.status;
    if (!ticket.assignee && body.status !== 'Open') update.assignee = s.name;
    push.history = { status: body.status, at: new Date(), by: s.name };
  }
  // updateOne skips full-document validation, so legacy categories on old tickets don't block a move.
  await Ticket.updateOne({ _id: ticket._id }, { $set: update, ...(push.history ? { $push: push } : {}) });
  const fresh = await Ticket.findById(ticket._id).populate('hotelBooking', 'hotelName checkin').lean();
  res.json(serializeTicket(fresh!));
});

ticketsRoutes.patch('/tickets/:id', async (req, res) => {
  const body = z.object({
    assignee: z.string().trim().max(60).nullable().optional(),
    priority: z.enum(PRIORITIES).optional(),
  }).parse(req.body);
  const set: Record<string, unknown> = {};
  if (body.priority) set.priority = body.priority;
  if (body.assignee !== undefined) set.assignee = body.assignee || '';
  const t = await Ticket.findByIdAndUpdate(toObjectId(String(req.params.id)), { $set: set }, { new: true, runValidators: false }).populate('hotelBooking', 'hotelName checkin').lean();
  if (!t) throw new HttpError(404, 'Request not found.');
  res.json(serializeTicket(t));
});
