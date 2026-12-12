/**
 * Unicode word segmentation. Tokens always reconstruct the input
 * exactly; only `isWordLike` segments become clickable words.
 */

export interface Token {
  text: string;
  isWord: boolean;
}

interface SegmenterLike {
  segment(input: string): Iterable<{ segment: string; isWordLike?: boolean }>;
}

function createSegmenter(locale: string): SegmenterLike | null {
  const Segmenter = (Intl as unknown as { Segmenter?: new (locale?: string, options?: { granularity: string }) => SegmenterLike })
    .Segmenter;
  if (typeof Segmenter !== 'function') return null;
  try {
    return new Segmenter(locale || undefined, { granularity: 'word' });
  } catch {
    return null;
  }
}

/** Fallback: whitespace-separated runs; punctuation stays glued to its run. */
function fallbackTokens(text: string): Token[] {
  const tokens: Token[] = [];
  for (const part of text.split(/(\s+)/u)) {
    if (part === '') continue;
    tokens.push({ text: part, isWord: !/^\s+$/u.test(part) });
  }
  return tokens;
}

/** Splits caption text into word and non-word tokens without changing the text. */
export function tokenize(text: string, locale = ''): Token[] {
  if (text === '') return [];
  const segmenter = createSegmenter(locale);
  if (!segmenter) return fallbackTokens(text);

  const tokens: Token[] = [];
  for (const segment of segmenter.segment(text)) {
    if (segment.segment === '') continue;
    tokens.push({ text: segment.segment, isWord: segment.isWordLike === true });
  }
  return tokens.length > 0 ? tokens : fallbackTokens(text);
}

export interface WordRange {
  start: number;
  end: number;
  text: string;
}

/** Locates the word-like token containing a character offset. */
export function wordAt(text: string, offset: number, locale = ''): WordRange | null {
  let cursor = 0;
  for (const token of tokenize(text, locale)) {
    const start = cursor;
    const end = cursor + token.text.length;
    if (offset >= start && offset < end) {
      return token.isWord ? { start, end, text: token.text } : null;
    }
    cursor = end;
  }
  return null;
}

/** True when the segmenter can produce word-like tokens for this locale. */
export function supportsWordSegmentation(locale = ''): boolean {
  return createSegmenter(locale) !== null;
}
