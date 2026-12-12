/**
 * Validated content-script ⇄ MAIN-world protocol.
 * Page messages are untrusted: allowlisted ops, strict shapes, size caps.
 */
import type { TrackCatalog, TrackDescriptor } from '@/src/core/types';
import { AppError } from '@/src/core/errors';
import { LIMITS } from '@/src/utils/limits';
import { isPlausibleLanguageTag } from '@/src/utils/language';

export const BRIDGE_SOURCE = 'lingua-caption-bridge';
const MAX_BODY_CHARS = LIMITS.maxRawBytes + 4096;
const MAX_TRACKS = 200;
const MAX_TRANSLATION_LANGUAGES = 400;

export type BridgeOp = 'catalog' | 'load';

export interface BridgeRequestMap {
  catalog: { videoId: string };
  load: { videoId: string; track: TrackDescriptor };
}

export interface BridgeResultMap {
  catalog: TrackCatalog;
  load: { body: string };
}

export type BridgeRequest = {
  [K in BridgeOp]: {
    source: typeof BRIDGE_SOURCE;
    kind: 'request';
    requestId: string;
    op: K;
    payload: BridgeRequestMap[K];
  };
}[BridgeOp];

export type BridgeResponse =
  | { source: typeof BRIDGE_SOURCE; kind: 'response'; requestId: string; ok: true; data: unknown }
  | { source: typeof BRIDGE_SOURCE; kind: 'response'; requestId: string; ok: false; error: { code: string; message: string } };

const TRACK_KINDS = new Set(['manual', 'asr', 'youtube-translation']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function str(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined;
}

export function isVideoId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{11}$/u.test(value);
}

/** Validates one track descriptor coming from the page. */
export function parseTrackDescriptor(value: unknown): TrackDescriptor | undefined {
  if (!isRecord(value)) return undefined;
  const id = str(value.id, 256);
  const language = str(value.language, 35);
  const label = str(value.label, 120);
  const kind = value.kind;
  if (!id || !language || !label || typeof kind !== 'string' || !TRACK_KINDS.has(kind)) return undefined;
  if (!isPlausibleLanguageTag(language) && language !== 'und') return undefined;
  const translatable = value.translatable === true;
  const isDefault = value.isDefault;
  const sourceTrackId = str(value.sourceTrackId, 256);
  return {
    id,
    language,
    label,
    kind: kind as TrackDescriptor['kind'],
    translatable,
    ...(isDefault === true ? { isDefault: true } : {}),
    ...(kind === 'youtube-translation' ? { sourceTrackId: sourceTrackId ?? id } : {}),
  };
}

/** Validates a page-provided catalog; drops invalid tracks instead of trusting them. */
export function parseCatalog(value: unknown): TrackCatalog {
  if (!isRecord(value)) throw new AppError('INVALID_RESPONSE', 'Bridge catalog is not an object');
  if (!isVideoId(value.videoId)) throw new AppError('INVALID_RESPONSE', 'Bridge catalog has an invalid video id');
  if (!Array.isArray(value.tracks)) throw new AppError('INVALID_RESPONSE', 'Bridge catalog has no tracks array');

  const tracks: TrackDescriptor[] = [];
  for (const raw of value.tracks.slice(0, MAX_TRACKS)) {
    const parsed = parseTrackDescriptor(raw);
    if (parsed && !tracks.some((track) => track.id === parsed.id)) tracks.push(parsed);
  }

  const languages: string[] = [];
  if (Array.isArray(value.translationLanguages)) {
    for (const raw of value.translationLanguages.slice(0, MAX_TRANSLATION_LANGUAGES)) {
      if (typeof raw === 'string' && isPlausibleLanguageTag(raw) && !languages.includes(raw)) languages.push(raw);
    }
  }

  const defaultSourceId = str(value.defaultSourceId, 256);
  return {
    videoId: value.videoId,
    tracks,
    translationLanguages: languages,
    ...(defaultSourceId && tracks.some((track) => track.id === defaultSourceId) ? { defaultSourceId } : {}),
  };
}

export function parseLoadBody(value: unknown): string {
  if (!isRecord(value) || typeof value.body !== 'string') {
    throw new AppError('INVALID_RESPONSE', 'Bridge load result is malformed');
  }
  if (value.body.length > MAX_BODY_CHARS) throw new AppError('INVALID_RESPONSE', 'Bridge load result exceeds size limit');
  return value.body;
}

/** Type guard for a response addressed to a known request id. */
export function parseBridgeResponse(value: unknown, requestId: string): BridgeResponse | undefined {
  if (!isRecord(value)) return undefined;
  if (value.source !== BRIDGE_SOURCE || value.kind !== 'response') return undefined;
  if (value.requestId !== requestId) return undefined;
  if (value.ok === true) {
    return { source: BRIDGE_SOURCE, kind: 'response', requestId, ok: true, data: value.data };
  }
  if (value.ok === false && isRecord(value.error)) {
    return {
      source: BRIDGE_SOURCE,
      kind: 'response',
      requestId,
      ok: false,
      error: {
        code: typeof value.error.code === 'string' ? value.error.code : 'INVALID_RESPONSE',
        message: typeof value.error.message === 'string' ? value.error.message.slice(0, 200) : 'Bridge failure',
      },
    };
  }
  return undefined;
}

export function isBridgeRequest(value: unknown): value is BridgeRequest {
  if (!isRecord(value)) return false;
  if (value.source !== BRIDGE_SOURCE || value.kind !== 'request') return false;
  if (typeof value.requestId !== 'string' || value.requestId.length > 64) return false;
  if (!isRecord(value.payload)) return false;
  if (value.op === 'catalog') return isVideoId(value.payload.videoId);
  if (value.op === 'load') return isVideoId(value.payload.videoId) && parseTrackDescriptor(value.payload.track) !== undefined;
  return false;
}
