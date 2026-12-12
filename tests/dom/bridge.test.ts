/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { PageBridgeClient, type BridgeTransport } from '@/src/youtube/bridge-client';
import {
  BRIDGE_SOURCE,
  isBridgeRequest,
  parseCatalog,
  parseLoadBody,
  parseTrackDescriptor,
} from '@/src/youtube/bridge';
import { installPageAdapter, buildCaptionUrl } from '@/src/youtube/page-adapter';
import { AppError } from '@/src/core/errors';

class FakeTransport implements BridgeTransport {
  sent: Record<string, unknown>[] = [];
  private listener: ((data: unknown) => void) | null = null;
  post(message: unknown): void {
    this.sent.push(message as Record<string, unknown>);
  }
  subscribe(listener: (data: unknown) => void): () => void {
    this.listener = listener;
    return () => {
      this.listener = null;
    };
  }
  respond(data: unknown): void {
    this.listener?.(data);
  }
  lastRequestId(): string {
    return String(this.sent.at(-1)?.requestId);
  }
}

describe('parseCatalog', () => {
  it('keeps valid tracks and drops invalid ones', () => {
    const catalog = parseCatalog({
      videoId: 'aaaaaaaaaaa',
      tracks: [
        { id: '.en', language: 'en', label: 'English', kind: 'manual', translatable: true },
        { id: '.asr', language: 'en', label: 'Auto', kind: 'asr', translatable: true },
        { id: 'bad-kind', language: 'en', label: 'x', kind: 'evil', translatable: true },
        { id: '.en', language: 'en', label: 'dup', kind: 'manual', translatable: true },
        { id: 'no-lang', label: 'x', kind: 'manual', translatable: true },
        { id: 'inject', language: '<img src=x>', label: 'x', kind: 'manual', translatable: true },
      ],
      translationLanguages: ['id', '<script>', 'id', 'en'],
      defaultSourceId: '.en',
    });
    expect(catalog.tracks.map((track) => track.id)).toEqual(['.en', '.asr']);
    expect(catalog.translationLanguages).toEqual(['id', 'en']);
    expect(catalog.defaultSourceId).toBe('.en');
  });

  it('rejects catalogs that do not belong to a plausible video', () => {
    expect(() => parseCatalog({ videoId: 'short', tracks: [] })).toThrow(AppError);
    expect(() => parseCatalog(null)).toThrow(AppError);
    expect(() => parseCatalog({ videoId: 'aaaaaaaaaaa' })).toThrow(AppError);
  });

  it('drops a defaultSourceId absent from the tracks', () => {
    const catalog = parseCatalog({
      videoId: 'aaaaaaaaaaa',
      tracks: [{ id: 'a', language: 'en', label: 'English', kind: 'manual', translatable: true }],
      translationLanguages: [],
      defaultSourceId: 'missing',
    });
    expect(catalog.defaultSourceId).toBeUndefined();
  });

  it('requires a source track on synthetic translation descriptors', () => {
    const parsed = parseTrackDescriptor({
      id: 'v:src:id',
      language: 'id',
      label: 'id',
      kind: 'youtube-translation',
      translatable: false,
      sourceTrackId: 'src',
    });
    expect(parsed?.sourceTrackId).toBe('src');
  });

  it('caps load bodies', () => {
    expect(parseLoadBody({ body: 'small body' })).toBe('small body');
    expect(() => parseLoadBody({ body: 'x'.repeat(9 * 1024 * 1024) })).toThrow(/size limit/u);
    expect(() => parseLoadBody({ nope: 1 })).toThrow(/malformed/u);
  });
});

