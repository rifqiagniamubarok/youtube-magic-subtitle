/**
 * Vocabulary view, mounted inside the settings page.
 * Item actions (save a meaning, delete) are generic and repeated, so they are
 * icon buttons with accessible names; page actions (export, import) keep words.
 */
import type { Occurrence, VocabularyEntry } from '@/src/core/types';
import type { VocabularyListPage } from '@/src/core/messages';
import { formatTimestamp } from '@/src/ui/transcript-model';
import { request } from '@/src/extension/client';
import { iconButton } from '@/src/extension/icons';

const PAGE_SIZE = 50;
const IMPORT_LIMIT = 5000;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string> = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  node.append(...children);
  return node;
}

function field(labelText: string, control: HTMLElement, id: string): HTMLElement {
  const label = el('label', { class: 'field__label', for: id }, [labelText]);
  const wrap = el('div', { class: 'field' }, [label, control]);
  return wrap;
}

export interface VocabularyView {
  refresh(): void;
  destroy(): void;
}

export function mountVocabularyView(root: HTMLElement): VocabularyView {
  let page = 0;
  let total = 0;

  const search = el('input', { id: 'search', class: 'input', type: 'search', placeholder: 'Search' });
  const kind = el('select', { id: 'kind', class: 'select' });
  kind.append(
    el('option', { value: 'all' }, ['All entries']),
    el('option', { value: 'word' }, ['Words']),
    el('option', { value: 'phrase' }, ['Phrases']),
  );
  const sort = el('select', { id: 'sort', class: 'select' });
  sort.append(
    el('option', { value: 'newest' }, ['Newest first']),
    el('option', { value: 'oldest' }, ['Oldest first']),
  );

  const status = el('div', { id: 'status', class: 'status', role: 'status', 'aria-live': 'polite' });
  const list = el('div', { id: 'list', class: 'stack', 'aria-label': 'Saved vocabulary' });

  const exportButton = el('button', { id: 'export', class: 'btn btn--sm', type: 'button' }, ['Export JSON']);
  const importButton = el('button', { id: 'import', class: 'btn btn--sm', type: 'button' }, ['Import JSON']);
  const importFile = el('input', { id: 'import-file', type: 'file', accept: 'application/json,.json', hidden: 'true' });

  const prev = el('button', { id: 'prev', class: 'btn btn--sm', type: 'button' }, ['Previous']);
  const next = el('button', { id: 'next', class: 'btn btn--sm', type: 'button' }, ['Next']);
  const pageInfo = el('span', { id: 'page-info' }, []);

  const filters = el('div', { class: 'vocabulary-filters' }, [
    field('Search', search, 'search'),
    field('Type', kind, 'kind'),
    field('Order', sort, 'sort'),
  ]);
  const toolbar = el('div', { class: 'vocabulary-toolbar' }, [
    el('div', { class: 'toolbar' }, [exportButton, importButton, importFile]),
    el('div', { class: 'pager' }, [prev, next, pageInfo]),
  ]);

  root.append(el('section', { class: 'card' }, [filters]), toolbar, status, list);

  function showStatus(message: string, tone: 'ok' | 'error' | 'info' = 'info'): void {
    status.textContent = message;
    status.dataset.tone = tone;
  }

  function sourceUrl(videoId: string, timestampMs: number): string {
    return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${Math.floor(timestampMs / 1000)}s`;
  }

  function renderEntry(entry: VocabularyEntry): HTMLElement {
    const wrap = el('article', { class: 'entry' });

    const head = el('div', { class: 'entry__head' });
    head.append(
      el('h3', {}, [entry.text]),
      el('span', { class: 'badge' }, [entry.kind === 'phrase' ? 'Phrase' : 'Word']),
    );
    wrap.append(head);

    const meaning = entry.definition?.translation?.trim() ?? '';
    const meta = el('p', { class: 'meta' });
    meta.append(el('span', { class: 'badge' }, [`${entry.sourceLanguage} to ${entry.targetLanguage}`]));
    if (meaning) meta.append(el('span', { class: 'badge' }, [meaning]));
    wrap.append(meta);

    for (const occurrence of entry.occurrences.slice(0, 5)) {
      const context = el('p', { class: 'context' });
      context.append(occurrence.originalContext.slice(0, 200));
      const link = el('a', {
        href: sourceUrl(occurrence.videoId, occurrence.timestampMs),
        target: '_blank',
        rel: 'noreferrer noopener',
      }, [`${formatTimestamp(occurrence.timestampMs)} in the video`]);
      context.append(link);
      wrap.append(context);
    }

    const editor = el('div', { class: 'entry__editor' });
    const meaningInput = el('input', {
      class: 'input',
      type: 'text',
      placeholder: 'Your meaning',
      'aria-label': `Meaning for ${entry.text}`,
    });
    meaningInput.value = meaning;

    const save = iconButton('check', `Save meaning for ${entry.text}`);
    save.addEventListener('click', () => {
      void request<VocabularyEntry>('vocab.update', { id: entry.id, definition: { translation: meaningInput.value } })
        .then(async () => {
          await load();
          // Keep the confirmation visible after the list refresh.
          showStatus('Meaning saved', 'ok');
        })
        .catch((error: unknown) => showStatus(error instanceof Error ? error.message : 'Unable to save', 'error'));
    });

    const remove = iconButton('trash', `Delete ${entry.text}`, 'danger');
    remove.addEventListener('click', () => {
      if (!confirm(`Delete "${entry.text}" and its saved contexts?`)) return;
      void request('vocab.delete', { id: entry.id })
        .then(async () => {
          await load();
          showStatus('Deleted', 'ok');
        })
        .catch((error: unknown) => showStatus(error instanceof Error ? error.message : 'Unable to delete', 'error'));
    });

    editor.append(meaningInput, save, remove);
    wrap.append(editor);
    return wrap;
  }

  function renderEmpty(title: string, detail: string): HTMLElement {
    const empty = el('div', { class: 'empty' });
    empty.append(el('strong', {}, [title]), el('span', {}, [detail]));
    return empty;
  }

  async function load(): Promise<void> {
    showStatus('Loading…');
    try {
      const result = await request<VocabularyListPage>('vocab.list', {
        search: search.value.trim(),
        kind: kind.value as 'all' | 'word' | 'phrase',
        sort: sort.value as 'newest' | 'oldest',
        page,
        pageSize: PAGE_SIZE,
      });
      total = result.total;
      list.replaceChildren();
      if (result.entries.length === 0) {
        list.append(
          total === 0
            ? renderEmpty('Nothing saved yet', 'Click a word in a YouTube caption to save it with its sentence.')
            : renderEmpty('No matches', 'Try a different word, meaning or sentence.'),
        );
        showStatus(total === 0 ? 'No entries yet.' : 'No matches.');
      } else {
        showStatus(`${total} entr${total === 1 ? 'y' : 'ies'}`);
        list.append(...result.entries.map(renderEntry));
      }
      const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      pageInfo.textContent = `Page ${page + 1} of ${pages}`;
      prev.disabled = page === 0;
      next.disabled = page + 1 >= pages;
    } catch (error) {
      showStatus(error instanceof Error ? error.message : 'Unable to load vocabulary', 'error');
    }
  }

  async function collectAllEntries(): Promise<VocabularyEntry[]> {
    const all: VocabularyEntry[] = [];
    for (let pageIndex = 0; pageIndex < 200; pageIndex += 1) {
      const result = await request<VocabularyListPage>('vocab.list', { page: pageIndex, pageSize: 100, sort: 'newest' });
      all.push(...result.entries);
      if (all.length >= result.total || result.entries.length === 0) break;
    }
    return all;
  }

  function isOccurrence(value: unknown): value is Occurrence {
    if (!value || typeof value !== 'object') return false;
    const record = value as Record<string, unknown>;
    return (
      typeof record.videoId === 'string' &&
      typeof record.timestampMs === 'number' &&
      typeof record.originalContext === 'string' &&
      typeof record.surfaceForm === 'string'
    );
  }

  interface ImportEntry {
    text?: unknown;
    kind?: unknown;
    sourceLanguage?: unknown;
    targetLanguage?: unknown;
    definition?: { translation?: unknown };
    occurrences?: unknown;
  }

  /** Keeps the full stored definition when the export carries one. */
  function importedDefinition(
    definition: { translation?: unknown; provider?: unknown; explanation?: unknown } | undefined,
  ): { definition: { translation: string; provider: 'ai' | 'manual'; explanation?: string } } | undefined {
    if (typeof definition?.translation !== 'string' || definition.translation.trim() === '') return undefined;
    return {
      definition: {
        translation: definition.translation,
        provider: definition.provider === 'ai' ? 'ai' : 'manual',
        ...(typeof definition.explanation === 'string' && definition.explanation !== ''
          ? { explanation: definition.explanation }
          : {}),
      },
    };
  }

  async function importEntries(raw: string): Promise<{ saved: number; skipped: number }> {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') throw new Error('Import file is not a JSON object');
    const document = parsed as { schemaVersion?: unknown; entries?: unknown };
    if (document.schemaVersion !== 1) throw new Error('Unsupported export version');
    if (!Array.isArray(document.entries)) throw new Error('Import file has no entries');
    if (document.entries.length > IMPORT_LIMIT) throw new Error(`Import is limited to ${IMPORT_LIMIT} entries`);

    let saved = 0;
    let skipped = 0;
    for (const rawEntry of document.entries as ImportEntry[]) {
      const occurrence = Array.isArray(rawEntry.occurrences) ? rawEntry.occurrences.find(isOccurrence) : undefined;
      if (
        !occurrence ||
        typeof rawEntry.text !== 'string' ||
        (rawEntry.kind !== 'word' && rawEntry.kind !== 'phrase') ||
        typeof rawEntry.sourceLanguage !== 'string' ||
        typeof rawEntry.targetLanguage !== 'string'
      ) {
        skipped += 1;
        continue;
      }
      try {
        await request('vocab.save', {
          text: rawEntry.text,
          kind: rawEntry.kind,
          sourceLanguage: rawEntry.sourceLanguage,
          targetLanguage: rawEntry.targetLanguage,
          occurrence: {
            videoId: occurrence.videoId,
            ...(occurrence.videoTitle ? { videoTitle: occurrence.videoTitle } : {}),
            timestampMs: occurrence.timestampMs,
            originalContext: occurrence.originalContext,
            ...(occurrence.translatedContext ? { translatedContext: occurrence.translatedContext } : {}),
            surfaceForm: occurrence.surfaceForm,
          },
          ...(importedDefinition(rawEntry.definition) ?? {}),
        });
        saved += 1;
      } catch {
        skipped += 1;
      }
    }
    return { saved, skipped };
  }

  let debounce: ReturnType<typeof setTimeout> | null = null;
  search.addEventListener('input', () => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      page = 0;
      void load();
    }, 250);
  });
  kind.addEventListener('change', () => {
    page = 0;
    void load();
  });
  sort.addEventListener('change', () => {
    page = 0;
    void load();
  });
  prev.addEventListener('click', () => {
    page = Math.max(0, page - 1);
    void load();
  });
  next.addEventListener('click', () => {
    page += 1;
    void load();
  });

  exportButton.addEventListener('click', () => {
    void (async () => {
      try {
        const entries = await collectAllEntries();
        const payload = { schemaVersion: 1, exportedAt: new Date().toISOString(), entries };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const link = el('a', { href: url, download: `linguacaption-vocabulary-${new Date().toISOString().slice(0, 10)}.json` });
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        showStatus(`Exported ${entries.length} entries`, 'ok');
      } catch (error) {
        showStatus(error instanceof Error ? error.message : 'Export failed', 'error');
      }
    })();
  });

  importButton.addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', () => {
    const file = importFile.files?.[0];
    if (!file) return;
    void (async () => {
      try {
        if (file.size > 2 * 1024 * 1024) throw new Error('Import file is too large (max 2 MiB)');
        const result = await importEntries(await file.text());
        page = 0;
        await load();
        showStatus(
          `Imported ${result.saved} entr${result.saved === 1 ? 'y' : 'ies'}${result.skipped > 0 ? `, skipped ${result.skipped}` : ''}`,
          result.skipped > 0 ? 'error' : 'ok',
        );
      } catch (error) {
        showStatus(error instanceof Error ? error.message : 'Import failed', 'error');
      } finally {
        importFile.value = '';
      }
    })();
  });

  void load();

  return {
    refresh: () => void load(),
    destroy: () => {
      if (debounce) clearTimeout(debounce);
      root.replaceChildren();
    },
  };
}
