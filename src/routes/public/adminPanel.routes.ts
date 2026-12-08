import express, { Router } from 'express';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from '../../utils/httpError.js';

/**
 * Serves the admin web panel (the React + Vite app in /admin, built to admin/dist) at /admin.
 * In development run `npm run dev` in /admin instead (http://localhost:5173/admin/).
 */
export const adminPanelRoutes = Router();
const adminDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'admin', 'dist');

adminPanelRoutes.get('/admin', (req, res, next) => (req.path.endsWith('/') ? next() : res.redirect(301, '/admin/')));
adminPanelRoutes.use('/admin', express.static(adminDir));
adminPanelRoutes.get('/admin/{*splat}', (req, res) => {
  if (path.extname(req.path)) throw new HttpError(404, 'Not found.'); // missing asset, not a client route
  const index = path.join(adminDir, 'index.html');
  if (existsSync(index)) res.sendFile(index);
  else res.status(503).type('text').send('Admin panel is not built yet. Run "npm install && npm run build" in /admin, or "npm run dev" there for development.');
});
adminPanelRoutes.get('/', (_req, res) => res.redirect('/admin/'));
