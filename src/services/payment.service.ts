/**
 * Room bill payments through Stripe Checkout.
 * The app opens Stripe's hosted page in an in-app browser, so card data never touches this server.
 * A payment is settled from the return page, from the app re-checking, or from the webhook — whichever
 * comes first; settling is idempotent.
 */
import { randomBytes } from 'node:crypto';
import type { Types } from 'mongoose';
import Stripe from 'stripe';
import { HttpError } from '../utils/httpError.js';
import { config } from '../config/index.js';
import { Charge, Payment } from '../models/index.js';
import { adjustPoints } from './hotelBooking.service.js';

export const stripe = config.stripe.secretKey ? new Stripe(config.stripe.secretKey) : null;

// Stripe amounts are in the currency's smallest unit; these currencies have none.
const ZERO_DECIMAL = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);
const minor = (amount: number, currency: string) => Math.round(amount * (ZERO_DECIMAL.has(currency.toUpperCase()) ? 1 : 100));

export async function startCheckout(args: {
  guestId: Types.ObjectId; guestEmail: string; bookingId: Types.ObjectId; hotelName: string;
  charges: { _id: Types.ObjectId; label: string; amount: number; currency?: string | null }[];
  origin: string; appReturnUrl?: string;
}) {
  if (!stripe) throw new HttpError(503, 'Card payments are not set up yet. Please pay at the front desk.');
  const currency = (args.charges[0].currency ?? 'USD').toUpperCase();
  if (args.charges.some((c) => (c.currency ?? 'USD').toUpperCase() !== currency)) throw new HttpError(400, 'Pay charges in one currency at a time.');
  const amount = Math.round(args.charges.reduce((n, c) => n + c.amount, 0) * 100) / 100;
  if (amount <= 0) throw new HttpError(400, 'Nothing to pay.');

  const token = randomBytes(24).toString('base64url');
  const payment = await Payment.create({
    guest: args.guestId, hotelBooking: args.bookingId, charges: args.charges.map((c) => c._id), amount, currency,
    status: 'Pending', returnToken: token, appReturnUrl: args.appReturnUrl, reference: `PAY-${Date.now().toString(36).toUpperCase()}`,
  });
  const back = `${args.origin}/pay/charges/${payment._id}/return?t=${token}`;
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    customer_email: args.guestEmail,
    client_reference_id: String(payment._id),
    metadata: { paymentId: String(payment._id), bookingId: String(args.bookingId) },
    payment_intent_data: { description: `${args.hotelName} · room bill ${payment.reference}`, metadata: { paymentId: String(payment._id) } },
    line_items: args.charges.map((c) => ({
      quantity: 1,
      price_data: { currency: currency.toLowerCase(), unit_amount: minor(c.amount, currency), product_data: { name: c.label } },
    })),
    success_url: `${back}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${back}&cancelled=1`,
  });
  payment.stripeSessionId = session.id;
  await payment.save();
  return { payment, url: session.url! };
}

/** Reads the Checkout session from Stripe and records the outcome. Safe to call any number of times. */
export async function settlePayment(paymentId: unknown) {
  const payment = await Payment.findById(paymentId);
  if (!payment || payment.status !== 'Pending' || !payment.stripeSessionId || !stripe) return payment;
  const session = await stripe.checkout.sessions.retrieve(payment.stripeSessionId);
  if (session.payment_status === 'paid' || session.payment_status === 'no_payment_required') {
    // Claim the transition so concurrent settles (webhook + return page) award points only once.
    const claimed = await Payment.findOneAndUpdate(
      { _id: payment._id, status: 'Pending' },
      { status: 'Paid', paidAt: new Date(), stripePaymentIntent: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id },
      { new: true },
    );
    if (claimed) {
      await Charge.updateMany({ _id: { $in: claimed.charges }, status: 'Pending' }, { status: 'Paid', payment: claimed._id });
      await adjustPoints(claimed.guest, Math.round(claimed.amount ?? 0));
    }
    return claimed ?? (await Payment.findById(payment._id));
  }
  if (session.status === 'expired') {
    payment.status = 'Expired';
    await payment.save();
  }
  return payment;
}

/** Stripe webhook (raw body). Configure STRIPE_WEBHOOK_SECRET to enable signature checks. */
export async function handleStripeWebhook(rawBody: Buffer, signature: string | undefined) {
  if (!stripe || !config.stripe.webhookSecret) throw new HttpError(503, 'Webhook not configured.');
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature ?? '', config.stripe.webhookSecret);
  } catch {
    throw new HttpError(400, 'Invalid Stripe signature.');
  }
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded' || event.type === 'checkout.session.expired') {
    const paymentId = (event.data.object as Stripe.Checkout.Session).metadata?.paymentId;
    if (paymentId) await settlePayment(paymentId);
  }
}
