import type { Request } from 'express';
import type { Types } from 'mongoose';
import { Activity, ACTIVITY_TYPES } from '../models/index.js';

type Who = { _id?: Types.ObjectId | null; name?: string | null; email?: string | null };

/** Records a customer action for the staff console. Never throws — logging must not break the request. */
export function track(req: Request, user: Who, type: (typeof ACTIVITY_TYPES)[number], summary: string, meta: Record<string, unknown> = {}, location?: { lat: number; lng: number }) {
  Activity.create({
    user: user._id ?? undefined, userName: user.name ?? undefined, userEmail: user.email ?? undefined, type, summary, meta, location,
    ip: req.ip ?? '',
    platform: String(req.headers['x-client-platform'] ?? '').slice(0, 20),
  }).catch((err) => console.warn('[activity] failed to record', type, err));
}
