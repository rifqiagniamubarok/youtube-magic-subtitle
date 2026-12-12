/**
 * Pure transcript row model: rows come from the original track;
 * each translated cue is attached to the row it overlaps most. Never row-indexed.
 */
import type { Cue } from '@/src/core/types';

export interface TranscriptRow {
  cue: Cue;
  translations: Cue[];
}

function overlap(a: Cue, b: Cue): number {
  return Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs));
}

export function buildTranscriptRows(original: readonly Cue[], translated: readonly Cue[]): TranscriptRow[] {
  const rows: TranscriptRow[] = [...original]
    .sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
    .map((cue) => ({ cue, translations: [] }));

  for (const target of translated) {
    let best: TranscriptRow | null = null;
    let bestOverlap = 0;
    for (const row of rows) {
      const amount = overlap(row.cue, target);
      // Strictly greater wins, so ties always attach to the earliest row.
      if (amount > bestOverlap) {
        bestOverlap = amount;
        best = row;
      }
    }
    if (best) best.translations.push(target);
  }

  for (const row of rows) row.translations.sort((a, b) => a.startMs - b.startMs);
  return rows;
}

/** Index of the row whose original cue is active at `timeMs`, or -1. */
export function activeRowIndex(rows: readonly TranscriptRow[], timeMs: number): number {
  if (!Number.isFinite(timeMs)) return -1;
  return rows.findIndex((row) => row.cue.startMs <= timeMs && timeMs < row.cue.endMs);
}

export function filterRows(rows: readonly TranscriptRow[], search: string): TranscriptRow[] {
  const needle = search.trim().toLowerCase();
  if (needle === '') return [...rows];
  return rows.filter(
    (row) =>
      row.cue.text.toLowerCase().includes(needle) ||
      row.translations.some((translation) => translation.text.toLowerCase().includes(needle)),
  );
}

export function formatTimestamp(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mm = String(minutes).padStart(hours > 0 ? 2 : 1, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}
