import type { Request } from 'express';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError } from './httpError.js';

/** Guest-uploaded images live on disk next to the backend and are served at /uploads. */
export const UPLOADS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'uploads');

const TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_BYTES = 8 * 1024 * 1024;

/** Saves a base64 image and returns its site-relative path, e.g. "/uploads/<id>.jpg". */
export async function saveBase64Image(base64: string, mimeType = 'image/jpeg'): Promise<string> {
  const ext = TYPES[mimeType.toLowerCase()];
  if (!ext) throw new HttpError(400, 'Banner must be a JPEG, PNG or WebP image.');
  const bytes = Buffer.from(base64.replace(/^data:[^;]+;base64,/, ''), 'base64');
  if (bytes.length === 0) throw new HttpError(400, 'That image could not be read.');
  if (bytes.length > MAX_BYTES) throw new HttpError(413, 'That image is too large. Please pick one under 8 MB.');
  await mkdir(UPLOADS_DIR, { recursive: true });
  const name = `${randomUUID()}.${ext}`;
  await writeFile(path.join(UPLOADS_DIR, name), bytes);
  return `/uploads/${name}`;
}

/** Stored upload paths are relative; turn them into URLs the calling device can load. */
export function absoluteUrl(req: Request, url?: string | null) {
  if (!url || !url.startsWith('/uploads/')) return url ?? undefined;
  return `${req.protocol}://${req.get('host')}${url}`;
}
