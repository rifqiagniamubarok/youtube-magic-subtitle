/**
 * Background vocabulary service: one lazily opened DB, bounded payloads.
 * Restart-safe because all state lives in IndexedDB.
 */
import type { IDBPDatabase } from 'idb';
import type { OperationHandler } from '@/src/background/router';
import type { VocabDefinitionQuery, VocabQuery, VocabSaveInput, VocabUpdateInput } from '@/src/core/messages';
import { vocabularyKey } from '@/src/core/keys';
import type { LinguaDB } from '@/src/storage/db';
import { openLinguaDb } from '@/src/storage/db';
import { VocabularyRepository } from '@/src/storage/vocabulary-repository';
import { fail, ok } from '@/src/core/errors';

export class VocabularyService {
  private dbPromise: Promise<IDBPDatabase<LinguaDB>> | null = null;
  private repoPromise: Promise<VocabularyRepository> | null = null;

  private async repo(): Promise<VocabularyRepository> {
    if (!this.repoPromise) {
      this.repoPromise = (async () => {
        this.dbPromise = openLinguaDb();
        return new VocabularyRepository(await this.dbPromise);
      })();
    }
    return this.repoPromise;
  }

  handlers(): Partial<
    Record<'vocab.save' | 'vocab.list' | 'vocab.update' | 'vocab.delete' | 'vocab.has' | 'vocab.definition', OperationHandler>
  > {
    return {
      'vocab.save': async (payload) => {
        const repo = await this.repo();
        const outcome = await repo.save(payload as VocabSaveInput);
        return ok({
          entry: outcome.entry,
          duplicate: outcome.duplicate,
          entryLimitWarning: outcome.entryLimitWarning,
        });
      },
      'vocab.list': async (payload) => {
        const repo = await this.repo();
        return ok(await repo.list((payload as VocabQuery) ?? {}));
      },
      'vocab.update': async (payload) => {
        const repo = await this.repo();
        return ok(await repo.update(payload as VocabUpdateInput));
      },
      'vocab.delete': async (payload) => {
        const repo = await this.repo();
        await repo.delete((payload as { id: string }).id);
        return ok({ id: (payload as { id: string }).id });
      },
      'vocab.definition': async (payload) => {
        const query = payload as VocabDefinitionQuery;
        const repo = await this.repo();
        const entry = await repo.findByKey(vocabularyKey(query));
        return ok({ definition: entry?.definition ?? null });
      },
      'vocab.has': async (payload) => {
        const repo = await this.repo();
        return ok({ keys: await repo.has((payload as { keys: string[] }).keys) });
      },
    };
  }

  async close(): Promise<void> {
    const db = await this.dbPromise;
    db?.close();
    this.dbPromise = null;
    this.repoPromise = null;
  }

  /** Surfaces a quota failure as a visible error rather than a silent drop. */
  static quotaFailure(error: unknown) {
    return fail('QUOTA', error instanceof Error ? error.message : 'Storage write failed');
  }
}
