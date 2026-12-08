import { Types } from 'mongoose';
import { HttpError } from './httpError.js';

/** Parses a route/body id, answering 404 (not 500) when it isn't a valid ObjectId. */
export function toObjectId(id: string, notFoundMessage = 'Not found.') {
  if (!Types.ObjectId.isValid(id)) throw new HttpError(404, notFoundMessage);
  return new Types.ObjectId(id);
}
