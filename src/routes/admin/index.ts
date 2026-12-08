import { Router } from 'express';
import { requireAuth } from '../../middleware/auth.js';
import { activityRoutes } from './activity.routes.js';
import { bookingsRoutes } from './bookings.routes.js';
import { customersRoutes } from './customers.routes.js';
import { dashboardRoutes } from './dashboard.routes.js';
import { hotelsRoutes } from './hotels.routes.js';
import { inboxRoutes } from './inbox.routes.js';
import { staysRoutes } from './stays.routes.js';
import { teamRoutes } from './team.routes.js';
import { ticketsRoutes } from './tickets.routes.js';

/** Staff API for the admin panel (admin/). Every route requires a staff account. */
export const adminRoutes = Router();
adminRoutes.use(requireAuth('staff'));
adminRoutes.use(teamRoutes);
adminRoutes.use(dashboardRoutes);
adminRoutes.use(customersRoutes);
adminRoutes.use(bookingsRoutes);
adminRoutes.use(activityRoutes);
adminRoutes.use(ticketsRoutes);
adminRoutes.use(inboxRoutes);
adminRoutes.use(staysRoutes);
adminRoutes.use(hotelsRoutes);
