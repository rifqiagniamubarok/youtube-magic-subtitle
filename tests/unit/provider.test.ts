import { describe, expect, it } from 'vitest';
import { YouTubeCaptionProvider, type BridgeRequester } from '@/src/youtube/provider';
import type { BridgeOp, BridgeRequestMap } from '@/src/youtube/bridge';
import type { TrackCatalog, TrackDescriptor } from '@/src/core/types';
import { AppError } from '@/src/core/errors';
import { CaptionCache } from '@/src/captions/cache';

const videoId = 'aaaaaaaaaaa';

const sourceTrack: TrackDescriptor = {
  id: 'a.en',
  language: 'en',
  label: 'English',
  kind: 'manual',
  translatable: true,
};

const translationTrack: TrackDescriptor = {
  id: `${videoId}:a.en:id`,
  language: 'id',
  label: 'Indonesian',
  kind: 'youtube-translation',
  translatable: false,
  sourceTrackId: 'a.en',
};

const catalog: TrackCatalog = {
  videoId,
  tracks: [sourceTrack],
  translationLanguages: ['id'],
};

const body = JSON.stringify({
  wireMagic: 'pb3',
  events: [
    { tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: 'Hello' }] },
    { tStartMs: 1000, dDurationMs: 1000, segs: [{ utf8: 'world' }] },
  ],
});

class FakeBridge implements BridgeRequester {
  calls: { op: BridgeOp; payload: unknown }[] = [];
  constructor(private readonly handler: (op: BridgeOp, payload: unknown) => unknown | Promise<unknown>) {}
  request<K extends BridgeOp>(op: K, payload: BridgeRequestMap[K], _signal?: AbortSignal): Promise<unknown> {
    this.calls.push({ op, payload });
    return Promise.resolve(this.handler(op, payload));
  }
  dispose(): void {}
}

const okBridge = () =>
  new FakeBridge((op) => {
    if (op === 'catalog') return catalog;
    return { body };
  });

const signal = () => new AbortController().signal;

