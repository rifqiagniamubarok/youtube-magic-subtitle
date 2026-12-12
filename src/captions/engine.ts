/**
 * Shared playback engine: one scheduler per active video,
 * media clock only, generation guards, no per-tick network.
 */
import type {
  ActiveFrame,
  CaptionProvider,
  CaptionTrack,
  Cue,
  EngineStatus,
  PublicSettings,
  TrackCatalog,
  TrackDescriptor,
} from '@/src/core/types';
import { AppError, isAbortError, type ErrorCode } from '@/src/core/errors';
import { Timeline } from '@/src/captions/timeline';
import { planTracks, type TrackSelection } from '@/src/youtube/track-selection';

export interface FrameScheduler {
  request(callback: () => void): number;
  cancel(handle: number): void;
}

const defaultScheduler: FrameScheduler = {
  request(callback) {
    if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(() => callback());
    return setTimeout(callback, 16) as unknown as number;
  },
  cancel(handle) {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
    else clearTimeout(handle as unknown as ReturnType<typeof setTimeout>);
  },
};

/** Foreground refresh cadence while playing. */
export const LOOP_INTERVAL_MS = 100;

export interface EngineStatusUpdate {
  status: EngineStatus;
  notice?: string;
  catalog?: TrackCatalog;
  selection?: TrackSelection;
}

export interface EngineCallbacks {
  onStatus(update: EngineStatusUpdate): void;
  onFrame(frame: ActiveFrame): void;
}

export interface EngineOptions {
  scheduler?: FrameScheduler;
  now?: () => number;
  /** Waits between catalog attempts (first attempt is immediate). */
  discoveryRetryDelaysMs?: number[];
}

const DEFAULT_DISCOVERY_DELAYS = [0, 500, 1000, 1500];
const RETRYABLE_DISCOVERY: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['NOT_READY', 'NETWORK', 'STALE_SESSION']);

export interface EngineSession {
  videoId: string;
  video: HTMLVideoElement;
}

