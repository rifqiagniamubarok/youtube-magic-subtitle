/**
 * Lookup cache: context-sensitive keys, TTL, bounded size.
 * Cache eviction never touches vocabulary.
 */
import type { Definition, LookupInput } from '@/src/core/types';
import { LIMITS } from '@/src/utils/limits';
import { PROMPT_VERSION } from '@/src/dictionary/prompt';
import type { LinguaDB } from '@/src/storage/db';
import type { IDBPDatabase } from 'idb';

export interface LookupCacheKeyInput {
  providerFingerprint: string;
  model: string;
  input: LookupInput;
}

/** Same surface form with a different context or provider must not collide. */
export function lookupCacheKey({ providerFingerprint, model, input }: LookupCacheKeyInput): string {
  const normalize = (value: string) => value.normalize('NFC').replace(/\s+/gu, ' ').trim();
  return JSON.stringify([
    providerFingerprint,
    model,
    PROMPT_VERSION,
    input.kind,
    input.sourceLanguage,
    input.targetLanguage,
    normalize(input.text),
    normalize(input.context),
    normalize(input.translatedContext ?? ''),
  ]);
}

export class LookupCache {
  constructor(
    private readonly db: IDBPDatabase<LinguaDB>,
    private readonly now: () => number = () => Date.now(),
    private readonly ttlMs: number = LIMITS.lookupCacheTtlMs,
  ) {}

  async get(key: string): Promise<Definition | null> {
    const record = await this.db.get('lookupCache', key);
    if (!record) return null;
    if (record.expiresAt <= this.now()) {
      const tx = this.db.transaction('lookupCache', 'readwrite');
      await tx.store.delete(key);
      await tx.done;
      return null;
    }
    const tx = this.db.transaction('lookupCache', 'readwrite');
    await tx.store.put({ ...record, lastAccess: this.now() });
    await tx.done;
    return record.definition;
  }

  async set(key: string, definition: Definition): Promise<void> {
    const now = this.now();
    const tx = this.db.transaction('lookupCache', 'readwrite');
    await tx.store.put({ key, definition, createdAt: now, expiresAt: now + this.ttlMs, lastAccess: now });
    await tx.done;
    await this.evict();
  }

  /** Evicts expired, then oldest-accessed beyond the record/time budget. */
  async evict(): Promise<void> {
    const now = this.now();
    const all = await this.db.getAll('lookupCache');
    const expired = all.filter((record) => record.expiresAt <= now).map((record) => record.key);
    const alive = all.filter((record) => record.expiresAt > now);
    alive.sort((a, b) => a.lastAccess - b.lastAccess);

    let bytes = alive.reduce((sum, record) => sum + record.key.length + JSON.stringify(record.definition).length, 0);
    let count = alive.length;
    const evicted: string[] = [...expired];
    while (alive.length > 0 && (count > LIMITS.lookupCacheMaxRecords || bytes > LIMITS.lookupCacheMaxBytes)) {
      const oldest = alive.shift();
      if (!oldest) break;
      evicted.push(oldest.key);
      count -= 1;
      bytes -= oldest.key.length + JSON.stringify(oldest.definition).length;
    }
    if (evicted.length === 0) return;
    const tx = this.db.transaction('lookupCache', 'readwrite');
    for (const key of evicted) await tx.store.delete(key);
    await tx.done;
  }

  async clear(): Promise<void> {
    const tx = this.db.transaction('lookupCache', 'readwrite');
    await tx.store.clear();
    await tx.done;
  }

  async count(): Promise<number> {
    return this.db.count('lookupCache');
  }
}
