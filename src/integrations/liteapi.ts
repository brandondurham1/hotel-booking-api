/**
 * Thin client for the LiteAPI (Nuitee) hotel supplier — real hotel content, live rates and reservations.
 * Docs: https://docs.liteapi.travel  (data/search host and booking host are different).
 * Everything the rest of the app needs goes through the normalized functions at the bottom of this file,
 * so another supplier can be swapped in by reimplementing them.
 */
import { HttpError } from '../utils/httpError.js';
import { config } from '../config/index.js';

const DATA_HOST = 'https://api.liteapi.travel/v3.0';
const BOOK_HOST = 'https://book.liteapi.travel/v3.0';

export const isSandbox = () => config.hotels.apiKey.startsWith('sand_');

export class SupplierError extends HttpError {
  constructor(status: number, message: string, public code?: number | string) {
    super(status, message);
  }
}

async function call<T>(host: string, path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  if (!config.hotels.apiKey) throw new HttpError(503, 'Hotel booking is not configured yet. Ask the administrator to set LITEAPI_KEY.');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), init.timeoutMs ?? 30_000);
  let res: Response;
  try {
    res = await fetch(`${host}${path}`, {
      method: init.method ?? 'GET',
      headers: { 'X-API-Key': config.hotels.apiKey, accept: 'application/json', ...(init.body ? { 'content-type': 'application/json' } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: ctrl.signal,
    });
  } catch (err) {
    throw new SupplierError(504, (err as Error).name === 'AbortError' ? 'The hotel supplier took too long to answer. Please try again.' : 'Could not reach the hotel supplier. Please try again.');
  } finally {
    clearTimeout(timer);
  }
  const json = (await res.json().catch(() => ({}))) as { error?: { code?: number; message?: string; description?: string } | string };
  if (!res.ok) {
    const e = typeof json.error === 'object' ? json.error : { message: json.error };
    const msg = e?.message || e?.description || `Hotel supplier error (${res.status}).`;
    console.warn(`[liteapi] ${init.method ?? 'GET'} ${path} → ${res.status}`, e);
    throw new SupplierError(res.status >= 500 ? 502 : res.status === 404 ? 404 : 400, msg, e?.code);
  }
  return json as T;
}

// ---------------- Small TTL cache for static content ----------------
const cache = new Map<string, { at: number; value: unknown }>();
async function cached<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  const value = await fn();
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 2000) cache.delete(cache.keys().next().value!);
  return value;
}
const HOUR = 3_600_000;

// ---------------- Normalized shapes ----------------
export interface HotelSummary {
  id: string;
  name: string;
  address: string;
  city: string;
  country: string;
  stars: number;
  rating: number; // 0–10
  reviewCount: number;
  photo: string;
  latitude: number;
  longitude: number;
  distanceKm?: number;
  /** Cheapest total for the requested stay, when available. */
  price?: number;
  currency?: string;
  refundable?: boolean;
}

export interface HotelDetails extends HotelSummary {
  description: string;
  importantInfo: string;
  images: string[];
  facilities: string[];
  checkIn: string;
  checkOut: string;
}

export interface RoomOffer {
  offerId: string;
  name: string;
  boardName: string;
  maxOccupancy: number;
  price: number;
  currency: string;
  refundable: boolean;
  /** ISO time until which cancellation is free (refundable offers). */
  freeCancelUntil?: string;
  taxesIncluded: boolean;
}

export interface StayQuery {
  checkin: string; // YYYY-MM-DD
  checkout: string;
  adults: number;
  childrenAges: number[];
  currency: string;
  nationality: string;
}

// ---------------- Raw supplier shapes (only fields we read) ----------------
interface RawHotel {
  id: string; name: string; address?: string; city?: string; country?: string; stars?: number; starRating?: number;
  rating?: number; reviewCount?: number; main_photo?: string; thumbnail?: string; latitude?: number; longitude?: number;
  location?: { latitude?: number; longitude?: number };
  hotelDescription?: string; hotelImportantInformation?: string;
  hotelImages?: { url?: string; urlHd?: string; defaultImage?: boolean }[];
  hotelFacilities?: string[]; facilities?: { name?: string }[];
  checkinCheckoutTimes?: { checkin_start?: string; checkin_end?: string; checkout?: string };
}
interface RawRate {
  name?: string; boardName?: string; maxOccupancy?: number;
  retailRate?: { total?: { amount: number; currency: string }[]; taxesAndFees?: { included?: boolean }[] | null };
  cancellationPolicies?: { refundableTag?: string; cancelPolicyInfos?: { cancelTime?: string }[] };
}
interface RawRoomType { offerId: string; name?: string; rates?: RawRate[]; offerRetailRate?: { amount: number; currency: string } }
interface RawRates { data?: { hotelId: string; roomTypes?: RawRoomType[] }[] }

const stripHtml = (s = '') => s.replace(/<\s*(br|\/p|\/li)\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\n{3,}/g, '\n\n').trim();

