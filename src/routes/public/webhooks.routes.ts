import express, { Router } from 'express';
import { handleStripeWebhook } from '../../services/payment.service.js';

/** Third-party callbacks. Mounted before the JSON parser: Stripe signs the raw body. */
export const webhookRoutes = Router();

webhookRoutes.post('/stripe/webhook', express.raw({ type: 'application/json', limit: '1mb' }), async (req, res) => {
  await handleStripeWebhook(req.body as Buffer, req.headers['stripe-signature'] as string | undefined);
  res.json({ received: true });
});
