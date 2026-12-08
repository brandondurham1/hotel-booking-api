/** Environment configuration. Loaded once at startup from .env (see .env.example). */
import 'dotenv/config';

export const config = {
  mongoUri: process.env.MONGODB_URI ?? 'mongodb://127.0.0.1:27017/hotel',
  port: Number(process.env.PORT ?? 4000),
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-secret-change-me',
  /** Public https origin of this server (used for payment return links). Falls back to the request's host. */
  publicUrl: (process.env.PUBLIC_URL ?? '').replace(/\/+$/, ''),
  hotels: {
    /** LiteAPI (Nuitee) key. `sand_…` keys are free sandbox keys; production keys make real reservations. */
    apiKey: process.env.LITEAPI_KEY ?? '',
    /**
     * How a reservation is paid for:
     *  - "sdk": the customer pays by card on LiteAPI's hosted payment form (LiteAPI is merchant of record). Recommended.
     *  - "account": the reservation is charged to the card on YOUR LiteAPI account; collect from the customer yourself.
     */
    paymentMode: (process.env.HOTEL_PAYMENT_MODE === 'account' ? 'account' : 'sdk') as 'sdk' | 'account',
    currency: (process.env.HOTEL_CURRENCY ?? 'USD').toUpperCase(),
    defaultNationality: (process.env.HOTEL_DEFAULT_NATIONALITY ?? 'US').toUpperCase(),
  },
  /** In-stay AI search. Without a key the app falls back to keyword search. */
  ai: { enabled: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) },
  /** Card payments for room charges, transfers and tours (Stripe Checkout). */
  stripe: {
    secretKey: process.env.STRIPE_SECRET_KEY ?? '',
    webhookSecret: process.env.STRIPE_WEBHOOK_SECRET ?? '',
  },
};

if (!config.ai.enabled) console.warn('[config] ANTHROPIC_API_KEY not set — in-stay search uses keyword matching instead of Claude.');
if (!config.stripe.secretKey) console.warn('[config] STRIPE_SECRET_KEY not set — guests cannot pay room charges by card yet.');

if (!config.hotels.apiKey) console.warn('[config] LITEAPI_KEY not set — hotel search and booking are disabled. Get a free sandbox key at https://dashboard.liteapi.travel');
else if (!config.hotels.apiKey.startsWith('sand_')) console.warn('[config] LITEAPI_KEY is a PRODUCTION key — bookings are real reservations and real charges.');

if (!process.env.JWT_SECRET) console.warn('[config] JWT_SECRET not set — using an insecure development secret.');
