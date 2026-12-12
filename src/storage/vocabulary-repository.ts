/**
 * Vocabulary repository: atomic upsert, occurrence dedupe,
 * bounded queries. User data is never silently discarded.
 */
import type { IDBPDatabase } from 'idb';
import type { Definition, Occurrence, VocabularyEntry } from '@/src/core/types';
import { vocabularyKey } from '@/src/core/keys';
import type { VocabQuery, VocabSaveInput, VocabUpdateInput } from '@/src/core/messages';
import { AppError } from '@/src/core/errors';
import { LIMITS } from '@/src/utils/limits';
import type { LinguaDB } from '@/src/storage/db';

export interface VocabularyPage {
  entries: VocabularyEntry[];
  total: number;
  page: number;
  pageSize: number;
}

export interface SaveOutcome {
  entry: VocabularyEntry;
  duplicate: boolean;
  entryLimitWarning: boolean;
}

function occurrenceKey(occurrence: Occurrence): string {
  return JSON.stringify([
    occurrence.videoId,
    occurrence.timestampMs,
    occurrence.originalContext,
    occurrence.surfaceForm,
  ]);
}

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function matches(entry: VocabularyEntry, query: VocabQuery): boolean {
  if (query.kind && query.kind !== 'all' && entry.kind !== query.kind) return false;
  if (query.sourceLanguage && entry.sourceLanguage !== query.sourceLanguage) return false;
  if (query.targetLanguage && entry.targetLanguage !== query.targetLanguage) return false;
  if (query.search) {
    const needle = query.search.toLowerCase();
    const haystack = [
      entry.text,
      entry.definition?.translation ?? '',
      ...entry.occurrences.map((occurrence) => occurrence.originalContext),
    ]
      .join('\n')
      .toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  return true;
}

export class VocabularyRepository {
  constructor(private readonly db: IDBPDatabase<LinguaDB>) {}

  async save(input: VocabSaveInput): Promise<SaveOutcome> {
    const key = vocabularyKey(input);
    const tx = this.db.transaction('vocabulary', 'readwrite');
    const store = tx.objectStore('vocabulary');
    const existing = await store.index('by-key').get(key);
    const total = await store.count();
    const now = Date.now();

    const occurrence: Occurrence = {
      videoId: input.occurrence.videoId,
      ...(input.occurrence.videoTitle ? { videoTitle: input.occurrence.videoTitle } : {}),
      timestampMs: input.occurrence.timestampMs,
      originalContext: input.occurrence.originalContext,
      ...(input.occurrence.translatedContext ? { translatedContext: input.occurrence.translatedContext } : {}),
      surfaceForm: input.occurrence.surfaceForm,
      createdAt: now,
    };

    const incomingDefinition: Definition | undefined = input.definition
      ? { ...input.definition, translation: input.definition.translation.trim() }
      : undefined;

    if (!existing) {
      if (total >= LIMITS.entriesMax) {
        throw new AppError('QUOTA', `Vocabulary is full (${LIMITS.entriesMax} entries). Delete entries to add more.`);
      }
      const entry: VocabularyEntry = {
        id: newId(),
        key,
        text: input.text,
        kind: input.kind,
        sourceLanguage: input.sourceLanguage,
        targetLanguage: input.targetLanguage,
        ...(incomingDefinition && (incomingDefinition.translation !== '' || incomingDefinition.explanation)
          ? { definition: incomingDefinition }
          : {}),
        occurrences: [occurrence],
        createdAt: now,
        updatedAt: now,
      };
      await store.add(entry);
      await tx.done;
      return { entry, duplicate: false, entryLimitWarning: total + 1 >= LIMITS.entriesWarn };
    }

    const occurrences = [...existing.occurrences];
    const alreadyPresent = occurrences.some((candidate) => occurrenceKey(candidate) === occurrenceKey(occurrence));
    const duplicate = alreadyPresent;
    if (!alreadyPresent) {
      if (occurrences.length >= LIMITS.occurrencesMax) {
        throw new AppError(
          'QUOTA',
          `This entry already has ${LIMITS.occurrencesMax} saved contexts. Delete an occurrence to add more.`,
        );
      }
      occurrences.push(occurrence);
    }

    // Keep AI extras (explanation, lemma, ...) when only the meaning changes.
    let definition = existing.definition;
    const supplied = incomingDefinition;
    if (supplied && (supplied.translation !== '' || supplied.explanation)) {
      definition = {
        ...(definition ?? {}),
        ...supplied,
        translation: supplied.translation !== '' ? supplied.translation : (definition?.translation ?? ''),
      };
    }

    const next: VocabularyEntry = {
      ...existing,
      occurrences,
      ...(definition ? { definition } : {}),
      updatedAt: duplicate && !supplied ? existing.updatedAt : now,
    };
    await store.put(next);
    await tx.done;
    return { entry: next, duplicate, entryLimitWarning: total >= LIMITS.entriesWarn };
  }

  async list(query: VocabQuery = {}): Promise<VocabularyPage> {
    const pageSize = query.pageSize ?? 50;
    const page = Math.max(0, query.page ?? 0);
    const all = await this.db.getAll('vocabulary');
    const filtered = all.filter((entry) => matches(entry, query));
    filtered.sort((a, b) => (query.sort === 'oldest' ? a.createdAt - b.createdAt : b.createdAt - a.createdAt));
    const start = page * pageSize;
    return {
      entries: filtered.slice(start, start + pageSize),
      total: filtered.length,
      page,
      pageSize,
    };
  }

  async get(id: string): Promise<VocabularyEntry | undefined> {
    return this.db.get('vocabulary', id);
  }

  async update(input: VocabUpdateInput): Promise<VocabularyEntry> {
    const tx = this.db.transaction('vocabulary', 'readwrite');
    const store = tx.objectStore('vocabulary');
    const existing = await store.get(input.id);
    if (!existing) throw new AppError('INVALID_RESPONSE', 'Vocabulary entry not found');
    const meaning = input.definition?.translation.trim();
    const definition: Definition | undefined =
      meaning === undefined || meaning === ''
        ? existing.definition
        : { ...(existing.definition ?? {}), translation: meaning, provider: 'manual' };
    const next: VocabularyEntry = {
      ...existing,
      ...(definition ? { definition } : {}),
      updatedAt: Date.now(),
    };
    await store.put(next);
    await tx.done;
    return next;
  }

  async delete(id: string): Promise<void> {
    const tx = this.db.transaction('vocabulary', 'readwrite');
    await tx.objectStore('vocabulary').delete(id);
    await tx.done;
  }

  /** Saved entry for a dedupe key, including its definition. */
  async findByKey(key: string): Promise<VocabularyEntry | undefined> {
    return this.db.transaction('vocabulary').store.index('by-key').get(key);
  }

  async has(keys: string[]): Promise<string[]> {
    const found: string[] = [];
    for (const key of keys) {
      const entry = await this.db.transaction('vocabulary').store.index('by-key').get(key);
      if (entry) found.push(key);
    }
    return found;
  }

  async count(): Promise<number> {
    return this.db.count('vocabulary');
  }
}