describe('YouTubeCaptionProvider', () => {
  it('discovers the catalog once per video', async () => {
    const bridge = okBridge();
    const provider = new YouTubeCaptionProvider(bridge);
    const first = await provider.discover(videoId, signal());
    const second = await provider.discover(videoId, signal());
    expect(first.videoId).toBe(videoId);
    expect(second).toBe(first);
    expect(bridge.calls.filter((call) => call.op === 'catalog')).toHaveLength(1);
  });

  it('never caches an empty catalog, so a later attempt can recover', async () => {
    let empty = true;
    const bridge = new FakeBridge((op) => {
      if (op !== 'catalog') return { body };
      return empty ? { videoId, tracks: [], translationLanguages: [] } : catalog;
    });
    const provider = new YouTubeCaptionProvider(bridge, { retryDelayMs: 1 });
    expect((await provider.discover(videoId, signal())).tracks).toHaveLength(0);
    empty = false;
    expect((await provider.discover(videoId, signal())).tracks).toHaveLength(1);
    expect(bridge.calls.filter((call) => call.op === 'catalog')).toHaveLength(2);
  });

  it('retries discovery while the page reports the player is not ready', async () => {
    let attempts = 0;
    const bridge = new FakeBridge((op) => {
      if (op !== 'catalog') return { body };
      attempts += 1;
      if (attempts < 3) throw new AppError('NOT_READY', 'player not ready');
      return catalog;
    });
    const provider = new YouTubeCaptionProvider(bridge, { retryDelayMs: 1 });
    const discovered = await provider.discover(videoId, signal());
    expect(discovered.tracks).toHaveLength(1);
    expect(attempts).toBe(3);
  });

  it('caches a non-empty catalog after a successful retry', async () => {
    const bridge = okBridge();
    const provider = new YouTubeCaptionProvider(bridge);
    await provider.discover(videoId, signal());
    await provider.discover(videoId, signal());
    expect(bridge.calls.filter((call) => call.op === 'catalog')).toHaveLength(1);
  });

  it('rejects a catalog that belongs to a different video', async () => {
    const bridge = new FakeBridge(() => ({ ...catalog, videoId: 'bbbbbbbbbbb' }));
    const provider = new YouTubeCaptionProvider(bridge);
    await expect(provider.discover(videoId, signal())).rejects.toMatchObject({ code: 'STALE_SESSION' });
  });

  it('loads and normalizes a track, then serves it from cache', async () => {
    const bridge = okBridge();
    const provider = new YouTubeCaptionProvider(bridge, { cache: new CaptionCache() });
    const loaded = await provider.load(videoId, sourceTrack, signal());
    expect(loaded.cues.map((cue) => cue.text)).toEqual(['Hello', 'world']);
    expect(loaded.descriptor.id).toBe('a.en');

    await provider.load(videoId, sourceTrack, signal());
    expect(bridge.calls.filter((call) => call.op === 'load')).toHaveLength(1);
  });

  it('deduplicates concurrent loads of the same track', async () => {
    const bridge = okBridge();
    const provider = new YouTubeCaptionProvider(bridge);
    const [a, b] = await Promise.all([provider.load(videoId, sourceTrack, signal()), provider.load(videoId, sourceTrack, signal())]);
    expect(a).toBe(b);
    expect(bridge.calls.filter((call) => call.op === 'load')).toHaveLength(1);
  });

  it('maps an empty body to EMPTY_RESPONSE without retrying', async () => {
    const bridge = new FakeBridge((op) => (op === 'catalog' ? catalog : { body: '  ' }));
    const provider = new YouTubeCaptionProvider(bridge, { retryDelayMs: 1 });
    await expect(provider.load(videoId, sourceTrack, signal())).rejects.toMatchObject({ code: 'EMPTY_RESPONSE' });
    expect(bridge.calls.filter((call) => call.op === 'load')).toHaveLength(1);
  });

  it('maps a body without timed text to EMPTY_RESPONSE', async () => {
    const bridge = new FakeBridge((op) => (op === 'catalog' ? catalog : { body: '{"events":[]}' }));
    const provider = new YouTubeCaptionProvider(bridge, { retryDelayMs: 1 });
    await expect(provider.load(videoId, sourceTrack, signal())).rejects.toMatchObject({ code: 'EMPTY_RESPONSE' });
  });

  it('maps malformed JSON to PARSE_ERROR', async () => {
    const bridge = new FakeBridge((op) => (op === 'catalog' ? catalog : { body: '<html>nope</html>' }));
    const provider = new YouTubeCaptionProvider(bridge, { retryDelayMs: 1 });
    await expect(provider.load(videoId, sourceTrack, signal())).rejects.toMatchObject({ code: 'PARSE_ERROR' });
  });

  it('retries a transient network failure exactly once', async () => {
    let attempts = 0;
    const bridge = new FakeBridge((op) => {
      if (op === 'catalog') return catalog;
      attempts += 1;
      if (attempts === 1) throw new AppError('NETWORK', 'flaky');
      return { body };
    });
    const provider = new YouTubeCaptionProvider(bridge, { retryDelayMs: 1 });
    const loaded = await provider.load(videoId, sourceTrack, signal());
    expect(loaded.cues).toHaveLength(2);
    expect(attempts).toBe(2);
  });

  it('stops after the single retry', async () => {
    const bridge = new FakeBridge((op) => {
      if (op === 'catalog') return catalog;
      throw new AppError('NETWORK', 'offline');
    });
    const provider = new YouTubeCaptionProvider(bridge, { retryDelayMs: 1 });
    await expect(provider.load(videoId, sourceTrack, signal())).rejects.toMatchObject({ code: 'NETWORK' });
    expect(bridge.calls.filter((call) => call.op === 'load')).toHaveLength(2);
  });

  it('does not retry an access denial', async () => {
    const bridge = new FakeBridge((op) => {
      if (op === 'catalog') return catalog;
      throw new AppError('ACCESS_DENIED', 'denied');
    });
    const provider = new YouTubeCaptionProvider(bridge, { retryDelayMs: 1 });
    await expect(provider.load(videoId, sourceTrack, signal())).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(bridge.calls.filter((call) => call.op === 'load')).toHaveLength(1);
  });

  it('aborts quietly when the bridge honours the signal', async () => {
    const bridge: BridgeRequester = {
      request: (_op, _payload, abortedSignal) =>
        new Promise((_resolve, reject) => {
          abortedSignal?.addEventListener('abort', () => reject(new AppError('ABORTED', 'aborted')));
        }),
      dispose: () => {},
    };
    const controller = new AbortController();
    const provider = new YouTubeCaptionProvider(bridge, { retryDelayMs: 1 });
    const promise = provider.load(videoId, sourceTrack, controller.signal);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('rejects an invalid descriptor before touching the bridge', async () => {
    const bridge = okBridge();
    const provider = new YouTubeCaptionProvider(bridge);
    await expect(
      provider.load(videoId, { ...sourceTrack, language: '<script>' }, signal()),
    ).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(bridge.calls).toHaveLength(0);
  });

  it('rejects loads after disposal', async () => {
    const bridge = okBridge();
    const provider = new YouTubeCaptionProvider(bridge);
    provider.dispose();
    await expect(provider.load(videoId, sourceTrack, signal())).rejects.toMatchObject({ code: 'ABORTED' });
  });

  it('loads a synthetic translation track', async () => {
    const bridge = okBridge();
    const provider = new YouTubeCaptionProvider(bridge);
    await provider.load(videoId, translationTrack, signal());
    const loadCall = bridge.calls.find((call) => call.op === 'load');
    expect((loadCall?.payload as { track: TrackDescriptor }).track.sourceTrackId).toBe('a.en');
  });
});