function toSummary(h: RawHotel): HotelSummary {
  return {
    id: h.id,
    name: h.name,
    address: h.address ?? '',
    city: h.city ?? '',
    country: (h.country ?? '').toUpperCase(),
    stars: Number(h.stars ?? h.starRating ?? 0),
    rating: Number(h.rating ?? 0),
    reviewCount: Number(h.reviewCount ?? 0),
    photo: h.main_photo || h.thumbnail || h.hotelImages?.[0]?.url || '',
    latitude: Number(h.latitude ?? h.location?.latitude ?? 0),
    longitude: Number(h.longitude ?? h.location?.longitude ?? 0),
  };
}

function toOffer(rt: RawRoomType): RoomOffer | null {
  const rate = rt.rates?.[0];
  const total = rt.offerRetailRate ?? rate?.retailRate?.total?.[0];
  if (!rt.offerId || !total) return null;
  const refundable = rate?.cancellationPolicies?.refundableTag === 'RFN';
  return {
    offerId: rt.offerId,
    name: rate?.name || rt.name || 'Room',
    boardName: rate?.boardName || 'Room only',
    maxOccupancy: Number(rate?.maxOccupancy ?? 0),
    price: Math.round(total.amount * 100) / 100,
    currency: total.currency,
    refundable,
    freeCancelUntil: refundable ? rate?.cancellationPolicies?.cancelPolicyInfos?.[0]?.cancelTime : undefined,
    taxesIncluded: !(rate?.retailRate?.taxesAndFees ?? []).some((t) => t.included === false),
  };
}

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(R * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x)) * 10) / 10;
}

const occupancies = (q: StayQuery) => [{ adults: q.adults, children: q.childrenAges }];

// ---------------- Public API ----------------
export const listCountries = () =>
  cached('countries', 24 * HOUR, async () => {
    const r = await call<{ data: { code: string; name: string }[] }>(DATA_HOST, '/data/countries');
    return r.data.map((c) => ({ code: c.code.toUpperCase(), name: c.name })).sort((a, b) => a.name.localeCompare(b.name));
  });

