/**
 * Canonical domain contracts.
 * Pure types only — no browser APIs in this module or its importers' pure parts.
 */

export type Layout = 'native' | 'floating' | 'transcript';
export type SubtitleMode = 'original' | 'dual' | 'translated';
export type TrackKind = 'manual' | 'asr' | 'youtube-translation';

export interface TrackDescriptor {
  /** Scoped to the video; opaque to the renderer. */
  id: string;
  /** Canonical BCP-47 where possible. */
  language: string;
  label: string;
  kind: TrackKind;
  translatable: boolean;
  isDefault?: boolean;
  /** Required for youtube-translation tracks. */
  sourceTrackId?: string;
}

export interface TrackCatalog {
  videoId: string;
  /** Real (native) tracks only; synthetic translation targets are derived by the planner. */
  tracks: TrackDescriptor[];
  translationLanguages: string[];
  defaultSourceId?: string;
}

export interface Cue {
  id: string;
  /** Integer media time, inclusive. */
  startMs: number;
  /** Integer media time, exclusive. */
  endMs: number;
  /** Plain text; never HTML. */
  text: string;
}

export interface CaptionTrack {
  videoId: string;
  descriptor: TrackDescriptor;
  /** Sorted, validated, bounded. */
  cues: readonly Cue[];
}

export interface CaptionProvider {
  discover(videoId: string, signal: AbortSignal): Promise<TrackCatalog>;
  load(videoId: string, track: TrackDescriptor, signal: AbortSignal): Promise<CaptionTrack>;
  dispose(): void;
}

export interface ActiveFrame {
  videoId: string;
  original: readonly Cue[];
  translated: readonly Cue[];
}

export type EngineStatus =
  | 'disabled'
  | 'idle'
  | 'loading'
  | 'ready-dual'
  | 'ready-original'
  | 'no-captions'
  | 'translation-unavailable'
  | 'unsupported'
  | 'error'
  | 'ad-suspended';

export interface PublicSettings {
  schemaVersion: 1;
  enabled: boolean;
  layout: Layout;
  subtitleMode: SubtitleMode;
  sourceLanguage: 'auto' | string;
  targetLanguage: string;
  autoPauseOnLookup: boolean;
  autoResumeAfterLookup: boolean;
  hideNative: boolean;
  primaryFontPx: number;
  secondaryFontPx: number;
  primaryColor: string;
  secondaryColor: string;
  backgroundOpacity: number;
  position: { x: number; y: number };
  followTranscript: boolean;
  highlightSaved: boolean;
}

export interface Renderer {
  mount(playerRoot: HTMLElement): void;
  update(frame: ActiveFrame): void;
  setSettings(settings: PublicSettings): void;
  destroy(): void;
}

export type SelectionKind = 'word' | 'phrase';

export interface LookupInput {
  text: string;
  kind: SelectionKind;
  sourceLanguage: string;
  targetLanguage: string;
  context: string;
  translatedContext?: string;
}

export interface Definition {
  translation: string;
  lemma?: string;
  partOfSpeech?: string;
  explanation?: string;
  synonyms?: string[];
  antonyms?: string[];
  wordFamily?: string[];
  example?: string;
  provider: 'manual' | 'ai';
}

export interface Occurrence {
  videoId: string;
  videoTitle?: string;
  timestampMs: number;
  originalContext: string;
  translatedContext?: string;
  surfaceForm: string;
  createdAt: number;
}

export interface VocabularyEntry {
  id: string;
  key: string;
  text: string;
  kind: SelectionKind;
  sourceLanguage: string;
  targetLanguage: string;
  definition?: Definition;
  occurrences: Occurrence[];
  createdAt: number;
  updatedAt: number;
}
