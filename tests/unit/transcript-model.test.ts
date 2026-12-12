import { describe, expect, it } from 'vitest';
import type { Cue } from '@/src/core/types';
import {
  activeRowIndex,
  buildTranscriptRows,
  filterRows,
  formatTimestamp,
} from '@/src/ui/transcript-model';

const cue = (id: string, startMs: number, endMs: number, text = id): Cue => ({ id, startMs, endMs, text });

describe('buildTranscriptRows', () => {
  it('creates rows from the original track in time order', () => {
    const rows = buildTranscriptRows([cue('b', 2000, 3000), cue('a', 0, 1000)], []);
    expect(rows.map((row) => row.cue.id)).toEqual(['a', 'b']);
  });

  it('attaches a translated cue to the row it overlaps most', () => {
    const original = [cue('a', 0, 1000), cue('b', 1000, 2000), cue('c', 2000, 3000)];
    const translated = [cue('t', 800, 2200)];
    const rows = buildTranscriptRows(original, translated);
    expect(rows[0]?.translations).toHaveLength(0);
    expect(rows[1]?.translations.map((t) => t.id)).toEqual(['t']);
    expect(rows[2]?.translations).toHaveLength(0);
  });

  it('does not align by row count when segmentations differ', () => {
    const original = [cue('a', 0, 1000), cue('b', 1000, 2000)];
    const translated = [cue('t1', 0, 1500), cue('t2', 1500, 2000), cue('t3', 2000, 2500)];
    const rows = buildTranscriptRows(original, translated);
    expect(rows[0]?.translations.map((t) => t.id)).toEqual(['t1']);
    expect(rows[1]?.translations.map((t) => t.id)).toEqual(['t2']);
  });

  it('attaches ties to the earliest row deterministically', () => {
    const original = [cue('a', 0, 1000), cue('b', 1000, 2000)];
    const translated = [cue('t', 500, 1500)];
    const rows = buildTranscriptRows(original, translated);
    expect(rows[0]?.translations.map((t) => t.id)).toEqual(['t']);
    expect(rows[1]?.translations).toHaveLength(0);
  });

  it('leaves translations unattached when they overlap nothing', () => {
    const rows = buildTranscriptRows([cue('a', 0, 1000)], [cue('t', 5000, 6000)]);
    expect(rows[0]?.translations).toHaveLength(0);
  });

  it('handles empty inputs', () => {
    expect(buildTranscriptRows([], [])).toEqual([]);
    expect(buildTranscriptRows([], [cue('t', 0, 1)])).toEqual([]);
  });
});

describe('activeRowIndex', () => {
  const rows = buildTranscriptRows([cue('a', 0, 1000), cue('b', 1000, 2000)], []);

  it('uses half-open media time', () => {
    expect(activeRowIndex(rows, 0)).toBe(0);
    expect(activeRowIndex(rows, 999)).toBe(0);
    expect(activeRowIndex(rows, 1000)).toBe(1);
    expect(activeRowIndex(rows, 2000)).toBe(-1);
    expect(activeRowIndex(rows, Number.NaN)).toBe(-1);
  });
});

describe('filterRows', () => {
  const rows = buildTranscriptRows([cue('a', 0, 1000, 'Learning requires consistency')], [cue('t', 0, 1000, 'Belajar')]);

  it('matches original and translated text', () => {
    expect(filterRows(rows, 'consistency')).toHaveLength(1);
    expect(filterRows(rows, 'belajar')).toHaveLength(1);
    expect(filterRows(rows, 'absent')).toHaveLength(0);
    expect(filterRows(rows, '   ')).toHaveLength(1);
  });
});

describe('formatTimestamp', () => {
  it('formats minutes and hours', () => {
    expect(formatTimestamp(0)).toBe('0:00');
    expect(formatTimestamp(65_000)).toBe('1:05');
    expect(formatTimestamp(3_725_000)).toBe('1:02:05');
  });
});
