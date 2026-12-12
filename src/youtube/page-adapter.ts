/**
 * MAIN-world YouTube adapter. Only module that reads YouTube player
 * internals. Nonprivileged: no extension APIs, no storage, no arbitrary fetch.
 *
 * Caption data is fetched from the player's own `baseUrl` (the URL the player
 * uses for the track); auto-translation appends `tlang`, the same request shape
 * the player issues. Nothing is logged, stored or forwarded.
 */
import { BRIDGE_SOURCE, isBridgeRequest } from '@/src/youtube/bridge';
import type { TrackCatalog, TrackDescriptor } from '@/src/core/types';
import { LIMITS } from '@/src/utils/limits';

interface PlayerResponseTrack {
  baseUrl?: unknown;
  languageCode?: unknown;
  kind?: unknown;
  vssId?: unknown;
  isTranslatable?: unknown;
  name?: unknown;
  trackName?: unknown;
}

interface PlayerResponse {
  videoDetails?: { videoId?: unknown; title?: unknown };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: PlayerResponseTrack[];
      translationLanguages?: { languageCode?: unknown }[];
    };
  };
}

export interface PlayerLike {
  getPlayerResponse?: () => PlayerResponse;
  getOption?: (module: string, option: string) => unknown;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

function trackLabel(raw: PlayerResponseTrack, language: string): string {
  const name = raw.name as { simpleText?: unknown; runs?: { text?: unknown }[] } | undefined;
  const simple = typeof name?.simpleText === 'string' ? name.simpleText : undefined;
  const runs = name?.runs?.[0]?.text;
  const label = simple ?? (typeof runs === 'string' ? runs : undefined) ?? raw.trackName;
  return typeof label === 'string' && label.trim() !== '' ? label.trim().slice(0, 120) : language;
}

function findPlayer(doc: Document): PlayerLike | null {
  const element = doc.getElementById('movie_player');
  if (!element) return null;
  const candidate = element as unknown as PlayerLike;
  return typeof candidate.getPlayerResponse === 'function' ? candidate : null;
}

/** The player response is not for this video yet (watch page still booting). */
class PlayerNotReady extends Error {
  constructor() {
    super('Player response is not ready for this video yet');
    this.name = 'PlayerNotReady';
  }
}

function readCatalog(player: PlayerLike, videoId: string): TrackCatalog {
  const response = player.getPlayerResponse?.();
  const activeId = response?.videoDetails?.videoId;
  // Without a matching player response the caption list is meaningless: on a cold
  // load, after SPA navigation, or during an ad the old/empty response can still be
  // in place. Reporting NOT_READY lets the provider retry instead of concluding
  // that the video has no captions.
  if (typeof activeId !== 'string' || activeId !== videoId) throw new PlayerNotReady();
  const list = response?.captions?.playerCaptionsTracklistRenderer;
  if (!list) return { videoId, tracks: [], translationLanguages: [] };

  const defaults = new Map<string, boolean>();
  const tracklist = player.getOption?.('captions', 'tracklist');
  if (Array.isArray(tracklist)) {
    for (const entry of tracklist as { vss_id?: unknown; is_default?: unknown }[]) {
      if (typeof entry?.vss_id === 'string' && typeof entry.is_default === 'boolean') {
        defaults.set(entry.vss_id, entry.is_default);
      }
    }
  }

  const tracks: TrackDescriptor[] = [];
  for (const raw of list.captionTracks ?? []) {
    const language = typeof raw.languageCode === 'string' ? raw.languageCode : '';
    const vssId = typeof raw.vssId === 'string' && raw.vssId !== '' ? raw.vssId : language;
    if (!language || !vssId) continue;
    const kind = raw.kind === 'asr' ? 'asr' : 'manual';
    tracks.push({
      id: vssId,
      language,
      label: trackLabel(raw, language),
      kind,
      translatable: raw.isTranslatable === true,
      ...(defaults.get(vssId) === true ? { isDefault: true } : {}),
    });
  }

  const translationLanguages: string[] = [];
  for (const entry of list.translationLanguages ?? []) {
    if (typeof entry?.languageCode === 'string') translationLanguages.push(entry.languageCode);
  }

  const defaultSourceId = tracks.find((track) => track.isDefault)?.id;
  return { videoId, tracks, translationLanguages, ...(defaultSourceId ? { defaultSourceId } : {}) };
}

function sourceBaseUrl(player: PlayerLike, videoId: string, track: TrackDescriptor): string | undefined {
  const response = player.getPlayerResponse?.();
  const currentVideoId = response?.videoDetails?.videoId;
  if (typeof currentVideoId === 'string' && currentVideoId !== videoId) return undefined;
  const list = response?.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [];
  const match = list.find((raw) => {
    const language = typeof raw.languageCode === 'string' ? raw.languageCode : '';
    const vssId = typeof raw.vssId === 'string' && raw.vssId !== '' ? raw.vssId : language;
    return vssId === (track.sourceTrackId ?? track.id);
  });
  return typeof match?.baseUrl === 'string' ? match.baseUrl : undefined;
}

/** Builds the caption URL the player itself would request for a track/translation. */
export function buildCaptionUrl(baseUrl: string, track: TrackDescriptor): string {
  const url = new URL(baseUrl);
  url.searchParams.set('fmt', 'json3');
  if (track.kind === 'youtube-translation') url.searchParams.set('tlang', track.language);
  return url.toString();
}

async function loadBody(
  player: PlayerLike,
  payload: { videoId: string; track: TrackDescriptor },
  fetchImpl: FetchLike,
  signal: AbortSignal,
): Promise<{ body: string }> {
  const baseUrl = sourceBaseUrl(player, payload.videoId, payload.track);
  if (!baseUrl) throw new Error('No caption track for the active video');
  const response = await fetchImpl(buildCaptionUrl(baseUrl, payload.track), {
    credentials: 'include',
    cache: 'no-store',
    signal,
  });
  if (!response.ok) throw new Error(`Caption request failed with status ${response.status}`);
  const body = await response.text();
  if (body.length > LIMITS.maxRawBytes) throw new Error('Caption response exceeds size limit');
  return { body };
}

export interface PageAdapterOptions {
  window?: Window & typeof globalThis;
  document?: Document;
  fetchImpl?: FetchLike;
}

/**
 * Installs the MAIN-world request handler. Idempotent per window; returns a
 * teardown function. Only same-window, same-origin, schema-valid requests run.
 */
export function installPageAdapter(options: PageAdapterOptions = {}): () => void {
  const win = options.window ?? window;
  const doc = options.document ?? document;
  const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const inFlight = new Set<AbortController>();

  const handler = (event: MessageEvent) => {
    if (event.source !== win) return;
    if (event.origin !== win.location.origin) return;
    if (!isBridgeRequest(event.data)) return;

    const request = event.data;
    const player = findPlayer(doc);
    const respond = (response: { ok: true; data: unknown } | { ok: false; error: { code: string; message: string } }) => {
      win.postMessage(
        { source: BRIDGE_SOURCE, kind: 'response', requestId: request.requestId, ...response },
        win.location.origin,
      );
    };

    if (!player) {
      respond({ ok: false, error: { code: 'NOT_READY', message: 'Player not ready' } });
      return;
    }

    if (request.op === 'catalog') {
      try {
        const catalog = readCatalog(player, request.payload.videoId);
        respond({ ok: true, data: catalog });
      } catch (error) {
        const code = error instanceof PlayerNotReady ? 'NOT_READY' : 'INVALID_RESPONSE';
        respond({ ok: false, error: { code, message: String(error).slice(0, 200) } });
      }
      return;
    }

    const controller = new AbortController();
    inFlight.add(controller);
    loadBody(player, request.payload, fetchImpl, controller.signal)
      .then((data) => respond({ ok: true, data }))
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : 'Caption load failed';
        const code = controller.signal.aborted ? 'ABORTED' : 'NETWORK';
        respond({ ok: false, error: { code, message: message.slice(0, 200) } });
      })
      .finally(() => inFlight.delete(controller));
  };

  win.addEventListener('message', handler);
  return () => {
    win.removeEventListener('message', handler);
    for (const controller of inFlight) controller.abort();
    inFlight.clear();
  };
}
