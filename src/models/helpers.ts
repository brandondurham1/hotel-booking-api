import { Schema } from 'mongoose';

/** ObjectId reference to another collection. */
export const ref = (name: string) => ({ type: Schema.Types.ObjectId, ref: name });