describe('PageBridgeClient', () => {
  it('resolves a correlated response', async () => {
    const transport = new FakeTransport();
    const client = new PageBridgeClient(transport, 50);
    const promise = client.request('catalog', { videoId: 'aaaaaaaaaaa' });
    transport.respond({
      source: BRIDGE_SOURCE,
      kind: 'response',
      requestId: transport.lastRequestId(),
      ok: true,
      data: { videoId: 'aaaaaaaaaaa', tracks: [], translationLanguages: [] },
    });
    await expect(promise).resolves.toEqual({ videoId: 'aaaaaaaaaaa', tracks: [], translationLanguages: [] });
    client.dispose();
  });

  it('ignores responses with a mismatched id, source or shape', async () => {
    const transport = new FakeTransport();
    const client = new PageBridgeClient(transport, 30);
    const promise = client.request('catalog', { videoId: 'aaaaaaaaaaa' });
    transport.respond({ source: BRIDGE_SOURCE, kind: 'response', requestId: 'other', ok: true, data: {} });
    transport.respond({ source: 'evil', kind: 'response', requestId: transport.lastRequestId(), ok: true, data: {} });
    transport.respond('not an object');
    await expect(promise).rejects.toMatchObject({ code: 'NETWORK' });
    client.dispose();
  });

  it('maps an error response to a failure', async () => {
    const transport = new FakeTransport();
    const client = new PageBridgeClient(transport, 50);
    const promise = client.request('load', {
      videoId: 'aaaaaaaaaaa',
      track: { id: 'a', language: 'en', label: 'English', kind: 'manual', translatable: true },
    });
    transport.respond({
      source: BRIDGE_SOURCE,
      kind: 'response',
      requestId: transport.lastRequestId(),
      ok: false,
      error: { code: 'ACCESS_DENIED', message: 'denied' },
    });
    await expect(promise).rejects.toMatchObject({ code: 'NETWORK', message: 'denied' });
    client.dispose();
  });

  it('rejects on abort and never leaves the request pending', async () => {
    const transport = new FakeTransport();
    const client = new PageBridgeClient(transport, 1000);
    const controller = new AbortController();
    const promise = client.request('catalog', { videoId: 'aaaaaaaaaaa' }, controller.signal);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ code: 'ABORTED' });
    client.dispose();
  });

  it('times out', async () => {
    const transport = new FakeTransport();
    const client = new PageBridgeClient(transport, 5);
    await expect(client.request('catalog', { videoId: 'aaaaaaaaaaa' })).rejects.toMatchObject({ code: 'NETWORK' });
    client.dispose();
  });

  it('rejects after disposal', async () => {
    const transport = new FakeTransport();
    const client = new PageBridgeClient(transport);
    client.dispose();
    await expect(client.request('catalog', { videoId: 'aaaaaaaaaaa' })).rejects.toMatchObject({ code: 'ABORTED' });
  });
});

describe('bridge request validation', () => {
  it('accepts only allowlisted operations', () => {
    expect(isBridgeRequest({ source: BRIDGE_SOURCE, kind: 'request', requestId: 'r1', op: 'catalog', payload: { videoId: 'aaaaaaaaaaa' } })).toBe(true);
    expect(isBridgeRequest({ source: BRIDGE_SOURCE, kind: 'request', requestId: 'r1', op: 'fetch', payload: { url: 'https://evil' } })).toBe(false);
    expect(isBridgeRequest({ source: BRIDGE_SOURCE, kind: 'request', requestId: 'r1', op: 'catalog', payload: { videoId: '../x' } })).toBe(false);
    expect(isBridgeRequest({ source: BRIDGE_SOURCE, kind: 'request', requestId: 'x'.repeat(65), op: 'catalog', payload: { videoId: 'aaaaaaaaaaa' } })).toBe(false);
    expect(isBridgeRequest({ source: BRIDGE_SOURCE, kind: 'request', requestId: 'r1', op: 'load', payload: { videoId: 'aaaaaaaaaaa', track: { id: 'a' } } })).toBe(false);
  });
});

