import { Router } from 'express';
import { currentUser } from '../../middleware/auth.js';
import { User } from '../../models/index.js';

/** Signed-in staff member and the staff directory. */
export const teamRoutes = Router();

teamRoutes.get('/me', (req, res) => {
  const s = currentUser(req);
  res.json({ id: String(s._id), name: s.name, email: s.email, department: s.department, avatar: s.avatar });
});

teamRoutes.get('/staff', async (_req, res) => {
  const list = await User.find({ role: 'staff' }).sort({ name: 1 }).lean();
  res.json(list.map((s) => ({ id: String(s._id), name: s.name, department: s.department, avatar: s.avatar })));
});
