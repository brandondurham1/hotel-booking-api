/**
 * Hotel AI assistant: answers a visitor's or guest's questions about ONE hotel —
 * availability ("is there a clean room?"), services, extras, getting there — from real data only.
 *
 * Claude gets the hotel's supplier content, the places and extras staff curated, the guest's stay (if any),
 * and a tool to check live availability for any dates. Without an API key a rule-based assistant answers
 * from the same data, so the feature always works.
 */
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../../config/index.js';
import { hotelDetails, hotelRates, type HotelDetails, type RoomOffer } from '../../integrations/liteapi.js';
import { Place, TravelOption } from '../../models/index.js';

const MODEL = 'claude-opus-5-5';
const MAX_TOOL_ROUNDS = 3;
const client = config.ai.enabled ? new Anthropic() : null;

export type AssistantAction = 'book_room' | 'message_reception' | 'transfers' | 'directions' | 'explore';
export interface AssistantTurn { role: 'user' | 'assistant'; text: string }
export interface AssistantContext {
  hotelId: string;
  /** The guest's confirmed stay at this hotel, if they have one. */
  stay?: { room?: string | null; checkin: string; checkout: string; adults: number; roomName?: string | null } | null;
  /** Dates the visitor is looking at in the app (pre-booking). */
  search?: { checkin: string; checkout: string; adults: number } | null;
  today: string; // guest's local date, YYYY-MM-DD
}
export interface AssistantReply {
  reply: string;
  source: 'ai' | 'basic';
  actions: AssistantAction[];
  availability?: AvailabilitySummary | null;
}
export interface AvailabilitySummary {
  checkin: string; checkout: string; adults: number; available: boolean; offers: number;
  from?: { price: number; currency: string }; refundableOptions: number; rooms: string[];
}

// ---------- Data ----------
async function loadHotelData(hotelId: string) {
  const [hotel, places, extras] = await Promise.all([
    hotelDetails(hotelId).catch(() => null),
    Place.find({ hotelId }).sort({ category: 1, name: 1 }).lean(),
    TravelOption.find({ hotelId, active: true }).sort({ kind: 1, price: 1 }).lean(),
  ]);
  return { hotel, places, extras };
}

const DAY = 86_400_000;
const validStay = (checkin: string, checkout: string) => {
  const n = (Date.parse(checkout) - Date.parse(checkin)) / DAY;
  return /^\d{4}-\d{2}-\d{2}$/.test(checkin) && /^\d{4}-\d{2}-\d{2}$/.test(checkout) && n >= 1 && n <= 30;
};

export async function checkAvailability(hotelId: string, checkin: string, checkout: string, adults: number): Promise<AvailabilitySummary> {
  if (!validStay(checkin, checkout)) throw new Error('Dates must be YYYY-MM-DD, check-out after check-in, at most 30 nights.');
  const offers: RoomOffer[] = await hotelRates(hotelId, {
    checkin, checkout, adults: Math.min(Math.max(adults, 1), 8), childrenAges: [], currency: config.hotels.currency, nationality: config.hotels.defaultNationality,
  });
  return {
    checkin, checkout, adults, available: offers.length > 0, offers: offers.length,
    from: offers[0] ? { price: offers[0].price, currency: offers[0].currency } : undefined,
    refundableOptions: offers.filter((o) => o.refundable).length,
    rooms: [...new Set(offers.map((o) => `${o.name} (${o.boardName})`))].slice(0, 5),
  };
}

function contextText(ctx: AssistantContext, d: Awaited<ReturnType<typeof loadHotelData>>) {
  const h = d.hotel;
  const hours = (x?: number[]) => (!x?.length ? 'by arrangement' : x[0] === 0 && x[1] === 24 ? 'open 24h' : `${x[0]}:00–${x[1]}:00`);
  return [
    `<hotel>${h ? `${h.name}${h.stars ? ` (${h.stars}-star)` : ''}, ${[h.address, h.city, h.country].filter(Boolean).join(', ')}. Guest rating ${h.rating || 'n/a'}/10 from ${h.reviewCount || 0} reviews.\n${h.description.slice(0, 3500)}` : 'Hotel details unavailable.'}</hotel>`,
    `<facilities>${h?.facilities.join('; ') || 'none listed'}</facilities>`,
    `<policies>Check-in ${h?.checkIn || 'not listed'}; check-out ${h?.checkOut || 'not listed'}. ${h?.importantInfo.slice(0, 1500) ?? ''}</policies>`,
    `<venues_and_services>${d.places.map((p) => `${p.name} [${p.category}] — ${p.blurb} (${p.location || 'on site'}, ${hours(p.hours ?? undefined)}${p.price ? '' : ', free'})`).join('\n') || 'none listed by the hotel team'}</venues_and_services>`,
    `<bookable_extras>${d.extras.map((o) => `${o.title} [${o.kind}] — ${o.detail} — ${o.price ? `${o.currency} ${o.price}${o.perPerson ? ' per person' : ''}` : 'free'}${o.minTier !== 'Silver' ? `, ${o.minTier} members and above` : ''}`).join('\n') || 'none listed'}</bookable_extras>`,
    ctx.stay
      ? `<guest_stay>The guest is booked here: ${ctx.stay.checkin} → ${ctx.stay.checkout}, ${ctx.stay.adults} adults, ${ctx.stay.roomName ?? 'room'}${ctx.stay.room ? `, room number ${ctx.stay.room}` : ', room number not assigned yet'}.</guest_stay>`
      : ctx.search ? `<visitor_search>The visitor is looking at ${ctx.search.checkin} → ${ctx.search.checkout} for ${ctx.search.adults} adults.</visitor_search>` : '<visitor_search>No dates chosen yet.</visitor_search>',
    `<today>${ctx.today}</today>`,
  ].join('\n');
}

