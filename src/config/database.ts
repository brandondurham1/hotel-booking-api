import mongoose from 'mongoose';
import { config } from './env.js';

// Expose `id` instead of `_id` and drop `__v` in every JSON response.
mongoose.set('toJSON', {
  virtuals: true,
  versionKey: false,
  transform: (_doc, ret: Record<string, unknown>) => {
    ret.id = String(ret._id);
    delete ret._id;
    delete ret.passwordHash;
    return ret;
  },
});

export async function connectDb() {
  await mongoose.connect(config.mongoUri);
  console.log(`[db] connected to ${config.mongoUri.replace(/\/\/.*@/, '//***@')}`);
  await dropLegacyIndexes();
}

/**
 * The single-resort version stored places and travel options with a unique `key`. Those collections are
 * now per hotel and have no `key`, so the old unique index would reject the second entry. Drop it once.
 */
async function dropLegacyIndexes() {
  const db = mongoose.connection.db;
  if (!db) return;
  for (const name of ['places', 'traveloptions']) {
    const exists = await db.listCollections({ name }).hasNext();
    if (!exists) continue;
    const indexes = await db.collection(name).indexes();
    if (indexes.some((i) => i.name === 'key_1')) {
      await db.collection(name).dropIndex('key_1');
      console.log(`[db] dropped legacy index ${name}.key_1`);
    }
  }
}
