/**
 * SPA watch-session lifecycle. One session per tab; bounded polling
 * plus YouTube's own navigation event; no busy loop, no global observers.
 */
import { findPlayer, getVideoId, getVideoTitle, type PlayerHandles } from '@/src/youtube/player';

export interface WatchSession {
  videoId: string;
  video: HTMLVideoElement;
  root: HTMLElement;
  title?: string;
}

export interface SessionHooks {
  onStart(session: WatchSession): void;
  onEnd(): void;
  /** Same video, new <video> element (player recreated). */
  onVideoReplaced(session: WatchSession): void;
}

export interface SessionOptions {
  document?: Document;
  location?: Location;
  pollMs?: number;
  window?: Window;
}

export class WatchSessionManager {
  private current: WatchSession | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private started = false;

  private readonly doc: Document;
  private readonly loc: Location;
  private readonly win: Window;
  private readonly pollMs: number;
  private readonly onNavigate = () => this.check();

  constructor(
    private readonly hooks: SessionHooks,
    options: SessionOptions = {},
  ) {
    this.doc = options.document ?? document;
    this.loc = options.location ?? window.location;
    this.win = options.window ?? window;
    this.pollMs = options.pollMs ?? 1000;
  }

  get session(): WatchSession | null {
    return this.current;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.doc.addEventListener('yt-navigate-finish', this.onNavigate);
    this.win.addEventListener('popstate', this.onNavigate);
    this.win.addEventListener('pageshow', this.onNavigate);
    this.timer = setInterval(this.onNavigate, this.pollMs);
    this.check();
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.doc.removeEventListener('yt-navigate-finish', this.onNavigate);
    this.win.removeEventListener('popstate', this.onNavigate);
    this.win.removeEventListener('pageshow', this.onNavigate);
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.endSession();
  }

  check(): void {
    const videoId = getVideoId(this.loc.href);
    const player: PlayerHandles | null = videoId ? findPlayer(this.doc) : null;

    if (!videoId || !player) {
      this.endSession();
      return;
    }

    if (!this.current || this.current.videoId !== videoId) {
      this.endSession();
      this.current = {
        videoId,
        video: player.video,
        root: player.root,
        ...(getVideoTitle(this.doc) ? { title: getVideoTitle(this.doc) } : {}),
      };
      this.hooks.onStart(this.current);
      return;
    }

    if (this.current.video !== player.video || this.current.root !== player.root) {
      this.current = {
        ...this.current,
        video: player.video,
        root: player.root,
      };
      this.hooks.onVideoReplaced(this.current);
    }
  }

  private endSession(): void {
    if (!this.current) return;
    this.current = null;
    this.hooks.onEnd();
  }
}
