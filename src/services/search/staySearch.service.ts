/**
 * In-stay smart search ("Where can I get a late dinner?", "Is there a gym?").
 *
 * Claude answers from the booked hotel's REAL data only — the supplier's description, facilities and
 * house rules, plus the places and services staff curate in the admin panel. Without an API key, or if
 * the call fails, the keyword engine in ./aiSearch.ts answers instead, so search always works.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import { config } from '../../config/index.js';
import { PLACE_CATEGORIES } from '../../models/index.js';
import { aiSearch, isOpen, type CatalogItem } from './keywordSearch.js';
import type { HotelDetails } from '../../integrations/liteapi.js';

export interface StayPlace extends CatalogItem {
  id: string;
  image?: string;
}

export const ACTIONS = ['none', 'reception', 'concierge', 'housekeeping', 'travel', 'bill', 'community'] as const;
export type StayAction = (typeof ACTIONS)[number];

export interface StaySearchResult {
  query: string;
  source: 'ai' | 'keyword';
  answer: string;
  results: { place: StayPlace; openNow: boolean | null; why: string[] }[];
  facilities: string[];
  action: StayAction;
}

const MODEL = 'claude-opus-5-5';
const client = config.ai.enabled ? new Anthropic() : null;

const AnswerSchema = z.object({
  answer: z.string().describe('2–4 friendly sentences answering the guest, using only the hotel data provided.'),
  placeIds: z.array(z.string()).describe('IDs of matching places from <places>, best first. Empty if none match.'),
  why: z.array(z.object({ placeId: z.string(), reason: z.string().describe('Under 6 words, e.g. "Open until 11pm"') })),
  facilities: z.array(z.string()).describe('Facilities copied verbatim from <facilities> that answer the question.'),
  action: z.enum(ACTIONS).describe('Which in-app team or screen can help next: reception, concierge, housekeeping, travel (transfers/tours), bill, community, or none.'),
});

const SYSTEM = `You are the in-app concierge search for a hotel guest during their stay.
Answer ONLY from the hotel data given in the user message (<hotel>, <facilities>, <rules>, <places>). Never invent venues, prices, opening hours or services.
If the data doesn't contain the answer, say so briefly and set "action" to the team best placed to help (usually "concierge" for local recommendations and bookings, "reception" for room or check-in questions, "housekeeping" for towels, cleaning and amenities, "travel" for airport transfers and tours).
Use the guest's local time to judge whether a place with opening hours is open now. Hours are [open, close] in 24h local time; [0,24] means always open.
Keep the answer short and practical, in the language the guest wrote in.`;

function hotelContext(hotel: HotelDetails | null, places: StayPlace[], localTime: string) {
  const placesJson = places.map((p) => ({
    id: p.id, name: p.name, category: p.category, description: p.blurb, location: p.location,
    hours: p.hours ?? null, priceLevel: ['free', '$', '$$', '$$$'][p.price] ?? null, tags: p.tags, familyFriendly: !!p.family,
  }));
  return [
    `<hotel>${hotel ? `${hotel.name}, ${[hotel.address, hotel.city, hotel.country].filter(Boolean).join(', ')}. ${hotel.stars ? `${hotel.stars}-star. ` : ''}${hotel.description.slice(0, 4000)}` : 'Unknown hotel'}</hotel>`,
    `<facilities>${(hotel?.facilities ?? []).join('; ') || 'none listed'}</facilities>`,
    `<rules>Check-in: ${hotel?.checkIn || 'not listed'}. Check-out: ${hotel?.checkOut || 'not listed'}. ${hotel?.importantInfo.slice(0, 2000) ?? ''}</rules>`,
    `<places>${JSON.stringify(placesJson)}</places>`,
    `<guest_local_time>${localTime}</guest_local_time>`,
  ].join('\n');
}

function facilityMatches(hotel: HotelDetails | null, query: string) {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  return (hotel?.facilities ?? []).filter((f) => words.some((w) => f.toLowerCase().includes(w))).slice(0, 8);
}

function keywordSearch(hotel: HotelDetails | null, places: StayPlace[], query: string, hour: number): StaySearchResult {
  const now = new Date();
  now.setHours(hour);
  const out = aiSearch(places, query, now);
  const facilities = facilityMatches(hotel, query);
  const answer = out.results.length
    ? out.answer
    : facilities.length
      ? `${hotel?.name ?? 'The hotel'} lists: ${facilities.join(', ')}. Ask reception for times and details.`
      : out.answer;
  return {
    query, source: 'keyword', answer, facilities,
    results: out.results.map((r) => ({ place: r.item, openNow: r.openNow, why: r.why })),
    action: out.results[0]?.item.route ? (out.results[0].item.route as StayAction) : out.results.length || facilities.length ? 'none' : 'concierge',
  };
}

/**
 * @param hour  guest's local hour (0–23), used for "open now"
 * @param localTime human-readable local time from the device, passed to the model
 */
export async function staySearch(args: { query: string; hotel: HotelDetails | null; places: StayPlace[]; hour: number; localTime: string }): Promise<StaySearchResult> {
  const { query, hotel, places, hour, localTime } = args;
  if (!client) return keywordSearch(hotel, places, query, hour);

  try {
    const response = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 4000,
      // Snappy answers: this is a lookup over a small, provided dataset.
      output_config: { effort: 'low', format: betaZodOutputFormat(AnswerSchema) },
      // If the model declines (rare), the API re-runs the request on a fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: SYSTEM,
      messages: [{ role: 'user', content: `${hotelContext(hotel, places, localTime)}\n\n<question>${query}</question>` }],
    });
    const parsed = response.parsed_output;
    if (response.stop_reason === 'refusal' || !parsed) return keywordSearch(hotel, places, query, hour);

    const byId = new Map(places.map((p) => [p.id, p]));
    const reasons = new Map(parsed.why.map((w) => [w.placeId, w.reason]));
    const allowedFacilities = new Set(hotel?.facilities ?? []);
    return {
      query,
      source: 'ai',
      answer: parsed.answer,
      // Trust nothing the model returns that isn't in our data.
      results: parsed.placeIds.filter((id) => byId.has(id)).slice(0, 6).map((id) => {
        const place = byId.get(id)!;
        return { place, openNow: isOpen(place, hour), why: [reasons.get(id), place.category].filter((x): x is string => !!x) };
      }),
      facilities: parsed.facilities.filter((f) => allowedFacilities.has(f)).slice(0, 8),
      action: parsed.action,
    };
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) console.warn('[ai-search] rate limited, using keyword search');
    else if (err instanceof Anthropic.AuthenticationError) console.warn('[ai-search] ANTHROPIC_API_KEY rejected, using keyword search');
    else if (err instanceof Anthropic.APIError) console.warn(`[ai-search] API error ${err.status}, using keyword search:`, err.message);
    else console.warn('[ai-search] failed, using keyword search:', err);
    return keywordSearch(hotel, places, query, hour);
  }
}

export const PLACE_CATEGORY_LIST = PLACE_CATEGORIES;
