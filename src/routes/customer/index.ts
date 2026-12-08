import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { accountRoutes } from './account.routes.js';
import { authRoutes } from './auth.routes.js';
import { chatRoutes } from './chat.routes.js';
import { hotelsRoutes } from './hotels.routes.js';
import { staysRoutes } from './stays.routes.js';
import { supportRoutes } from './support.routes.js';
import { assistantRoutes } from './assistant.routes.js';

/** Customer API used by the Expo app. */
export const customerRoutes = Router();
customerRoutes.use(authRoutes); // public: /auth/register, /auth/login
customerRoutes.use('/hotels', hotelsRoutes); // search & booking (signed in)
customerRoutes.use('/stays', staysRoutes); // in-stay services (signed in)
customerRoutes.use(requireAuth('guest'), accountRoutes, chatRoutes, supportRoutes, assistantRoutes);
