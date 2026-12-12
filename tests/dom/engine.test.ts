/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from 'vitest';
import { CaptionEngine, type EngineStatusUpdate, type FrameScheduler } from '@/src/captions/engine';
import type {
  ActiveFrame,
  CaptionProvider,
  CaptionTrack,
  PublicSettings,
  TrackCatalog,
  TrackDescriptor,
} from '@/src/core/types';
import { AppError } from '@/src/core/errors';

class FakeVideo extends EventTarget {
  currentTime = 0;
  paused = true;
  ended = false;
  play() {
    this.paused = false;
    this.dispatchEvent(new Event('play'));
  }
  pause() {
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
  seek(timeMs: number) {
    this.currentTime = timeMs / 1000;
    this.dispatchEvent(new Event('seeking'));
    this.dispatchEvent(new Event('seeked'));
  }
}

class ManualScheduler implements FrameScheduler {
  private callbacks = new Map<number, () => void>();
  private next = 1;
  request(callback: () => void): number {
    const handle = this.next++;
    this.callbacks.set(handle, callback);
    return handle;
  }
  cancel(handle: number): void {
    this.callbacks.delete(handle);
  }
  step(times = 1): void {
    for (let i = 0; i < times; i += 1) {
      const pending = [...this.callbacks.values()];
      this.callbacks.clear();
      for (const callback of pending) callback();
    }
  }
}

const settings = (over: Partial<PublicSettings> = {}): PublicSettings => ({
  schemaVersion: 1,
  enabled: true,
  layout: 'native',
  subtitleMode: 'dual',
  sourceLanguage: 'auto',
  targetLanguage: 'id',
  autoPauseOnLookup: true,
  autoResumeAfterLookup: false,
  hideNative: true,
  primaryFontPx: 24,
  secondaryFontPx: 18,
  primaryColor: '#ffffff',
  secondaryColor: '#ffe082',
  backgroundOpacity: 0.7,
  position: { x: 0.5, y: 1 },
  followTranscript: true,
  highlightSaved: false,
  ...over,
});

const track = (id: string, language: string, texts: [number, number, string][]): CaptionTrack => ({
  videoId: 'aaaaaaaaaaa',
  descriptor: { id, language, label: language, kind: 'manual', translatable: true },
  cues: texts.map(([startMs, endMs, text], index) => ({ id: `${id}-${index}`, startMs, endMs, text })),
});

const catalogFor = (videoId: string): TrackCatalog => ({
  videoId,
  tracks: [{ id: 'src', language: 'en', label: 'English', kind: 'manual', translatable: true }],
  translationLanguages: ['id'],
});

function mockProvider(overrides: Partial<CaptionProvider> = {}): CaptionProvider & { loads: string[]; discovers: string[] } {
  const loads: string[] = [];
  const discovers: string[] = [];
  return {
    loads,
    discovers,
    async discover(videoId: string) {
      discovers.push(videoId);
      return catalogFor(videoId);
    },
    async load(_videoId: string, descriptor: TrackDescriptor) {
      loads.push(descriptor.id);
      if (descriptor.kind === 'youtube-translation') {
        return track('tgt', 'id', [
          [0, 1000, 'Terjemahan'],
          [2000, 3000, 'kedua'],
        ]);
      }
      return track('src', 'en', [
        [0, 1000, 'Hello'],
        [1000, 2000, 'world'],
      ]);
    },
    dispose() {},
    ...overrides,
  } as CaptionProvider & { loads: string[]; discovers: string[] };
}

function collect() {
  const statuses: EngineStatusUpdate[] = [];
  const frames: ActiveFrame[] = [];
  return {
    statuses,
    frames,
    callbacks: {
      onStatus: (update: EngineStatusUpdate) => statuses.push(update),
      onFrame: (frame: ActiveFrame) => frames.push(frame),
    },
  };
}

describe('CaptionEngine', () => {
  it('renders original and translated cues at media time and keeps empty gaps blank', async () => {
    const video = new FakeVideo();
    const { callbacks, statuses, frames } = collect();
    const engine = new CaptionEngine(mockProvider(), callbacks, { scheduler: new ManualScheduler(), discoveryRetryDelaysMs: [0] });
    await engine.start({ videoId: 'aaaaaaaaaaa', video: video as unknown as HTMLVideoElement }, settings());

    expect(statuses.at(-1)?.status).toBe('ready-dual');

    video.seek(500);
    expect(frames.at(-1)?.original.map((cue) => cue.text)).toEqual(['Hello']);
    expect(frames.at(-1)?.translated.map((cue) => cue.text)).toEqual(['Terjemahan']);

    video.seek(1500);
    expect(frames.at(-1)?.original.map((cue) => cue.text)).toEqual(['world']);
    expect(frames.at(-1)?.translated).toEqual([]);

    video.seek(2500);
    expect(frames.at(-1)?.original).toEqual([]);
    expect(frames.at(-1)?.translated.map((cue) => cue.text)).toEqual(['kedua']);
    engine.destroy();
  });

  it('degrades to ready-original when the target track fails', async () => {
    const video = new FakeVideo();
    const { callbacks, statuses } = collect();
    const provider = mockProvider({
      async load(_videoId, descriptor) {
        if (descriptor.kind === 'youtube-translation') throw new AppError('EMPTY_RESPONSE', 'empty');
        return track('src', 'en', [[0, 1000, 'Hello']]);
      },
    });
    const engine = new CaptionEngine(provider, callbacks, { scheduler: new ManualScheduler(), discoveryRetryDelaysMs: [0] });
    await engine.start({ videoId: 'aaaaaaaaaaa', video: video as unknown as HTMLVideoElement }, settings());
    expect(engine.status).toBe('translation-unavailable');
    expect(statuses.at(-1)?.notice).toMatch(/original only/u);
    engine.destroy();
  });

  it('retries an empty catalog before concluding there are no captions', async () => {
    const video = new FakeVideo();
    const { callbacks, statuses, frames } = collect();
    let attempts = 0;
    const provider = mockProvider({
      async discover(videoId) {
        attempts += 1;
        if (attempts < 3) return { videoId, tracks: [], translationLanguages: [] };
        return catalogFor(videoId);
      },
    });
    const engine = new CaptionEngine(provider, callbacks, {
      scheduler: new ManualScheduler(),
      discoveryRetryDelaysMs: [0, 1, 2],
    });
    await engine.start({ videoId: 'aaaaaaaaaaa', video: video as unknown as HTMLVideoElement }, settings());
    expect(attempts).toBe(3);
    expect(engine.status).toBe('ready-dual');
    video.seek(500);
    expect(frames.at(-1)?.original.map((cue) => cue.text)).toEqual(['Hello']);
    expect(statuses.some((update) => update.status === 'no-captions')).toBe(false);
    engine.destroy();
  });

  it('retry() re-discovers after a no-captions state', async () => {
    const video = new FakeVideo();
    const { callbacks } = collect();
    let ready = false;
    const provider = mockProvider({
      async discover(videoId) {
        return ready ? catalogFor(videoId) : { videoId, tracks: [], translationLanguages: [] };
      },
    });
    const engine = new CaptionEngine(provider, callbacks, {
      scheduler: new ManualScheduler(),
      discoveryRetryDelaysMs: [0],
    });
    await engine.start({ videoId: 'aaaaaaaaaaa', video: video as unknown as HTMLVideoElement }, settings());
    expect(engine.status).toBe('no-captions');

    ready = true;
    await engine.retry();
    expect(engine.status).toBe('ready-dual');
    video.seek(400);
    expect(engine.tracks.selection?.source?.id).toBe('src');
    engine.destroy();
  });

  it('reports no-captions when the catalog is empty', async () => {
    const video = new FakeVideo();
    const { callbacks, statuses } = collect();
    const provider = mockProvider({
      async discover(videoId) {
        return { videoId, tracks: [], translationLanguages: [] };
      },
    });
    const engine = new CaptionEngine(provider, callbacks, { scheduler: new ManualScheduler(), discoveryRetryDelaysMs: [0] });
    await engine.start({ videoId: 'aaaaaaaaaaa', video: video as unknown as HTMLVideoElement }, settings());
    expect(engine.status).toBe('no-captions');
    expect(statuses.at(-1)?.status).toBe('no-captions');
    engine.destroy();
  });

  it('never renders a stale response from a previous video', async () => {
    const video = new FakeVideo();
    const { callbacks, frames, statuses } = collect();
    const slow: { resolve: ((value: TrackCatalog) => void) | null } = { resolve: null };
    const provider = mockProvider({
      discover(videoId) {
        if (videoId === 'aaaaaaaaaaa') {
          return new Promise<TrackCatalog>((resolve) => {
            slow.resolve = resolve;
          });
        }
        return Promise.resolve(catalogFor(videoId));
      },
      async load(videoId) {
        return { ...track('src', 'en', [[0, 5000, videoId.slice(0, 4)]]), videoId };
      },
    });
    const engine = new CaptionEngine(provider, callbacks, { scheduler: new ManualScheduler(), discoveryRetryDelaysMs: [0] });
    const first = engine.start({ videoId: 'aaaaaaaaaaa', video: video as unknown as HTMLVideoElement }, settings());
    await engine.start({ videoId: 'bbbbbbbbbbb', video: video as unknown as HTMLVideoElement }, settings());
    slow.resolve?.(catalogFor('aaaaaaaaaaa'));
    await first;

    video.seek(100);
    expect(frames.at(-1)?.videoId).toBe('bbbbbbbbbbb');
    expect(frames.some((frame) => frame.videoId === 'aaaaaaaaaaa')).toBe(false);
    expect(statuses.filter((update) => update.status === 'ready-dual')).toHaveLength(1);
    engine.destroy();
  });

  it('does not refetch tracks on seek or mode switch', async () => {
    const video = new FakeVideo();
    const { callbacks } = collect();
    const provider = mockProvider();
    const engine = new CaptionEngine(provider, callbacks, { scheduler: new ManualScheduler(), discoveryRetryDelaysMs: [0] });
    await engine.start({ videoId: 'aaaaaaaaaaa', video: video as unknown as HTMLVideoElement }, settings());
    video.seek(100);
    video.seek(900);
    expect(provider.loads).toEqual(['src', 'aaaaaaaaaaa:src:id']);

    await engine.applySettings(settings({ subtitleMode: 'translated' }));
    expect(provider.loads).toEqual(['src', 'aaaaaaaaaaa:src:id']);
    expect(engine.status).toBe('ready-dual');
    engine.destroy();
  });

  it('loads no target track in original mode', async () => {
    const video = new FakeVideo();
    const { callbacks, frames } = collect();
    const provider = mockProvider();
    const engine = new CaptionEngine(provider, callbacks, { scheduler: new ManualScheduler(), discoveryRetryDelaysMs: [0] });
    await engine.start(
      { videoId: 'aaaaaaaaaaa', video: video as unknown as HTMLVideoElement },
      settings({ subtitleMode: 'original' }),
    );
    expect(provider.loads).toEqual(['src']);
    video.seek(500);
    expect(frames.at(-1)?.translated).toEqual([]);
    expect(engine.status).toBe('ready-original');
    engine.destroy();
  });

  it('refreshes immediately on pause and stops the loop', async () => {
    const video = new FakeVideo();
    const { callbacks, frames } = collect();
    const scheduler = new ManualScheduler();
    const engine = new CaptionEngine(mockProvider(), callbacks, { scheduler });
    await engine.start({ videoId: 'aaaaaaaaaaa', video: video as unknown as HTMLVideoElement }, settings());

    video.play();
    video.currentTime = 0.4;
    scheduler.step(3);
    const count = frames.length;
    video.pause();
    expect(frames.length).toBeGreaterThanOrEqual(count);
    const afterPause = frames.length;
    scheduler.step(5);
    expect(frames.length).toBe(afterPause);
    engine.destroy();
  });

  it('emits a frame only when cue ids change while playing', async () => {
    const video = new FakeVideo();
    const { callbacks, frames } = collect();
    const scheduler = new ManualScheduler();
    let clock = 0;
    const engine = new CaptionEngine(mockProvider(), callbacks, { scheduler, now: () => clock });
    await engine.start({ videoId: 'aaaaaaaaaaa', video: video as unknown as HTMLVideoElement }, settings());
    video.play();
    const baseline = frames.length;
    clock += 500;
    video.currentTime = 1.2; // cue boundary crossed
    scheduler.step(1);
    expect(frames.length).toBe(baseline + 1);
    clock += 500;
    video.currentTime = 1.6; // same cue ids: no re-render
    scheduler.step(1);
    expect(frames.length).toBe(baseline + 1);
    engine.destroy();
  });

  it('suspends rendering during ads and resumes on the same tracks', async () => {
    const video = new FakeVideo();
    const { callbacks, frames, statuses } = collect();
    const scheduler = new ManualScheduler();
    const engine = new CaptionEngine(mockProvider(), callbacks, { scheduler });
    await engine.start({ videoId: 'aaaaaaaaaaa', video: video as unknown as HTMLVideoElement }, settings());
    video.play();
    engine.suspend();
    expect(statuses.at(-1)?.status).toBe('ad-suspended');
    expect(frames.at(-1)?.original).toEqual([]);
    const during = frames.length;
    scheduler.step(3);
    expect(frames.length).toBe(during);

    engine.resume();
    expect(engine.status).toBe('ready-dual');
    scheduler.step(3);
    expect(frames.length).toBeGreaterThan(during);
    engine.destroy();
  });

  it('tears down listeners so a stopped engine cannot render', async () => {
    const video = new FakeVideo();
    const { callbacks, frames } = collect();
    const scheduler = new ManualScheduler();
    const engine = new CaptionEngine(mockProvider(), callbacks, { scheduler });
    await engine.start({ videoId: 'aaaaaaaaaaa', video: video as unknown as HTMLVideoElement }, settings());
    engine.stop();
    const before = frames.length;
    video.seek(500);
    scheduler.step(2);
    expect(frames.length).toBe(before);
    expect(engine.status).toBe('idle');
  });

  it('maps network failures to an error status without a frame', async () => {
    const video = new FakeVideo();
    const { callbacks, statuses, frames } = collect();
    const provider = mockProvider({
      async discover() {
        throw new AppError('NETWORK', 'offline');
      },
    });
    const engine = new CaptionEngine(provider, callbacks, { scheduler: new ManualScheduler(), discoveryRetryDelaysMs: [0] });
    await engine.start({ videoId: 'aaaaaaaaaaa', video: video as unknown as HTMLVideoElement }, settings());
    expect(statuses.at(-1)).toMatchObject({ status: 'error', notice: 'offline' });
    expect(frames).toEqual([]);
    expect(vi.isMockFunction(provider.discover)).toBe(false);
    engine.destroy();
  });
});
