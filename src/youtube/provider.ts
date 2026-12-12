/**
 * Production caption provider: catalog discovery + track loading via
 * the validated page bridge. One bounded retry for transient network failures;
 * never retries empty/denied/parse failures.
 */
import type { CaptionProvider, CaptionTrack, TrackCatalog, TrackDescriptor } from '@/src/core/types';
import { AppError, isAbortError } from '@/src/core/errors';
import { CaptionCache, trackCacheKey } from '@/src/captions/cache';
import { ParseFailure, parseJson3 } from '@/src/captions/json3';
import { normalizeCues } from '@/src/captions/normalize';
import type { BridgeOp, BridgeRequestMap } from '@/src/youtube/bridge';
import { parseCatalog, parseLoadBody, parseTrackDescriptor } from '@/src/youtube/bridge';

/** Minimal bridge surface the provider depends on (implemented by PageBridgeClient). */
export interface BridgeRequester {
  request<K extends BridgeOp>(op: K, payload: BridgeRequestMap[K], signal?: AbortSignal): Promise<unknown>;
  dispose(): void;
}

export interface ProviderOptions {
  cache?: CaptionCache;
  retryDelayMs?: number;
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AppError('ABORTED', 'Request aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AppError('ABORTED', 'Request aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export class YouTubeCaptionProvider implements CaptionProvider {
  private readonly cache: CaptionCache;
  private readonly retryDelayMs: number;
  private readonly inFlight = new Map<string, Promise<CaptionTrack>>();
  private readonly catalogCache = new Map<string, TrackCatalog>();
  private disposed = false;

  constructor(
    private readonly bridge: BridgeRequester,
    options: ProviderOptions = {},
  ) {
    this.cache = options.cache ?? new CaptionCache();
    this.retryDelayMs = options.retryDelayMs ?? 800;
  }

  /**
   * Catalog discovery retries while the player is still booting. An empty catalog
   * is never cached: caching it would pin "no captions" for the whole session even
   * though the player response simply was not populated yet.
   */
  async discover(videoId: string, signal: AbortSignal): Promise<TrackCatalog> {
    const cached = this.catalogCache.get(videoId);
    if (cached) return cached;

    const attempts = 3;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) await delay(this.retryDelayMs / 2, signal);
      try {
        const raw = await this.bridge.request('catalog', { videoId }, signal);
        const catalog = parseCatalog(raw);
        if (catalog.videoId !== videoId) {
          lastError = new AppError('STALE_SESSION', 'Catalog is for a different video');
          continue;
        }
        if (catalog.tracks.length > 0) {
          this.catalogCache.clear();
          this.catalogCache.set(videoId, catalog);
        }
        return catalog;
      } catch (error) {
        if (isAbortError(error) || signal.aborted) throw new AppError('ABORTED', 'Request aborted');
        const code = error instanceof AppError ? error.code : 'NETWORK';
        if (code !== 'NETWORK' && code !== 'NOT_READY') throw error;
        lastError = error;
      }
    }
    throw lastError instanceof Error ? lastError : new AppError('NOT_READY', 'Caption catalog is not ready yet');
  }

  async load(videoId: string, track: TrackDescriptor, signal: AbortSignal): Promise<CaptionTrack> {
    if (this.disposed) throw new AppError('ABORTED', 'Provider disposed');
    const validated = parseTrackDescriptor(track);
    if (!validated) throw new AppError('INVALID_RESPONSE', 'Invalid track descriptor');
    if (validated.kind === 'youtube-translation' && !validated.sourceTrackId) {
      throw new AppError('INVALID_RESPONSE', 'Translation track requires a source track');
    }

    const key = trackCacheKey(videoId, validated);
    const cached = this.cache.get(key);
    if (cached) return cached;

    const pending = this.inFlight.get(key);
    if (pending) return pending;

    const promise = this.fetchTrack(videoId, validated, signal)
      .then((loaded) => {
        this.cache.set(key, loaded);
        return loaded;
      })
      .finally(() => this.inFlight.delete(key));

    this.inFlight.set(key, promise);
    return promise;
  }

  private async fetchTrack(videoId: string, track: TrackDescriptor, signal: AbortSignal): Promise<CaptionTrack> {
    const attempt = async (): Promise<CaptionTrack> => {
      const raw = await this.bridge.request('load', { videoId, track }, signal);
      const body = parseLoadBody(raw);
      if (body.trim() === '') throw new AppError('EMPTY_RESPONSE', 'YouTube returned an empty caption body');

      let parsed;
      try {
        parsed = parseJson3(body);
      } catch (error) {
        if (error instanceof ParseFailure) throw new AppError('PARSE_ERROR', error.message);
        throw error;
      }
      const cues = normalizeCues(parsed.cues);
      if (cues.length === 0) throw new AppError('EMPTY_RESPONSE', 'Caption track contains no timed text');
      return { videoId, descriptor: track, cues };
    };

    try {
      return await attempt();
    } catch (error) {
      if (isAbortError(error) || signal.aborted) throw new AppError('ABORTED', 'Request aborted');
      const code = error instanceof AppError ? error.code : 'NETWORK';
      const retryable = code === 'NETWORK' || code === 'NOT_READY';
      if (!retryable) throw error;
      await delay(this.retryDelayMs, signal);
      return attempt();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.cache.clear();
    this.catalogCache.clear();
    this.inFlight.clear();
    this.bridge.dispose();
  }
}
