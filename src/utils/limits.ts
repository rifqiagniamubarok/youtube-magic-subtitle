/** Engineering limits and small pure helpers. */

export const LIMITS = {
  /** Raw caption response bytes per track. */
  maxRawBytes: 8 * 1024 * 1024,
  maxCuesPerTrack: 50_000,
  maxCueChars: 2_000,
  requestTimeoutMs: 10_000,
  cueCacheMaxTracks: 4,
  cueCacheMaxBytes: 8 * 1024 * 1024,

  selectionMin: 1,
  selectionMax: 200,
  contextMax: 800,
  titleMax: 200,
  translationMax: 300,
  explanationMax: 800,
  listMaxItems: 12,
  listItemMax: 80,
  occurrencesMax: 50,
  entriesMax: 10_000,
  entriesWarn: 8_000,

  lookupCacheMaxRecords: 500,
  lookupCacheMaxBytes: 5 * 1024 * 1024,
  lookupCacheTtlMs: 30 * 24 * 60 * 60 * 1000,

  fontMinPx: 12,
  fontMaxPx: 48,

  /** Used when the final cue lacks an end time. */
  finalCueFallbackMs: 2_000,
} as const;

/** Unicode code point length (surrogate pairs count once). */
export function codePointLength(text: string): number {
  return [...text].length;
}

export function truncateCodePoints(text: string, max: number): string {
  const points = [...text];
  return points.length <= max ? text : points.slice(0, max).join('');
}

/** Collapses all whitespace runs (including newlines) into single spaces and trims. */
export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** Collapses spaces/tabs per line while preserving meaningful line breaks. */
export function normalizeLines(text: string): string {
  return text
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map((line) => line.replace(/[^\S\n]+/gu, ' ').trim())
    .filter((line, index, all) => line.length > 0 || (index > 0 && index < all.length - 1))
    .join('\n')
    .trim();
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function isFiniteMs(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isWithinSelectionBounds(text: string): boolean {
  const length = codePointLength(text);
  return length >= LIMITS.selectionMin && length <= LIMITS.selectionMax;
}