describe('installPageAdapter', () => {
  function fakeWindow() {
    const listeners: ((event: MessageEvent) => void)[] = [];
    const sent: { message: Record<string, unknown>; origin: string }[] = [];
    const win = {
      location: { origin: 'https://www.youtube.com' },
      addEventListener: (_type: string, handler: (event: MessageEvent) => void) => listeners.push(handler),
      removeEventListener: (_type: string, handler: (event: MessageEvent) => void) => {
        const index = listeners.indexOf(handler);
        if (index >= 0) listeners.splice(index, 1);
      },
      postMessage: (message: unknown, origin: string) => sent.push({ message: message as Record<string, unknown>, origin }),
    };
    return { win, listeners, sent };
  }

  const playerResponse = {
    videoDetails: { videoId: 'aaaaaaaaaaa' },
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: [
          {
            baseUrl: 'https://www.youtube.com/api/timedtext?v=aaaaaaaaaaa&lang=en&pot=secret',
            languageCode: 'en',
            kind: 'asr',
            vssId: 'a.en',
            isTranslatable: true,
            name: { simpleText: 'English (auto)' },
          },
        ],
        translationLanguages: [{ languageCode: 'id' }],
      },
    },
  };

  const fakeDoc = (player: unknown) => ({ getElementById: () => player }) as unknown as Document;

  it('answers catalog requests with the page catalog', () => {
    const { win, listeners, sent } = fakeWindow();
    const teardown = installPageAdapter({
      window: win as unknown as Window & typeof globalThis,
      document: fakeDoc({ getPlayerResponse: () => playerResponse, getOption: () => [] }),
    });
    listeners[0]?.({
      source: win,
      origin: 'https://www.youtube.com',
      data: { source: BRIDGE_SOURCE, kind: 'request', requestId: 'r1', op: 'catalog', payload: { videoId: 'aaaaaaaaaaa' } },
    } as unknown as MessageEvent);

    const response = sent[0]?.message;
    expect(response).toMatchObject({ kind: 'response', requestId: 'r1', ok: true });
    expect((response?.data as { tracks: { id: string }[] }).tracks[0]?.id).toBe('a.en');
    teardown();
    expect(listeners).toHaveLength(0);
  });

  it('ignores messages from other windows or origins, and non-allowlisted payloads', () => {
    const { win, listeners, sent } = fakeWindow();
    installPageAdapter({
      window: win as unknown as Window & typeof globalThis,
      document: fakeDoc({ getPlayerResponse: () => playerResponse, getOption: () => [] }),
    });
    const request = {
      source: BRIDGE_SOURCE,
      kind: 'request',
      requestId: 'r1',
      op: 'catalog',
      payload: { videoId: 'aaaaaaaaaaa' },
    };
    listeners[0]?.({ source: {}, origin: 'https://www.youtube.com', data: request } as unknown as MessageEvent);
    listeners[0]?.({ source: win, origin: 'https://evil.example', data: request } as unknown as MessageEvent);
    listeners[0]?.({ source: win, origin: 'https://www.youtube.com', data: { ...request, op: 'fetch' } } as unknown as MessageEvent);
    expect(sent).toHaveLength(0);
  });

  it('reports NOT_READY without a player element', () => {
    const { win, listeners, sent } = fakeWindow();
    installPageAdapter({ window: win as unknown as Window & typeof globalThis, document: fakeDoc(null) });
    listeners[0]?.({
      source: win,
      origin: 'https://www.youtube.com',
      data: { source: BRIDGE_SOURCE, kind: 'request', requestId: 'r2', op: 'catalog', payload: { videoId: 'aaaaaaaaaaa' } },
    } as unknown as MessageEvent);
    expect(sent[0]?.message).toMatchObject({ ok: false, error: { code: 'NOT_READY' } });
  });

  it('loads caption bodies with fmt=json3 and tlang for translations', async () => {
    const { win, listeners, sent } = fakeWindow();
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      urls.push(url);
      return { ok: true, status: 200, text: async () => '{"events":[]}' } as Response;
    };
    installPageAdapter({
      window: win as unknown as Window & typeof globalThis,
      document: fakeDoc({ getPlayerResponse: () => playerResponse, getOption: () => [] }),
      fetchImpl,
    });
    listeners[0]?.({
      source: win,
      origin: 'https://www.youtube.com',
      data: {
        source: BRIDGE_SOURCE,
        kind: 'request',
        requestId: 'r3',
        op: 'load',
        payload: {
          videoId: 'aaaaaaaaaaa',
          track: { id: 'a.en', language: 'en', label: 'English', kind: 'youtube-translation', translatable: false, sourceTrackId: 'a.en' },
        },
      },
    } as unknown as MessageEvent);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(urls[0]).toContain('fmt=json3');
    expect(urls[0]).toContain('tlang=en');
    expect(sent[0]?.message).toMatchObject({ ok: true, data: { body: '{"events":[]}' } });
  });

  it('refuses to load captions for a video that is not active', async () => {
    const { win, listeners, sent } = fakeWindow();
    installPageAdapter({
      window: win as unknown as Window & typeof globalThis,
      document: fakeDoc({ getPlayerResponse: () => playerResponse, getOption: () => [] }),
      fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }) as Response,
    });
    listeners[0]?.({
      source: win,
      origin: 'https://www.youtube.com',
      data: {
        source: BRIDGE_SOURCE,
        kind: 'request',
        requestId: 'r4',
        op: 'load',
        payload: {
          videoId: 'bbbbbbbbbbb',
          track: { id: 'a.en', language: 'en', label: 'English', kind: 'manual', translatable: true },
        },
      },
    } as unknown as MessageEvent);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(sent[0]?.message).toMatchObject({ ok: false });
  });

  it('builds the same request shape the player uses', () => {
    const url = new URL(
      buildCaptionUrl('https://www.youtube.com/api/timedtext?v=aaaaaaaaaaa&lang=en', {
        id: 'x',
        language: 'id',
        label: 'Indonesian',
        kind: 'youtube-translation',
        translatable: false,
        sourceTrackId: 'a.en',
      }),
    );
    expect(url.searchParams.get('fmt')).toBe('json3');
    expect(url.searchParams.get('tlang')).toBe('id');
    expect(url.searchParams.get('lang')).toBe('en');
  });
});
