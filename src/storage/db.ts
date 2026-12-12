/**
 * IndexedDB schema v1. Vocabulary is never evicted;
 * only the lookup cache expires. No destructive migrations.
 */
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Definition, VocabularyEntry } from '@/src/core/types';

export interface LookupCacheRecord {
  key: string;
  definition: Definition;
  createdAt: number;
  expiresAt: number;
  lastAccess: number;
}

export interface LinguaDB extends DBSchema {
  vocabulary: {
    key: string;
    value: VocabularyEntry;
    indexes: { 'by-key': string; 'by-updated': number };
  };
  lookupCache: {
    key: string;
    value: LookupCacheRecord;
    indexes: { 'by-expiry': number; 'by-access': number };
  };
}

export const DB_NAME = 'linguacaption';
export const DB_VERSION = 1;

export function openLinguaDb(): Promise<IDBPDatabase<LinguaDB>> {
  return openDB<LinguaDB>(DB_NAME, DB_VERSION, {
    upgrade(db, oldVersion) {
      // Additive only: never drop a store or recreate it over user data.
      if (oldVersion < 1) {
        const vocabulary = db.createObjectStore('vocabulary', { keyPath: 'id' });
        vocabulary.createIndex('by-key', 'key', { unique: true });
        vocabulary.createIndex('by-updated', 'updatedAt');
        const cache = db.createObjectStore('lookupCache', { keyPath: 'key' });
        cache.createIndex('by-expiry', 'expiresAt');
        cache.createIndex('by-access', 'lastAccess');
      }
    },
  });
}