const SYSTEM = `You are the AI front-desk assistant for one hotel inside a hotel-booking app. You help visitors before booking and guests during their stay.
Rules:
- Answer ONLY from the hotel data in the user turn and from check_room_availability results. Never invent services, prices, hours or policies; if something isn't in the data, say you don't have that information and suggest messaging the hotel team.
- "Is there a (clean/free) room?" means availability: call check_room_availability for the dates the person means (their stay or search dates, or dates they mention; resolve relative dates like "tonight" or "this weekend" from <today>). Every room sold is cleaned and prepared before arrival — you may say so — but only promise availability that the tool returned.
- Never claim to have booked, changed or cancelled anything. Booking happens when the person taps "Book a room"; requests go through reception.
- For directions, say the app's "Directions" button gives turn-by-turn routes from their current location; mention a transfer only if one is in <bookable_extras>.
- Be warm and brief: 2–5 short sentences or a few bullets. Reply in the language the person writes in.`;

const AVAILABILITY_TOOL: Anthropic.Beta.BetaTool = {
  name: 'check_room_availability',
  description: 'Live room availability and prices at this hotel for given dates. Use whenever the person asks whether a room is available/free, about prices, or about room types for specific dates.',
  strict: true,
  input_schema: {
    type: 'object',
    properties: {
      checkin: { type: 'string', description: 'Check-in date, YYYY-MM-DD' },
      checkout: { type: 'string', description: 'Check-out date, YYYY-MM-DD (after check-in)' },
      adults: { type: 'integer', description: 'Number of adults, 1–8' },
    },
    required: ['checkin', 'checkout', 'adults'],
    additionalProperties: false,
  },
};

// Shared intent patterns, so the suggested buttons and the fallback answers agree.
const WANTS_ROOM = /\b(rooms?|book(ing)?|available|availability|vacan\w*|free|clean|prices?|cost|nights?)\b/;
const WANTS_DIRECTIONS = /\b(way|directions?|get (to|there)|go to|route|reach|map|address|located|location|landed|arriv(e|ing|ed)|how far|from (the )?(airport|station|here))\b/;
const WANTS_EXTRAS = /\b(added|extras?|additional|add-?ons?|transfers?|taxi|shuttle|pick ?up|tours?|excursions?|airport|late check-?out|luggage)\b/;
const WANTS_SERVICES = /\b(services?|facilit\w*|amenit\w*|offer|eat|dinner|breakfast|bar|spa|gym|pool|restaurants?|wifi|parking)\b/;

/** Next steps the app should offer, derived from what was asked and found. */
function suggestActions(question: string, ctx: AssistantContext, availability?: AvailabilitySummary | null): AssistantAction[] {
  const q = question.toLowerCase();
  const out = new Set<AssistantAction>();
  if (!ctx.stay && (availability?.available || WANTS_ROOM.test(q))) out.add('book_room');
  if (WANTS_DIRECTIONS.test(q)) out.add('directions');
  if (WANTS_EXTRAS.test(q)) out.add('transfers');
  if (WANTS_SERVICES.test(q) && !/\badded\b/.test(q)) out.add('explore');
  if (ctx.stay) out.add('message_reception');
  return [...out].slice(0, 3);
}

