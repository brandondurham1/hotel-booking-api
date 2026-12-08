import cors from 'cors';
import express from 'express';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import { apiRoutes } from './routes/index.js';
import { adminPanelRoutes } from './routes/public/adminPanel.routes.js';
import { paymentPageRoutes } from './routes/public/paymentPages.routes.js';
import { webhookRoutes } from './routes/public/webhooks.routes.js';
import { UPLOADS_DIR } from './utils/uploads.js';

/** The Express application (no network listener — see server.ts). */
export const app = express();

app.set('trust proxy', true); // correct https origin + client IP behind a reverse proxy
app.use(cors());

// Raw-body routes first (signature checks), then JSON parsing.
app.use('/api', webhookRoutes);
app.use(/^\/api\/stays\/[^/]+\/posts$/, express.json({ limit: '12mb' })); // community posts can carry a photo
app.use(express.json({ limit: '200kb' }));

app.use('/api', apiRoutes);
app.use('/pay', paymentPageRoutes); // hosted payment pages opened from the app
app.use('/uploads', express.static(UPLOADS_DIR, { maxAge: '7d', fallthrough: false }));
app.use(adminPanelRoutes);

app.use(notFound());
app.use(errorHandler);
