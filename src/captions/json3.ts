/**
 * JSON3 caption parser (the `fmt=json3` payload the YouTube player uses).
 * Parsing only: no sorting, no duration inference, no dedupe (see normalize.ts).
 */
import { LIMITS } from '@/src/utils/limits';

export interface RawCue {
  startMs: number;
  /** May be missing or invalid; normalization infers it. */
  durationMs?: number;
  text: string;
  /** Rolling/append event: text continues the previous cue. */
  append?: boolean;
}

export interface ParsedCaptions {
  wireMagic?: string;
  cues: RawCue[];
  /** Events skipped because they carried no text (window/style definitions). */
  skipped: number;
}

export class ParseFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ParseFailure';
  }
}

interface Json3Seg {
  utf8?: unknown;
}

interface Json3Event {
  tStartMs?: unknown;
  dDurationMs?: unknown;
  aAppend?: unknown;
  segs?: unknown;
}

/** Removes C0/C1 control characters except tab and newline. */
function cleanText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu, '').replace(/\u200B/gu, '');
}

function segText(segs: unknown): string {
  if (!Array.isArray(segs)) return '';
  let text = '';
  for (const seg of segs as Json3Seg[]) {
    if (seg && typeof seg.utf8 === 'string') text += seg.utf8;
  }
  return cleanText(text);
}

/**
 * Parses a json3 body. Throws ParseFailure for unusable input so callers can map
 * it to the PARSE_ERROR code; individual bad events are skipped.
 */
export function parseJson3(raw: string): ParsedCaptions {
  if (typeof raw !== 'string' || raw.trim() === '') throw new ParseFailure('Empty caption response');
  if (raw.length > LIMITS.maxRawBytes) throw new ParseFailure('Caption response exceeds size limit');

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new ParseFailure('Caption response is not valid JSON');
  }
  if (typeof body !== 'object' || body === null) throw new ParseFailure('Caption response is not an object');

  const record = body as { wireMagic?: unknown; events?: unknown };
  if (!Array.isArray(record.events)) throw new ParseFailure('Caption response has no events');

  const cues: RawCue[] = [];
  let skipped = 0;

  for (const event of record.events as Json3Event[]) {
    const startMs = Number(event?.tStartMs);
    const text = segText(event?.segs);
    if (!Number.isFinite(startMs) || startMs < 0 || startMs > Number.MAX_SAFE_INTEGER) {
      skipped += 1;
      continue;
    }
    if (text.trim() === '') {
      skipped += 1;
      continue;
    }
    if (cues.length >= LIMITS.maxCuesPerTrack) throw new ParseFailure('Caption track exceeds cue limit');

    const rawDuration = event?.dDurationMs;
    const duration = typeof rawDuration === 'number' && Number.isFinite(rawDuration) ? rawDuration : undefined;
    cues.push({
      startMs: Math.round(startMs),
      ...(duration === undefined ? {} : { durationMs: Math.round(duration) }),
      text,
      ...(event?.aAppend === 1 || event?.aAppend === true ? { append: true } : {}),
    });
  }

  return {
    ...(typeof record.wireMagic === 'string' ? { wireMagic: record.wireMagic } : {}),
    cues,
    skipped,
  };
}
