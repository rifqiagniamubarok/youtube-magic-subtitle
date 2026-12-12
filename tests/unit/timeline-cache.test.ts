import { describe, expect, it } from 'vitest';
import { CaptionCache, trackCacheKey } from '@/src/captions/cache';
import { Timeline } from '@/src/captions/timeline';
import type { Cue, TrackDescriptor } from '@/src/core/types';

const cue = (id: string, startMs: number, endMs: number, text = id): Cue => ({ id, startMs, endMs, text });

const descriptor = (over: Partial<TrackDescriptor> = {}): TrackDescriptor => ({
  id: 't1',
  language: 'en',
  label: 'English',
  kind: 'manual',
  translatable: true,
  ...over,
});

describe('Timeline', () => {
  const timeline = new Timeline([
    cue('a', 1000, 3000, 'A'),
    cue('b', 500, 2000, 'B'),
    cue('c', 4000, 5000, 'C'),
  ]);

  it('uses half-open intervals at exact boundaries', () => {
    expect(timeline.activeAt(499).map((c) => c.id)).toEqual([]);
    expect(timeline.activeAt(500).map((c) => c.id)).toEqual(['b']);
    expect(timeline.activeAt(1000).map((c) => c.id)).toEqual(['b', 'a']);
    expect(timeline.activeAt(2999).map((c) => c.id)).toEqual(['a']);
    expect(timeline.activeAt(3000).map((c) => c.id)).toEqual([]);
    expect(timeline.activeAt(4000).map((c) => c.id)).toEqual(['c']);
    expect(timeline.activeAt(5000)).toEqual([]);
  });

  it('returns overlapping cues from independent tracks', () => {
    expect(timeline.activeAt(1500).map((c) => c.id)).toEqual(['b', 'a']);
  });

  it('returns nothing during silence and for invalid time', () => {
    expect(timeline.activeAt(3500)).toEqual([]);
    expect(timeline.activeAt(Number.NaN)).toEqual([]);
    expect(new Timeline([]).activeAt(0)).toEqual([]);
  });

  it('handles seeking backwards', () => {
    expect(timeline.activeAt(4200).map((c) => c.id)).toEqual(['c']);
    expect(timeline.activeAt(1200).map((c) => c.id)).toEqual(['b', 'a']);
  });

  it('looks up 10k cues within the advisory budget', () => {
    const cues = Array.from({ length: 10_000 }, (_, index) => cue(`k${index}`, index * 2000, index * 2000 + 1500));
    const big = new Timeline(cues);
    const started = performance.now();
    const samples: number[] = [];
    for (let i = 0; i < 2000; i += 1) {
      const t = (i * 9973) % 20_000_000;
      const before = performance.now();
      big.activeAt(t);
      samples.push(performance.now() - before);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.floor(samples.length * 0.95)] ?? 0;
    expect(big.activeAt(3_099_999).map((c) => c.id)).toEqual([]);
    expect(big.activeAt(2_100_000).map((c) => c.id)).toEqual(['k1050']);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(p95).toBeLessThan(2);
  });
});

describe('CaptionCache', () => {
  const track = (id: string) => ({
    videoId: 'v1',
    descriptor: descriptor({ id }),
    cues: [cue(`c-${id}`, 0, 1000, 'hello')],
  });

  it('keys tracks by video, track, kind, language and source', () => {
    expect(trackCacheKey('v1', descriptor())).toBe('v1|t1|manual|en|');
    expect(trackCacheKey('v1', descriptor({ id: 'x', kind: 'youtube-translation', sourceTrackId: 't1' }))).toBe(
      'v1|x|youtube-translation|en|t1',
    );
  });

  it('returns hits and evicts the oldest entry past the track limit', () => {
    const cache = new CaptionCache(2, 8 * 1024 * 1024);
    cache.set('a', track('a'));
    cache.set('b', track('b'));
    expect(cache.get('a')).toBeDefined();
    cache.set('c', track('c'));
    expect(cache.size).toBe(2);
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBeDefined();
    expect(cache.get('c')).toBeDefined();
  });

  it('never caches an individually oversized track', () => {
    const cache = new CaptionCache(4, 60);
    expect(cache.set('big', track('big'))).toBe(false);
    expect(cache.get('big')).toBeUndefined();
  });

  it('clears on session teardown', () => {
    const cache = new CaptionCache();
    cache.set('a', track('a'));
    cache.clear();
    expect(cache.get('a')).toBeUndefined();
    expect(cache.size).toBe(0);
  });
});
