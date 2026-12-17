import mongoose from 'mongoose';
import { ensureAtlasVectorSearchIndex } from '../services/chunk.service.js';
import { migrateWeakTopicsToDocumentScope } from '../services/weakTopic.service.js';
import { env } from './env.js';

export async function connectToDatabase(): Promise<void> {
  await mongoose.connect(env.MONGODB_URI);
  console.log('Connected to MongoDB');
  await migrateWeakTopicsToDocumentScope();
  await ensureAtlasVectorSearchIndex();
}
