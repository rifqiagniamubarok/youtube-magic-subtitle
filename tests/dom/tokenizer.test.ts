/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { supportsWordSegmentation, tokenize, wordAt } from '@/src/ui/tokenizer';

const words = (text: string, locale = 'en') => tokenize(text, locale).filter((token) => token.isWord).map((token) => token.text);

describe('tokenize', () => {
  it('reconstructs the input exactly', () => {
    const samples = [
      'Hello, world!',
      '  leading and trailing  ',
      'Multiple\nlines\tand tabs',
      '日本語のテキスト。',
      'مرحبا بالعالم',
      'emoji 👩‍👩‍👧 then text',
      'naïve café résumé',
      '',
    ];
    for (const sample of samples) {
      expect(tokenize(sample, 'en').map((token) => token.text).join('')).toBe(sample);
    }
  });

  it('treats English words as words and punctuation/space as not', () => {
    const tokens = tokenize('Hello, world!', 'en');
    expect(tokens.filter((token) => token.isWord).map((token) => token.text)).toEqual(['Hello', 'world']);
    expect(tokens.filter((token) => !token.isWord).map((token) => token.text).join('')).toBe(', !');
  });

  it('keeps contractions and hyphenated words cohesive where the segmenter does', () => {
    expect(words("don't", 'en')).toEqual(["don't"]);
    expect(words('well-known', 'en').length).toBeGreaterThanOrEqual(1);
  });

  it('segments CJK without spaces', () => {
    expect(words('日本語のテキスト', 'ja').length).toBeGreaterThan(1);
  });

  it('does not turn spaces or punctuation into word targets', () => {
    for (const token of tokenize('  ...  ', 'en')) expect(token.isWord).toBe(false);
  });

  it('does not create word targets from emoji', () => {
    expect(words('👍👍', 'en')).toEqual([]);
  });

  it('preserves accented and mixed-script words', () => {
    expect(words('café naïve', 'fr')).toEqual(['café', 'naïve']);
  });
});

describe('wordAt', () => {
  it('finds the word under an offset', () => {
    const text = 'Hello, world!';
    expect(wordAt(text, 0, 'en')).toEqual({ start: 0, end: 5, text: 'Hello' });
    expect(wordAt(text, 7, 'en')).toEqual({ start: 7, end: 12, text: 'world' });
  });

  it('returns null for punctuation and spaces', () => {
    expect(wordAt('Hello, world!', 5, 'en')).toBeNull();
    expect(wordAt('Hello, world!', 6, 'en')).toBeNull();
    expect(wordAt('Hello', 99, 'en')).toBeNull();
  });
});

describe('supportsWordSegmentation', () => {
  it('reports availability without throwing for odd locales', () => {
    expect(typeof supportsWordSegmentation('en')).toBe('boolean');
    expect(typeof supportsWordSegmentation('not-a-locale!!')).toBe('boolean');
  });
});
