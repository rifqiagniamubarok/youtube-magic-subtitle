/**
 * Cue normalization: validate, infer missing durations, collapse
 * rolling/append artifacts, sort, bound, assign stable ids. Pure.
 */
import type { Cue } from '@/src/core/types';
import type { RawCue } from '@/src/captions/json3';
import { LIMITS, normalizeLines, truncateCodePoints } from '@/src/utils/limits';

export interface NormalizeOptions {
  maxCues?: number;
  maxCueChars?: number;
  finalCueFallbackMs?: number;
}

interface WorkingCue {
  startMs: number;
  endMs: number;
  text: string;
}

function isContiguousOrOverlapping(a: WorkingCue, b: WorkingCue): boolean {
  return b.startMs <= a.endMs;
}

/** A rolling caption repeats the previous window's text, optionally extended. */
function isRollingExtension(previous: WorkingCue, cue: WorkingCue): boolean {
  if (!isContiguousOrOverlapping(previous, cue)) return false;
  if (cue.text === previous.text) return true;
  return cue.text.startsWith(previous.text) && cue.text.length > previous.text.length;
}

/**
 * Normalizes raw cues to sorted, half-open, non-empty cues.
 * Malformed durations are inferred, never stretched from negative values.
 */
export function normalizeCues(raw: readonly RawCue[], options: NormalizeOptions = {}): Cue[] {
  const maxCues: number = options.maxCues ?? LIMITS.maxCuesPerTrack;
  const maxCueChars: number = options.maxCueChars ?? LIMITS.maxCueChars;
  const fallbackMs: number = options.finalCueFallbackMs ?? LIMITS.finalCueFallbackMs;

  const prepared: WorkingCue[] = [];
  for (const rawCue of raw) {
    if (!Number.isFinite(rawCue.startMs) || rawCue.startMs < 0) continue;
    const text = truncateCodePoints(normalizeLines(rawCue.text), maxCueChars);
    if (text === '') continue;

    const startMs = Math.round(rawCue.startMs);
    const durationMs = rawCue.durationMs;
    const validDuration =
      typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs > 0
        ? Math.round(durationMs)
        : undefined;

    if (rawCue.append && prepared.length > 0) {
      const previous = prepared[prepared.length - 1] as WorkingCue;
      const needsSpace = /[^\s]$/u.test(previous.text) && /^[^\s]/u.test(text);
      const joined = `${previous.text}${needsSpace ? ' ' : ''}${text}`;
      previous.text = truncateCodePoints(normalizeLines(joined), maxCueChars);
      if (validDuration !== undefined) previous.endMs = Math.max(previous.endMs, startMs + validDuration);
      continue;
    }

    prepared.push({ startMs, endMs: validDuration === undefined ? -1 : startMs + validDuration, text });
    if (prepared.length > maxCues * 2) break; // hard stop before sorting a hostile payload
  }

  prepared.sort((a, b) => a.startMs - b.startMs);

  // Infer missing/invalid ends from the next strictly later start.
  for (let index = 0; index < prepared.length; index += 1) {
    const cue = prepared[index] as WorkingCue;
    if (cue.endMs > cue.startMs) continue;
    let endMs = cue.startMs + fallbackMs;
    for (let next = index + 1; next < prepared.length; next += 1) {
      const candidate = prepared[next] as WorkingCue;
      if (candidate.startMs > cue.startMs) {
        endMs = candidate.startMs;
        break;
      }
    }
    cue.endMs = endMs;
  }

  // Collapse rolling windows and exact duplicates that share a time window.
  const collapsed: WorkingCue[] = [];
  for (const cue of prepared) {
    const previous = collapsed[collapsed.length - 1];
    if (previous && isRollingExtension(previous, cue)) {
      if (cue.text.length > previous.text.length) previous.text = cue.text;
      previous.endMs = Math.max(previous.endMs, cue.endMs);
      continue;
    }
    collapsed.push({ ...cue });
    if (collapsed.length >= maxCues) break;
  }

  return collapsed.map((cue, index) => ({
    id: `c${cue.startMs}-${index}`,
    startMs: cue.startMs,
    endMs: Math.max(cue.endMs, cue.startMs + 1),
    text: cue.text,
  }));
}
