import { Router } from 'express';
import mongoose from 'mongoose';
import { notFound } from '../middleware/errorHandler.js';
import { adminRoutes } from './admin/index.js';
import { customerRoutes } from './customer/index.js';

/** Everything under /api. */
export const apiRoutes = Router();

apiRoutes.get('/health', (_req, res) => {
  res.json({ ok: true, db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected', time: new Date() });
});
apiRoutes.use('/admin', adminRoutes);
apiRoutes.use(customerRoutes);
apiRoutes.use(notFound('Endpoint not found.'));