function delayMs(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new AppError('ABORTED', 'Request aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AppError('ABORTED', 'Request aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function statusForError(code: ErrorCode): EngineStatus {
  switch (code) {
    case 'NO_CAPTIONS':
    case 'EMPTY_RESPONSE':
    case 'PARSE_ERROR':
      return 'no-captions';
    case 'NO_TRANSLATION':
      return 'translation-unavailable';
    case 'UNSUPPORTED':
      return 'unsupported';
    default:
      return 'error';
  }
}

export class CaptionEngine {
  private readonly scheduler: FrameScheduler;
  private readonly now: () => number;
  private readonly discoveryDelays: number[];

  private session: EngineSession | null = null;
  private settings: PublicSettings | null = null;
  private catalog: TrackCatalog | null = null;
  private selection: TrackSelection | null = null;
  private sourceTimeline: Timeline | null = null;
  private targetTimeline: Timeline | null = null;
  /** Loaded tracks for this session; replanning reuses them without refetching. */
  private readonly loadedTracks = new Map<string, CaptionTrack>();

  private generation = 0;
  private abort: AbortController | null = null;
  private loopHandle: number | null = null;
  private loopRunning = false;
  private lastLoopRun = 0;
  private lastFrameKey = '';
  private suspended = false;
  private destroyed = false;
  private currentStatus: EngineStatus = 'idle';
  private media: HTMLVideoElement | null = null;

  private readonly mediaListeners = {
    play: () => this.onPlayState(true),
    playing: () => this.onPlayState(true),
    pause: () => this.onPlayState(false),
    seeking: () => this.refresh(true),
    seeked: () => this.refresh(true),
    ratechange: () => this.refresh(true),
    timeupdate: () => this.refresh(false),
    ended: () => this.onPlayState(false),
    loadeddata: () => this.refresh(true),
  };

  constructor(
    private readonly provider: CaptionProvider,
    private readonly callbacks: EngineCallbacks,
    options: EngineOptions = {},
  ) {
    this.scheduler = options.scheduler ?? defaultScheduler;
    this.now = options.now ?? (() => performance.now());
    this.discoveryDelays = options.discoveryRetryDelaysMs ?? DEFAULT_DISCOVERY_DELAYS;
  }

  get status(): EngineStatus {
    return this.currentStatus;
  }

  get tracks(): { catalog: TrackCatalog | null; selection: TrackSelection | null } {
    return { catalog: this.catalog, selection: this.selection };
  }

  /** Full cues of the loaded source/target tracks, for the transcript panel. */
  loadedCues(): { original: readonly Cue[]; translated: readonly Cue[] } {
    const videoId = this.session?.videoId ?? '';
    const source = this.selection?.source;
    const target = this.selection?.target;
    const original = source ? this.loadedTracks.get(`${videoId}|${source.id}`)?.cues ?? [] : [];
    const translated = target ? this.loadedTracks.get(`${videoId}|${target.id}`)?.cues ?? [] : [];
    return { original, translated };
  }

  async start(session: EngineSession, settings: PublicSettings): Promise<void> {
    if (this.destroyed) return;
    this.stop();
    this.session = session;
    this.settings = settings;
    this.catalog = null;
    this.sourceTimeline = null;
    this.targetTimeline = null;
    this.suspended = false;
    this.attachMediaListeners(session.video);
    await this.activate();
  }

  async applySettings(settings: PublicSettings): Promise<void> {
    if (this.destroyed) return;
    const previous = this.settings;
    this.settings = settings;
    if (!this.session) return;

    const needsNewTracks =
      !previous ||
      previous.subtitleMode !== settings.subtitleMode ||
      previous.sourceLanguage !== settings.sourceLanguage ||
      previous.targetLanguage !== settings.targetLanguage;

    if (!needsNewTracks && this.currentStatus.startsWith('ready')) return;
    await this.activate();
  }

  /** Ad or unsupported state: stop rendering and clear the frame. */
  suspend(reason: 'ad-suspended' | 'unsupported' = 'ad-suspended'): void {
    if (this.destroyed || !this.session) return;
    this.suspended = true;
    this.stopLoop();
    this.emitStatus(reason);
    this.callbacks.onFrame({ videoId: this.session.videoId, original: [], translated: [] });
  }

  resume(): void {
    if (this.destroyed || !this.session || !this.suspended) return;
    this.suspended = false;
    if (this.sourceTimeline) {
      this.emitStatus(this.targetTimeline ? 'ready-dual' : 'ready-original');
      this.refresh(true);
      this.onPlayState(this.isPlaying());
    }
  }

  stop(): void {
    this.generation += 1;
    this.abort?.abort();
    this.abort = null;
    this.stopLoop();
    this.detachMediaListeners();
    this.session = null;
    this.catalog = null;
    this.selection = null;
    this.sourceTimeline = null;
    this.targetTimeline = null;
    this.lastFrameKey = '';
    this.suspended = false;
    this.currentStatus = 'idle';
    this.loadedTracks.clear();
  }

  destroy(): void {
    this.stop();
    this.destroyed = true;
  }

  private async activate(): Promise<void> {
    const session = this.session;
    const settings = this.settings;
    if (!session || !settings || this.destroyed) return;

    const generation = (this.generation += 1);
    this.abort?.abort();
    const controller = new AbortController();
    this.abort = controller;
    const { signal } = controller;

    this.sourceTimeline = null;
    this.targetTimeline = null;
    this.emitStatus('loading');

    let catalog = this.catalog;
    if (!catalog) {
      try {
        catalog = await this.discoverWithRetry(session.videoId, signal, generation);
      } catch (error) {
        if (generation !== this.generation || isAbortError(error)) return;
        this.emitStatus(statusForError(this.errorCode(error)), this.errorMessage(error));
        return;
      }
      if (catalog === null) return;
    }
    if (generation !== this.generation) return;
    this.catalog = catalog;

    if (catalog.tracks.length === 0) {
      this.selection = null;
      this.emitStatus('no-captions', 'This video has no caption tracks.', catalog);
      return;
    }

    const selection = planTracks({
      catalog,
      sourceLanguage: settings.sourceLanguage,
      targetLanguage: settings.targetLanguage,
    });
    this.selection = selection;

    if (!selection.source) {
      this.emitStatus('no-captions', selection.notice, catalog);
      return;
    }

    let sourceTrack: CaptionTrack;
    try {
      sourceTrack = await this.loadTrack(session.videoId, selection.source, signal);
    } catch (error) {
      if (generation !== this.generation || isAbortError(error)) return;
      this.emitStatus(statusForError(this.errorCode(error)), this.errorMessage(error), catalog, selection);
      return;
    }
    if (generation !== this.generation) return;
    this.sourceTimeline = new Timeline(sourceTrack.cues);

    let targetTrack: CaptionTrack | null = null;
    let targetError: unknown = null;
    if (settings.subtitleMode !== 'original' && selection.target) {
      try {
        targetTrack = await this.loadTrack(session.videoId, selection.target, signal);
      } catch (error) {
        if (generation !== this.generation || isAbortError(error)) return;
        targetError = error;
      }
    }
    if (generation !== this.generation) return;
    this.targetTimeline = targetTrack ? new Timeline(targetTrack.cues) : null;

    if (targetError) {
      const code = this.errorCode(targetError);
      const notice =
        code === 'EMPTY_RESPONSE' || code === 'PARSE_ERROR'
          ? 'Translated captions are unavailable for this video; showing the original only.'
          : this.errorMessage(targetError);
      this.currentStatus = 'translation-unavailable';
      this.emitStatus('translation-unavailable', notice, catalog, selection);
    } else if (selection.targetUnavailable && settings.subtitleMode !== 'original') {
      this.emitStatus('translation-unavailable', selection.notice, catalog, selection);
    } else {
      this.emitStatus(this.targetTimeline ? 'ready-dual' : 'ready-original', selection.notice, catalog, selection);
    }

    if (this.isPlaying()) this.startLoop();
    else this.refresh(true);
  }

  private loadTrack(videoId: string, descriptor: TrackDescriptor, signal: AbortSignal): Promise<CaptionTrack> {
    const cached = this.loadedTracks.get(`${videoId}|${descriptor.id}`);
    if (cached) return Promise.resolve(cached);
    return this.provider.load(videoId, descriptor, signal).then((track) => {
      this.loadedTracks.set(`${videoId}|${descriptor.id}`, track);
      return track;
    });
  }

  /**
   * Re-asks for the catalog while the watch page is still booting. An empty
   * catalog on a page whose player response already belongs to this video is
   * trusted; anything else is retried a bounded number of times.
   */
  private async discoverWithRetry(
    videoId: string,
    signal: AbortSignal,
    generation: number,
  ): Promise<TrackCatalog | null> {
    let lastError: unknown = null;
    for (const [index, wait] of this.discoveryDelays.entries()) {
      if (wait > 0) await delayMs(wait, signal);
      if (generation !== this.generation) return null;
      try {
        const catalog = await this.provider.discover(videoId, signal);
        if (catalog.tracks.length > 0) return catalog;
        lastError = new AppError('NO_CAPTIONS', 'This video has no caption tracks.');
      } catch (error) {
        if (isAbortError(error) || signal.aborted) throw error;
        lastError = error;
        const code = error instanceof AppError ? error.code : 'NETWORK';
        if (!RETRYABLE_DISCOVERY.has(code)) throw error;
      }
      if (index === this.discoveryDelays.length - 1) break;
    }
    if (lastError) throw lastError;
    return null;
  }

  /** Manual re-check: drop the catalog and run the whole load again. */
  async retry(): Promise<void> {
    if (this.destroyed || !this.session) return;
    this.catalog = null;
    this.selection = null;
    await this.activate();
  }

  private errorCode(error: unknown): ErrorCode {
    return error instanceof AppError ? error.code : 'NETWORK';
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'Caption loading failed';
  }

  private attachMediaListeners(video: HTMLVideoElement): void {
    this.detachMediaListeners();
    for (const [event, handler] of Object.entries(this.mediaListeners)) {
      video.addEventListener(event, handler);
    }
    this.media = video;
  }

  private detachMediaListeners(): void {
    if (!this.media) return;
    for (const [event, handler] of Object.entries(this.mediaListeners)) {
      this.media.removeEventListener(event, handler);
    }
    this.media = null;
  }

  private isPlaying(): boolean {
    return Boolean(this.session && !this.session.video.paused && !this.session.video.ended);
  }

  private onPlayState(playing: boolean): void {
    if (!this.session || this.suspended) {
      this.stopLoop();
      return;
    }
    if (playing) this.startLoop();
    else {
      this.stopLoop();
      this.refresh(true);
    }
  }

  private startLoop(): void {
    if (this.loopRunning || this.suspended) return;
    this.loopRunning = true;
    this.lastLoopRun = 0;
    const tick = () => {
      if (!this.loopRunning) return;
      if (this.isDocumentHidden()) {
        this.loopHandle = this.scheduler.request(tick);
        return;
      }
      const now = this.now();
      if (now - this.lastLoopRun >= LOOP_INTERVAL_MS) {
        this.lastLoopRun = now;
        this.refresh(false);
      }
      this.loopHandle = this.scheduler.request(tick);
    };
    this.loopHandle = this.scheduler.request(tick);
  }

  private isDocumentHidden(): boolean {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }

  private stopLoop(): void {
    this.loopRunning = false;
    if (this.loopHandle !== null) {
      this.scheduler.cancel(this.loopHandle);
      this.loopHandle = null;
    }
  }

  /** Emits the frame for the current media time; skipped when nothing changed. */
  refresh(force: boolean): void {
    const session = this.session;
    const settings = this.settings;
    if (!session || !settings || this.suspended || !this.sourceTimeline) return;

    const timeMs = Math.round(session.video.currentTime * 1000);
    const original = this.sourceTimeline.activeAt(timeMs);
    const translated = settings.subtitleMode === 'original' ? [] : (this.targetTimeline?.activeAt(timeMs) ?? []);
    const key = `${original.map((cue) => cue.id).join(',')}|${translated.map((cue) => cue.id).join(',')}`;
    if (!force && key === this.lastFrameKey) return;
    this.lastFrameKey = key;
    this.callbacks.onFrame({ videoId: session.videoId, original, translated });
  }

  private emitStatus(
    status: EngineStatus,
    notice?: string,
    catalog?: TrackCatalog,
    selection?: TrackSelection,
  ): void {
    this.currentStatus = status;
    this.callbacks.onStatus({
      status,
      ...(notice ? { notice } : {}),
      ...(catalog ? { catalog } : {}),
      ...(selection ? { selection } : {}),
    });
  }
}
