import type { Db } from '../db/database.js';
import { EmbeddingService } from './embedding.service.js';
import { MemoryService } from './memory.service.js';

/** Tests: the fake hash embedding (§13.1) and the memory service over it. */
export const fakeEmbeddings = () => new EmbeddingService({ mode: 'fake' });
export const fakeMemory = (db: Db) => new MemoryService(db, fakeEmbeddings());
