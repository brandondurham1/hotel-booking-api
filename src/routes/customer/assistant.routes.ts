import { Router } from 'express';
import { z } from 'zod';
import { currentUser } from '../../middleware/auth.js';
import { track } from '../../services/activity.service.js';
import { askHotelAssistant } from '../../services/assistant/hotelAssistant.service.js';
import { myStay } from '../../services/stay.service.js';
import { HttpError } from '../../utils/httpError.js';

/** AI front-desk assistant for one hotel (before booking or during a stay). */
export const assistantRoutes = Router();

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

assistantRoutes.post('/assistant/chat', async (req, res) => {
  const body = z.object({
    hotelId: z.string().trim().min(1).max(40),
    stayId: z.string().optional(),
    search: z.object({ checkin: ymd, checkout: ymd, adults: z.number().int().min(1).max(8) }).optional(),
    today: ymd,
    messages: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().trim().min(1).max(1500) })).min(1).max(30),
  }).parse(req.body);
  if (body.messages[body.messages.length - 1].role !== 'user') throw new HttpError(400, 'The last message must be from the user.');

  // A stay only counts if it is the signed-in guest's open stay at this hotel.
  const stay = body.stayId ? await myStay(req, body.stayId) : null;
  const history = body.messages.slice(-12);
  if (history[0].role !== 'user') history.shift();

  const out = await askHotelAssistant({
    hotelId: stay?.hotelId ?? body.hotelId,
    stay: stay ? { room: stay.stay?.room, checkin: stay.checkin, checkout: stay.checkout, adults: stay.adults ?? 2, roomName: stay.roomName } : null,
    search: body.search ?? null,
    today: body.today,
  }, history);

  const q = history[history.length - 1].text;
  track(req, currentUser(req), 'assistant_chat', `Asked the AI assistant${stay ? ` during stay at ${stay.hotelName}` : ` about ${body.hotelId}`}: “${q.slice(0, 120)}”${out.availability ? ` → ${out.availability.available ? `${out.availability.offers} rooms` : 'sold out'}` : ''} (${out.source})`,
    { hotelId: body.hotelId, stayId: body.stayId, source: out.source });
  res.json(out);
});
