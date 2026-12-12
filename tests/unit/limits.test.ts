import { describe, expect, it } from 'vitest';
import { AppError, fail, isAbortError, isErrorCode, isQuietCode, ok, serializeError } from '@/src/core/errors';
import {
  LIMITS,
  clamp,
  codePointLength,
  collapseWhitespace,
  isFiniteMs,
  isWithinSelectionBounds,
  normalizeLines,
  truncateCodePoints,
} from '@/src/utils/limits';

describe('limits', () => {
  it('counts code points, not UTF-16 units', () => {
    expect(codePointLength('ab')).toBe(2);
    expect(codePointLength('日本語')).toBe(3);
    expect(codePointLength('👩‍👩‍👧')).toBe(5); // ZWJ sequence: code points, not grapheme clusters
  });

  it('truncates by code points without splitting surrogate pairs', () => {
    expect(truncateCodePoints('👍👍👍', 2)).toBe('👍👍');
    expect(truncateCodePoints('abc', 10)).toBe('abc');
  });

  it('collapses whitespace and preserves line structure separately', () => {
    expect(collapseWhitespace('  a \n  b  ')).toBe('a b');
    expect(normalizeLines(' a \t b\r\n\n c ')).toBe('a b\n\nc');
  });

  it('clamps out-of-range numbers to the range start', () => {
    expect(clamp(5, 1, 3)).toBe(3);
    expect(clamp(0, 1, 3)).toBe(1);
    expect(clamp(Number.NaN, 1, 3)).toBe(1);
  });

  it('rejects non-finite media times', () => {
    expect(isFiniteMs(0)).toBe(true);
    expect(isFiniteMs(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isFiniteMs('12')).toBe(false);
    expect(isFiniteMs(Number.NaN)).toBe(false);
  });

  it('enforces selection bounds in code points', () => {
    expect(isWithinSelectionBounds('')).toBe(false);
    expect(isWithinSelectionBounds('a')).toBe(true);
    expect(isWithinSelectionBounds('a'.repeat(LIMITS.selectionMax))).toBe(true);
    expect(isWithinSelectionBounds('a'.repeat(LIMITS.selectionMax + 1))).toBe(false);
  });
});

describe('errors', () => {
  it('recognizes known codes only', () => {
    expect(isErrorCode('NO_CAPTIONS')).toBe(true);
    expect(isErrorCode('nope')).toBe(false);
    expect(isErrorCode(42)).toBe(false);
  });

  it('marks abort-shaped failures as quiet', () => {
    expect(isQuietCode('ABORTED')).toBe(true);
    expect(isQuietCode('STALE_SESSION')).toBe(true);
    expect(isQuietCode('NETWORK')).toBe(false);
  });

  it('serializes AppError, DOMException abort and unknown values', () => {
    expect(serializeError(new AppError('PERMISSION_DENIED', 'nope'))).toEqual({
      code: 'PERMISSION_DENIED',
      message: 'nope',
    });
    expect(serializeError(new DOMException('aborted', 'AbortError'))).toEqual({
      code: 'ABORTED',
      message: 'Request aborted',
    });
    expect(serializeError(new Error('boom'), 'NETWORK')).toEqual({ code: 'NETWORK', message: 'boom' });
    expect(isAbortError(new DOMException('x', 'AbortError'))).toBe(true);
    expect(isAbortError(new Error('x'))).toBe(false);
  });

  it('builds discriminated results', () => {
    expect(ok(1)).toEqual({ ok: true, data: 1 });
    expect(fail('QUOTA', 'full')).toEqual({ ok: false, error: { code: 'QUOTA', message: 'full' } });
  });
});