// ---------- Claude ----------
export async function askHotelAssistant(ctx: AssistantContext, history: AssistantTurn[]): Promise<AssistantReply> {
  const data = await loadHotelData(ctx.hotelId);
  const question = history[history.length - 1]?.text ?? '';
  if (!client) return basicAssistant(ctx, data, question);

  // Hotel data goes with the first user turn so the conversation reads naturally afterwards.
  const messages: Anthropic.Beta.BetaMessageParam[] = history.map((t, i) => ({
    role: t.role,
    content: i === 0 ? `${contextText(ctx, data)}\n\n${t.text}` : t.text,
  }));
  let availability: AvailabilitySummary | null = null;

  try {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const res = await client.beta.messages.create({
        model: MODEL,
        max_tokens: 4000,
        output_config: { effort: 'low' },
        // If the model declines (rare), the API re-runs the request on a fallback model.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        system: SYSTEM,
        tools: [AVAILABILITY_TOOL],
        messages,
      });
      if (res.stop_reason === 'refusal') return basicAssistant(ctx, data, question);

      if (res.stop_reason === 'tool_use' && round < MAX_TOOL_ROUNDS) {
        messages.push({ role: 'assistant', content: res.content });
        const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
        for (const block of res.content) {
          if (block.type !== 'tool_use') continue;
          const input = block.input as { checkin?: string; checkout?: string; adults?: number };
          try {
            availability = await checkAvailability(ctx.hotelId, String(input.checkin), String(input.checkout), Number(input.adults) || 2);
            results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(availability) });
          } catch (err) {
            results.push({ type: 'tool_result', tool_use_id: block.id, content: (err as Error).message, is_error: true });
          }
        }
        messages.push({ role: 'user', content: results });
        continue;
      }

      const reply = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n').trim();
      if (!reply) return basicAssistant(ctx, data, question);
      return { reply, source: 'ai', actions: suggestActions(question, ctx, availability), availability };
    }
  } catch (err) {
    if (err instanceof Anthropic.APIError) console.warn(`[assistant] API error ${err.status}, answering without AI:`, err.message);
    else console.warn('[assistant] failed, answering without AI:', err);
  }
  return basicAssistant(ctx, data, question);
}

// ---------- Rule-based fallback (no API key) ----------
async function basicAssistant(ctx: AssistantContext, d: Awaited<ReturnType<typeof loadHotelData>>, question: string): Promise<AssistantReply> {
  const q = question.toLowerCase();
  const h: HotelDetails | null = d.hotel;
  const name = h?.name ?? 'the hotel';
  const parts: string[] = [];
  let availability: AvailabilitySummary | null = null;

  if (WANTS_ROOM.test(q)) {
    const dates = ctx.stay ?? ctx.search;
    if (dates && !ctx.stay) {
      availability = await checkAvailability(ctx.hotelId, dates.checkin, dates.checkout, dates.adults).catch(() => null);
      parts.push(availability?.available
        ? `Yes — ${availability.offers} room option${availability.offers > 1 ? 's are' : ' is'} available for ${dates.checkin} → ${dates.checkout}, from ${availability.from!.currency} ${availability.from!.price} in total. Rooms are cleaned and prepared before you arrive.`
        : `Sorry, there are no rooms left for ${dates.checkin} → ${dates.checkout}. Try other dates.`);
    } else if (ctx.stay) {
      parts.push(ctx.stay.room ? `Your room is ${ctx.stay.room}. For a room change or extra cleaning, message reception.` : 'Your room will be ready at check-in; reception will send you the number.');
    } else parts.push('Pick your dates on the hotel page and I can check live availability.');
  }
  // "Added service" means extras, not the facility list.
  if (WANTS_SERVICES.test(q) && !/\badded\b/.test(q) && h?.facilities.length) {
    parts.push(`${name} offers: ${h.facilities.slice(0, 12).join(', ')}${h.facilities.length > 12 ? '…' : ''}.`);
    if (d.places.length) parts.push(`On site: ${d.places.map((p) => p.name).join(', ')}.`);
  }
  const price = (o: (typeof d.extras)[number]) => (o.price ? `${o.currency} ${o.price}${o.perPerson ? ' pp' : ''}` : 'free');
  const wantsDirections = WANTS_DIRECTIONS.test(q);
  // "How do I get here from the airport?" → the route first, then only the rides, not every extra.
  if (wantsDirections) {
    parts.push(`${name} is at ${[h?.address, h?.city].filter(Boolean).join(', ') || 'the address on the hotel page'}. Tap “Directions” for a turn-by-turn route from where you are now — by car, public transport or on foot.`);
    const rides = d.extras.filter((o) => o.kind === 'Transfer');
    if (rides.length) parts.push(`Prefer a ride? ${rides.map((o) => `${o.title} (${price(o)})`).join(', ')} — request it under “Directions & transfers”.`);
  } else if (WANTS_EXTRAS.test(q)) {
    parts.push(d.extras.length
      ? `Extras you can add: ${d.extras.map((o) => `${o.title} (${price(o)})`).join(', ')}.`
      : 'The hotel hasn’t listed extras yet — ask reception and they can arrange it.');
  }
  if (!parts.length) parts.push(`I can help with rooms and availability, services and facilities, extras like transfers, and directions to ${name}. For anything else, message the hotel team.`);
  return { reply: parts.join('\n\n'), source: 'basic', actions: suggestActions(question, ctx, availability), availability };
}