export const listCities = (countryCode: string) =>
  cached(`cities:${countryCode}`, 24 * HOUR, async () => {
    const r = await call<{ data: { city: string }[] }>(DATA_HOST, `/data/cities?countryCode=${encodeURIComponent(countryCode)}`);
    return [...new Set(r.data.map((c) => c.city).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  });

export type Where =
  | { kind: 'near'; lat: number; lng: number; radiusKm: number }
  | { kind: 'city'; countryCode: string; cityName: string }
  | { kind: 'country'; countryCode: string };

/** Hotels in an area with the cheapest live price for the stay. Available hotels come first. */
export async function searchHotels(where: Where, stay: StayQuery, opts: { limit?: number; minStars?: number } = {}) {
  const p = new URLSearchParams({ limit: String(opts.limit ?? 40) });
  if (where.kind === 'near') {
    p.set('latitude', String(where.lat));
    p.set('longitude', String(where.lng));
    p.set('radius', String(Math.max(1000, Math.round(where.radiusKm * 1000))));
  } else {
    p.set('countryCode', where.countryCode);
    if (where.kind === 'city') p.set('cityName', where.cityName);
  }
  if (opts.minStars) p.set('starRating', Array.from({ length: 6 - opts.minStars }, (_, i) => (opts.minStars! + i).toFixed(1)).join(','));

  const list = await cached(`hotels:${p}`, 6 * HOUR, () => call<{ data: RawHotel[] }>(DATA_HOST, `/data/hotels?${p}`));
  const hotels = (list.data ?? []).map(toSummary);
  if (!hotels.length) return [];

  const rates = await call<RawRates>(DATA_HOST, '/hotels/rates', {
    method: 'POST',
    timeoutMs: 25_000,
    body: {
      hotelIds: hotels.map((h) => h.id),
      checkin: stay.checkin, checkout: stay.checkout, currency: stay.currency, guestNationality: stay.nationality,
      occupancies: occupancies(stay), maxRatesPerHotel: 1, timeout: 12,
    },
  });
  const best = new Map<string, RoomOffer>();
  for (const h of rates.data ?? []) {
    for (const rt of h.roomTypes ?? []) {
      const o = toOffer(rt);
      if (o && (!best.has(h.hotelId) || o.price < best.get(h.hotelId)!.price)) best.set(h.hotelId, o);
    }
  }
  const origin = where.kind === 'near' ? { lat: where.lat, lng: where.lng } : null;
  return hotels
    .map((h) => {
      const o = best.get(h.id);
      return { ...h, price: o?.price, currency: o?.currency, refundable: o?.refundable, distanceKm: origin && h.latitude ? distanceKm(origin, { lat: h.latitude, lng: h.longitude }) : undefined };
    })
    .sort((a, b) => Number(b.price != null) - Number(a.price != null) || (a.distanceKm ?? 0) - (b.distanceKm ?? 0) || b.rating - a.rating);
}

export const hotelDetails = (hotelId: string) =>
  cached(`hotel:${hotelId}`, 12 * HOUR, async (): Promise<HotelDetails> => {
    const r = await call<{ data: RawHotel }>(DATA_HOST, `/data/hotel?hotelId=${encodeURIComponent(hotelId)}`);
    const h = r.data;
    const images = (h.hotelImages ?? []).sort((a, b) => Number(!!b.defaultImage) - Number(!!a.defaultImage)).map((i) => i.urlHd || i.url || '').filter(Boolean);
    const t = h.checkinCheckoutTimes ?? {};
    return {
      ...toSummary(h),
      description: stripHtml(h.hotelDescription),
      importantInfo: stripHtml(h.hotelImportantInformation),
      images: images.length ? images.slice(0, 20) : [h.main_photo ?? ''].filter(Boolean),
      facilities: (h.hotelFacilities?.length ? h.hotelFacilities : (h.facilities ?? []).map((f) => f.name ?? '')).filter(Boolean).slice(0, 40),
      checkIn: [t.checkin_start, t.checkin_end].filter(Boolean).join(' – '),
      checkOut: t.checkout ?? '',
    };
  });

/** All bookable room offers for one hotel, cheapest first. */
export async function hotelRates(hotelId: string, stay: StayQuery): Promise<RoomOffer[]> {
  const r = await call<RawRates>(DATA_HOST, '/hotels/rates', {
    method: 'POST',
    timeoutMs: 25_000,
    body: { hotelIds: [hotelId], checkin: stay.checkin, checkout: stay.checkout, currency: stay.currency, guestNationality: stay.nationality, occupancies: occupancies(stay), timeout: 12 },
  });
  const offers = (r.data ?? []).flatMap((h) => (h.roomTypes ?? []).map(toOffer)).filter((o): o is RoomOffer => !!o);
  return offers.sort((a, b) => a.price - b.price).slice(0, 30);
}

export interface Prebook {
  prebookId: string; price: number; currency: string; priceDifferencePercent: number;
  cancellationChanged: boolean; boardChanged: boolean; transactionId?: string; secretKey?: string;
  refundable: boolean; freeCancelUntil?: string; roomName?: string; boardName?: string;
}

/** Locks the offer and returns the final price (and payment credentials when the customer pays by card). */
export async function prebook(offerId: string, usePaymentSdk: boolean): Promise<Prebook> {
  const r = await call<{ data: Prebook & { roomTypes?: RawRoomType[] } }>(BOOK_HOST, '/rates/prebook', { method: 'POST', body: { offerId, usePaymentSdk }, timeoutMs: 45_000 });
  const d = r.data;
  const rate = d.roomTypes?.[0]?.rates?.[0];
  return {
    prebookId: d.prebookId, price: Number(d.price), currency: d.currency,
    priceDifferencePercent: Number(d.priceDifferencePercent ?? 0), cancellationChanged: !!d.cancellationChanged, boardChanged: !!d.boardChanged,
    transactionId: d.transactionId, secretKey: d.secretKey,
    refundable: rate?.cancellationPolicies?.refundableTag === 'RFN',
    freeCancelUntil: rate?.cancellationPolicies?.cancelPolicyInfos?.[0]?.cancelTime,
    roomName: rate?.name, boardName: rate?.boardName,
  };
}

export interface Person { firstName: string; lastName: string; email: string; phone: string }
export interface SupplierBooking {
  bookingId: string; status: string; hotelConfirmationCode?: string; price?: number; currency?: string;
  cancellationPolicies?: { refundableTag?: string; cancelPolicyInfos?: { cancelTime?: string }[] };
}

export async function book(args: { prebookId: string; holder: Person; clientReference: string; payment: { method: 'ACC_CREDIT_CARD' } | { method: 'TRANSACTION_ID'; transactionId: string } }) {
  const r = await call<{ data: SupplierBooking }>(BOOK_HOST, '/rates/book', {
    method: 'POST',
    timeoutMs: 90_000,
    body: {
      prebookId: args.prebookId,
      clientReference: args.clientReference,
      holder: args.holder,
      guests: [{ occupancyNumber: 1, firstName: args.holder.firstName, lastName: args.holder.lastName, email: args.holder.email, phone: args.holder.phone }],
      payment: args.payment,
    },
  });
  return r.data;
}

export const getBooking = async (bookingId: string) =>
  (await call<{ data: SupplierBooking }>(BOOK_HOST, `/bookings/${encodeURIComponent(bookingId)}`)).data;

export const cancelBooking = async (bookingId: string) =>
  (await call<{ data: { bookingId: string; status: string; cancellation_fee?: number; refund_amount?: number; currency?: string } }>(BOOK_HOST, `/bookings/${encodeURIComponent(bookingId)}`, { method: 'PUT', timeoutMs: 60_000 })).data;
