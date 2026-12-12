/**
 * @vitest-environment node
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { openLinguaDb, type LinguaDB } from '@/src/storage/db';
import { VocabularyRepository } from '@/src/storage/vocabulary-repository';
import { vocabularyKey } from '@/src/core/keys';
import type { IDBPDatabase } from 'idb';
import { LIMITS } from '@/src/utils/limits';

const VIDEO = 'aaaaaaaaaaa';

function saveInput(over: Partial<Parameters<VocabularyRepository['save']>[0]> = {}) {
  return {
    text: 'consistency',
    kind: 'word' as const,
    sourceLanguage: 'en',
    targetLanguage: 'id',
    occurrence: {
      videoId: VIDEO,
      timestampMs: 4000,
      originalContext: 'Learning requires consistency.',
      surfaceForm: 'consistency',
    },
    ...over,
  };
}

let db: IDBPDatabase<LinguaDB>;
let repo: VocabularyRepository;

beforeEach(async () => {
  db = await openLinguaDb();
  const stores = ['vocabulary', 'lookupCache'] as const;
  for (const store of stores) {
    const tx = db.transaction(store, 'readwrite');
    await tx.objectStore(store).clear();
    await tx.done;
  }
  repo = new VocabularyRepository(db);
});

describe('vocabularyKey', () => {
  it('is code-point normalized but case preserving', () => {
    const a = vocabularyKey({ sourceLanguage: 'en', targetLanguage: 'id', kind: 'word', text: '  Café ' });
    const b = vocabularyKey({ sourceLanguage: 'en', targetLanguage: 'id', kind: 'word', text: 'Café' });
    expect(a).toBe(b);
    const lower = vocabularyKey({ sourceLanguage: 'en', targetLanguage: 'id', kind: 'word', text: 'café' });
    expect(a).not.toBe(lower);
  });

  it('separates language pairs and kinds', () => {
    const base = vocabularyKey({ sourceLanguage: 'en', targetLanguage: 'id', kind: 'word', text: 'run' });
    expect(base).not.toBe(vocabularyKey({ sourceLanguage: 'en', targetLanguage: 'de', kind: 'word', text: 'run' }));
    expect(base).not.toBe(vocabularyKey({ sourceLanguage: 'en', targetLanguage: 'id', kind: 'phrase', text: 'run' }));
  });
});

describe('VocabularyRepository', () => {
  it('creates one entry per key and appends distinct occurrences', async () => {
    const first = await repo.save(saveInput());
    expect(first.duplicate).toBe(false);
    expect(first.entry.occurrences).toHaveLength(1);

    const second = await repo.save(
      saveInput({
        occurrence: {
          videoId: 'bbbbbbbbbbb',
          timestampMs: 9000,
          originalContext: 'Consistency matters.',
          surfaceForm: 'consistency',
        },
      }),
    );
    expect(second.entry.id).toBe(first.entry.id);
    expect(second.entry.occurrences).toHaveLength(2);
    expect(await repo.count()).toBe(1);
  });

  it('is idempotent for the same occurrence', async () => {
    const first = await repo.save(saveInput());
    const again = await repo.save(saveInput());
    expect(again.duplicate).toBe(true);
    expect(again.entry.occurrences).toHaveLength(1);
    expect(again.entry.updatedAt).toBe(first.entry.updatedAt);
  });

  it('preserves an existing meaning when a new save adds no meaning', async () => {
    await repo.save(saveInput({ definition: { translation: 'konsistensi', provider: 'manual' as const } }));
    const updated = await repo.save(
      saveInput({
        definition: undefined,
        occurrence: { videoId: 'bbbbbbbbbbb', timestampMs: 1000, originalContext: 'x', surfaceForm: 'consistency' },
      }),
    );
    expect(updated.entry.definition?.translation).toBe('konsistensi');
    expect(updated.entry.occurrences).toHaveLength(2);
  });

  it('replaces the meaning when the user supplies a new one', async () => {
    await repo.save(saveInput({ definition: { translation: 'konsistensi', provider: 'manual' as const } }));
    const updated = await repo.save(saveInput({ definition: { translation: 'kestabilan', provider: 'manual' as const } }));
    expect(updated.entry.definition).toMatchObject({ translation: 'kestabilan', provider: 'manual' });
  });

  it('saves without any definition', async () => {
    const result = await repo.save(saveInput());
    expect(result.entry.definition).toBeUndefined();
    const page = await repo.list();
    expect(page.entries[0]?.definition).toBeUndefined();
  });

  it('handles concurrent saves of the same word without duplicates', async () => {
    await Promise.all([repo.save(saveInput()), repo.save(saveInput()), repo.save(saveInput())]);
    const page = await repo.list();
    expect(page.total).toBe(1);
    expect(page.entries[0]?.occurrences).toHaveLength(1);
  });

  it('refuses to grow past the occurrence limit instead of dropping data', async () => {
    for (let index = 0; index < LIMITS.occurrencesMax; index += 1) {
      await repo.save(
        saveInput({
          occurrence: {
            videoId: VIDEO,
            timestampMs: index * 1000,
            originalContext: `context ${index}`,
            surfaceForm: 'consistency',
          },
        }),
      );
    }
    await expect(
      repo.save(
        saveInput({
          occurrence: { videoId: VIDEO, timestampMs: 999_000, originalContext: 'overflow', surfaceForm: 'consistency' },
        }),
      ),
    ).rejects.toMatchObject({ code: 'QUOTA' });
  });

  it('lists with search, kind filter, sorting and paging', async () => {
    await repo.save(saveInput({ text: 'consistency', definition: { translation: 'konsistensi', provider: 'manual' as const } }));
    await repo.save(saveInput({ text: 'learning', kind: 'phrase' }));
    await repo.save(saveInput({ text: 'run', sourceLanguage: 'en' }));

    expect((await repo.list({ search: 'konsisten' })).total).toBe(1);
    expect((await repo.list({ kind: 'phrase' })).total).toBe(1);
    expect((await repo.list({ search: 'nope' })).total).toBe(0);

    const paged = await repo.list({ pageSize: 2, page: 0, sort: 'newest' });
    expect(paged.entries).toHaveLength(2);
    expect(paged.total).toBe(3);
    const second = await repo.list({ pageSize: 2, page: 1, sort: 'newest' });
    expect(second.entries).toHaveLength(1);
  });

  it('updates and deletes entries, and reports membership by key', async () => {
    const saved = await repo.save(saveInput());
    const updated = await repo.update({ id: saved.entry.id, definition: { translation: 'konsistensi' } });
    expect(updated.definition?.translation).toBe('konsistensi');

    expect(await repo.has([saved.entry.key, '["en","id","word","missing"]'])).toEqual([saved.entry.key]);

    await repo.delete(saved.entry.id);
    expect(await repo.get(saved.entry.id)).toBeUndefined();
    expect((await repo.list()).total).toBe(0);
  });

  it('stores an AI definition with its explanation and finds it by key', async () => {
    const saved = await repo.save(
      saveInput({
        definition: {
          translation: 'konsistensi',
          provider: 'ai',
          lemma: 'consistency',
          partOfSpeech: 'noun',
          explanation: 'Staying the same over time.',
          synonyms: ['steadiness'],
        },
      }),
    );
    const found = await repo.findByKey(saved.entry.key);
    expect(found?.definition).toMatchObject({
      translation: 'konsistensi',
      provider: 'ai',
      explanation: 'Staying the same over time.',
      synonyms: ['steadiness'],
    });
  });

  it('keeps AI extras when the user edits only the meaning', async () => {
    const saved = await repo.save(
      saveInput({ definition: { translation: 'konsistensi', provider: 'ai', explanation: 'Staying the same.' } }),
    );
    const updated = await repo.save(saveInput({ definition: { translation: 'kestabilan', provider: 'manual' } }));
    expect(updated.entry.definition).toMatchObject({ translation: 'kestabilan', provider: 'manual' });
    expect(updated.entry.definition?.explanation).toBe('Staying the same.');
    expect(updated.entry.id).toBe(saved.entry.id);
  });

  it('keeps records across a reopen (worker restart)', async () => {
    const saved = await repo.save(saveInput({ definition: { translation: 'konsistensi', provider: 'manual' as const } }));
    db.close();
    const reopened = await openLinguaDb();
    const restarted = new VocabularyRepository(reopened);
    const page = await restarted.list();
    expect(page.entries[0]?.id).toBe(saved.entry.id);
    expect(page.entries[0]?.definition?.translation).toBe('konsistensi');
    reopened.close();
  });

  it('rejects updating an unknown entry', async () => {
    await expect(repo.update({ id: 'missing', definition: { translation: 'x' } })).rejects.toMatchObject({
      code: 'INVALID_RESPONSE',
    });
  });
});
