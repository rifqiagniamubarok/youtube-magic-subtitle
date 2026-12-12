/**
 * Deterministic track planning. Pure: no DOM, no browser APIs.
 */
import type { TrackCatalog, TrackDescriptor } from '@/src/core/types';
import { canonicalizeLanguage, matchLanguage, sameLanguage } from '@/src/utils/language';

export interface SelectionRequest {
  catalog: TrackCatalog;
  /** 'auto' or a preferred language tag (never a persisted per-video track id). */
  sourceLanguage: 'auto' | string;
  targetLanguage: string;
}

export interface TrackSelection {
  source?: TrackDescriptor;
  /** Real track or a synthetic YouTube-translation descriptor. */
  target?: TrackDescriptor;
  /** Source and target are the same language: render one line, do not translate. */
  sameLanguage: boolean;
  /** No usable target track and no advertised translation. */
  targetUnavailable: boolean;
  /** Non-fatal explanation for the UI (already user-safe English). */
  notice?: string;
}

const KIND_RANK: Record<TrackDescriptor['kind'], number> = { manual: 0, asr: 1, 'youtube-translation': 2 };

function nativeTracks(catalog: TrackCatalog): TrackDescriptor[] {
  return catalog.tracks.filter((track) => track.kind !== 'youtube-translation');
}

/** Best track for a language: exact before primary, manual before ASR, catalog order last. */
function bestForLanguage(
  tracks: readonly TrackDescriptor[],
  wanted: string,
): { track: TrackDescriptor; match: 'exact' | 'primary' } | undefined {
  let best: { track: TrackDescriptor; match: 'exact' | 'primary'; rank: number } | undefined;
  for (const track of tracks) {
    const match = matchLanguage(track.language, wanted);
    if (match === 'none') continue;
    const rank = (match === 'exact' ? 0 : 10) + KIND_RANK[track.kind];
    if (!best || rank < best.rank) best = { track, match, rank };
  }
  return best ? { track: best.track, match: best.match } : undefined;
}

/** Resolves an explicit language preference to a real track. */
function resolveExplicit(tracks: readonly TrackDescriptor[], preferred: string): TrackDescriptor | undefined {
  const byId = tracks.find((track) => track.id === preferred);
  if (byId) return byId;
  return bestForLanguage(tracks, preferred)?.track;
}

/** Auto source: trusted default → ASR language hint → deterministic first native track. */
function resolveAuto(catalog: TrackCatalog, tracks: readonly TrackDescriptor[]): TrackDescriptor | undefined {
  const defaultId = catalog.defaultSourceId;
  const trustedDefault = defaultId ? tracks.find((track) => track.id === defaultId) : undefined;
  if (trustedDefault && trustedDefault.isDefault !== false) return trustedDefault;

  const hinted = tracks.find((track) => track.isDefault);
  if (hinted) return hinted;

  const asrLanguage = tracks.find((track) => track.kind === 'asr')?.language;
  if (asrLanguage) {
    const manualSameLanguage = tracks.find(
      (track) => track.kind === 'manual' && matchLanguage(track.language, asrLanguage) !== 'none',
    );
    if (manualSameLanguage) return manualSameLanguage;
    const asr = tracks.find((track) => track.kind === 'asr');
    if (asr) return asr;
  }

  // Deterministic fallback: manual tracks first, then catalog order.
  return [...tracks].sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind])[0];
}

function buildTranslationTarget(
  catalog: TrackCatalog,
  source: TrackDescriptor,
  targetLanguage: string,
): TrackDescriptor | undefined {
  if (!source.translatable) return undefined;
  const advertised = catalog.translationLanguages.some(
    (language) => matchLanguage(language, targetLanguage) !== 'none',
  );
  if (!advertised) return undefined;
  const target = canonicalizeLanguage(targetLanguage);
  return {
    id: `${catalog.videoId}:${source.id}:${target}`,
    language: target,
    label: target,
    kind: 'youtube-translation',
    translatable: false,
    sourceTrackId: source.id,
  };
}

export function planTracks(request: SelectionRequest): TrackSelection {
  const tracks = nativeTracks(request.catalog);
  if (tracks.length === 0) {
    return { sameLanguage: false, targetUnavailable: true, notice: 'No captions available for this video.' };
  }

  const source =
    request.sourceLanguage === 'auto'
      ? resolveAuto(request.catalog, tracks)
      : (resolveExplicit(tracks, request.sourceLanguage) ?? resolveAuto(request.catalog, tracks));

  if (!source) {
    return { sameLanguage: false, targetUnavailable: true, notice: 'No usable caption track for this video.' };
  }

  const sourceLanguage = canonicalizeLanguage(source.language);
  const targetLanguage = canonicalizeLanguage(request.targetLanguage);

  if (sameLanguage(sourceLanguage, targetLanguage)) {
    return {
      source,
      target: undefined,
      sameLanguage: true,
      targetUnavailable: false,
      notice: 'Source and target languages are the same; showing one line.',
    };
  }

  // Creator-provided target track (excluding synthetic tracks), manual before ASR.
  const creator = bestForLanguage(tracks, targetLanguage);
  if (creator) {
    return {
      source,
      target: creator.track,
      sameLanguage: false,
      targetUnavailable: false,
      notice:
        creator.match === 'primary' && canonicalizeLanguage(creator.track.language) !== targetLanguage
          ? `Showing ${creator.track.language} captions for ${targetLanguage}.`
          : undefined,
    };
  }

  const synthetic = buildTranslationTarget(request.catalog, source, targetLanguage);
  if (synthetic) {
    return { source, target: synthetic, sameLanguage: false, targetUnavailable: false };
  }

  return {
    source,
    target: undefined,
    sameLanguage: false,
    targetUnavailable: true,
    notice: `No ${targetLanguage} captions or YouTube translation for this video.`,
  };
}
