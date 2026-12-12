import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ParseFailure, parseJson3 } from '@/src/captions/json3';
import { normalizeCues } from '@/src/captions/normalize';
import { LIMITS } from '@/src/utils/limits';

const fixture = (name: string) => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');

describe('parseJson3', () => {
  it('parses real-shaped events and skips window-only events', () => {
    const parsed = parseJson3(fixture('json3-basic.json'));
    expect(parsed.wireMagic).toBe('pb3');
    expect(parsed.cues).toHaveLength(4);
    expect(parsed.skipped).toBe(1);
    expect(parsed.cues[0]).toEqual({ startMs: 0, durationMs: 2000, text: 'Learning requires consistency.' });
  });

  it('keeps Unicode and multi-line text intact', () => {
    const parsed = parseJson3(fixture('json3-basic.json'));
    expect(parsed.cues[1]?.text).toContain('Belajar membutuhkan\nkonsistensi.');
    expect(parsed.cues[2]?.text).toBe('日本語のテキスト 👩‍👩‍👧');
  });

  it('returns no cues for a track without text events', () => {
    expect(parseJson3(fixture('json3-empty.json')).cues).toEqual([]);
  });

  it('rejects empty, non-JSON, non-object and event-less payloads', () => {
    expect(() => parseJson3('')).toThrow(ParseFailure);
    expect(() => parseJson3('not json')).toThrow(ParseFailure);
    expect(() => parseJson3('42')).toThrow(ParseFailure);
    expect(() => parseJson3('{}')).toThrow(ParseFailure);
  });

  it('rejects an oversized raw body', () => {
    expect(() => parseJson3('x'.repeat(LIMITS.maxRawBytes + 1))).toThrow(/size limit/u);
  });

  it('strips control characters but keeps punctuation and emoji', () => {
    const parsed = parseJson3(
      JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 100, segs: [{ utf8: 'a\u0000b\u200Bc!' }] }] }),
    );
    expect(parsed.cues[0]?.text).toBe('abc!');
  });

  it('skips events with non-finite or negative start times', () => {
    const parsed = parseJson3(
      JSON.stringify({
        events: [
          { tStartMs: -1, segs: [{ utf8: 'x' }] },
          { tStartMs: 'abc', segs: [{ utf8: 'y' }] },
          { tStartMs: 5, dDurationMs: 10, segs: [{ utf8: 'z' }] },
        ],
      }),
    );
    expect(parsed.cues.map((cue) => cue.text)).toEqual(['z']);
    expect(parsed.skipped).toBe(2);
  });

  it('marks aAppend events', () => {
    const parsed = parseJson3(fixture('json3-rolling.json'));
    expect(parsed.cues.at(-1)?.append).toBe(true);
  });
});

describe('normalizeCues', () => {
  it('sorts, assigns stable ids and half-open bounds', () => {
    const cues = normalizeCues([
      { startMs: 2000, durationMs: 1000, text: 'b' },
      { startMs: 0, durationMs: 1000, text: 'a' },
    ]);
    expect(cues.map((cue) => cue.text)).toEqual(['a', 'b']);
    expect(cues[0]).toMatchObject({ startMs: 0, endMs: 1000, id: 'c0-0' });
    expect(cues[1]).toMatchObject({ startMs: 2000, endMs: 3000, id: 'c2000-1' });
  });

  it('infers a missing duration from the next later start', () => {
    const cues = normalizeCues([
      { startMs: 0, text: 'a' },
      { startMs: 1200, durationMs: 500, text: 'b' },
    ]);
    expect(cues[0]).toMatchObject({ startMs: 0, endMs: 1200 });
  });

  it('uses the bounded fallback for the final cue', () => {
    const cues = normalizeCues([{ startMs: 1000, text: 'last' }], { finalCueFallbackMs: 1500 });
    expect(cues[0]).toMatchObject({ startMs: 1000, endMs: 2500 });
  });

  it('rejects malformed durations instead of stretching them', () => {
    const cues = normalizeCues([
      { startMs: 0, durationMs: -500, text: 'a' },
      { startMs: 800, durationMs: 200, text: 'b' },
    ]);
    expect(cues[0]).toMatchObject({ endMs: 800 });
  });

  it('collapses rolling windows and append events', () => {
    const cues = normalizeCues(
      parseJson3(fixture('json3-rolling.json')).cues.map((cue) => cue),
    );
    expect(cues.map((cue) => cue.text)).toEqual(['we are learning', 'no', 'no and then']);
    expect(cues[0]?.endMs).toBe(3500);
  });

  it('preserves genuinely repeated speech that is not a rolling window', () => {
    const cues = normalizeCues([
      { startMs: 0, durationMs: 1000, text: 'no' },
      { startMs: 1000, durationMs: 1000, text: 'no' },
    ]);
    // Contiguous identical windows are a rolling artifact.
    expect(cues).toHaveLength(1);

    const gapped = normalizeCues([
      { startMs: 0, durationMs: 800, text: 'no' },
      { startMs: 1500, durationMs: 800, text: 'no' },
    ]);
    expect(gapped).toHaveLength(2);
  });

  it('drops empty and whitespace-only cues', () => {
    expect(
      normalizeCues([
        { startMs: 0, durationMs: 100, text: '   ' },
        { startMs: 200, durationMs: 100, text: '\n\n' },
      ]),
    ).toEqual([]);
  });

  it('bounds cue length and count', () => {
    const cues = normalizeCues([{ startMs: 0, durationMs: 10, text: 'x'.repeat(50) }], { maxCueChars: 10 });
    expect(cues[0]?.text).toHaveLength(10);

    const many = Array.from({ length: 20 }, (_, index) => ({ startMs: index * 10, durationMs: 5, text: `t${index}` }));
    expect(normalizeCues(many, { maxCues: 5 })).toHaveLength(5);
  });

  it('keeps every end after its start', () => {
    const cues = normalizeCues([{ startMs: 100, durationMs: 0, text: 'a' }]);
    expect(cues[0]!.endMs).toBeGreaterThan(cues[0]!.startMs);
  });
});
