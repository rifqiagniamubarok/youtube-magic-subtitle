/**
 * Pause ownership for lookups.
 * Only a pause the extension caused may ever be resumed, and only when nothing
 * else changed since: same video, no seek, no navigation, no user play intent.
 */
export interface PauseEvents {
  onChange?(owned: boolean): void;
}

export class PauseOwnership {
  private owned: { video: HTMLVideoElement; sessionId: string; timeMs: number } | null = null;
  private invalidated = false;
  private listeners: (() => void)[] = [];

  constructor(private readonly events: PauseEvents = {}) {}

  get isOwned(): boolean {
    return this.owned !== null;
  }

  get wasInvalidated(): boolean {
    return this.invalidated;
  }

  /** Pauses a playing video; returns false when the pause was not ours to take. */
  take(video: HTMLVideoElement, sessionId: string): boolean {
    if (this.owned) return true;
    if (video.paused || video.ended) return false;
    this.owned = { video, sessionId, timeMs: Math.round(video.currentTime * 1000) };
    this.invalidated = false;
    try {
      video.pause();
    } catch {
      this.owned = null;
      return false;
    }
    this.watch(video, sessionId);
    this.events.onChange?.(true);
    return true;
  }

  /** Marks the pause as no longer safe to undo (user played, sought or navigated). */
  invalidate(): void {
    if (!this.owned) return;
    this.invalidated = true;
  }

  /** Resumes only when still owned and allowed; otherwise stays paused. */
  release(options: { autoResume: boolean; sessionId: string | null; video: HTMLVideoElement | null }): boolean {
    const owned = this.owned;
    this.stopWatching();
    this.owned = null;
    this.events.onChange?.(false);
    if (!owned || this.invalidated || !options.autoResume) return false;
    if (!options.video || options.video !== owned.video) return false;
    if (options.sessionId === null || options.sessionId !== owned.sessionId) return false;
    if (options.video.ended) return false;
    void options.video.play()?.catch(() => undefined);
    return true;
  }

  /** Drops ownership without resuming. */
  clear(): void {
    this.stopWatching();
    this.owned = null;
    this.invalidated = false;
    this.events.onChange?.(false);
  }

  /** Called when the video element is replaced or the session ends. */
  onSessionChange(): void {
    if (!this.owned) return;
    this.invalidate();
    this.stopWatching();
  }

  private watch(video: HTMLVideoElement, sessionId: string): void {
    const markUserPlay = () => {
      // Any play event while owned means either the user or a page script resumed.
      if (this.owned && !this.resuming) this.invalidate();
    };
    const markSeek = () => this.invalidate();
    video.addEventListener('play', markUserPlay);
    video.addEventListener('seeked', markSeek);
    this.listeners = [
      () => video.removeEventListener('play', markUserPlay),
      () => video.removeEventListener('seeked', markSeek),
    ];
    void sessionId;
  }

  private resuming = false;

  private stopWatching(): void {
    for (const off of this.listeners) off();
    this.listeners = [];
  }
}
