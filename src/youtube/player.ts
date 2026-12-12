/**
 * Player discovery, route parsing and reversible native-caption ownership.
 * DOM only; no extension APIs.
 */
export interface PlayerHandles {
  video: HTMLVideoElement;
  root: HTMLElement;
}

const NATIVE_HIDDEN_CLASS = 'lc-native-hidden';
const GUARD_STYLE_ATTR = 'data-linguacaption-guard';

/** Extracts the 11-character video id from a watch URL, or null. */
export function getVideoId(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.hostname !== 'www.youtube.com' && url.hostname !== 'youtube.com' && url.hostname !== 'm.youtube.com') {
    return null;
  }
  if (url.pathname !== '/watch') return null;
  const id = url.searchParams.get('v') ?? '';
  return /^[A-Za-z0-9_-]{11}$/u.test(id) ? id : null;
}

export function isWatchPage(href: string): boolean {
  return getVideoId(href) !== null;
}

export function findPlayer(doc: Document): PlayerHandles | null {
  const video = doc.querySelector<HTMLVideoElement>('video.html5-main-video') ?? doc.querySelector<HTMLVideoElement>('video');
  if (!video) return null;
  const root = (video.closest('.html5-video-player') as HTMLElement | null) ?? (video.parentElement as HTMLElement | null);
  if (!root) return null;
  return { video, root };
}

export function getVideoTitle(doc: Document): string | undefined {
  const heading = doc.querySelector('h1.ytd-watch-metadata yt-formatted-string, h1.title yt-formatted-string');
  const text = heading?.textContent?.trim();
  if (text) return text.slice(0, 200);
  const title = doc.title.replace(/\s*-\s*YouTube\s*$/u, '').trim();
  return title === '' ? undefined : title.slice(0, 200);
}

/** Ads are shown by the player adding a class; only the player owns it. */
export function isAdActive(root: Element): boolean {
  return root.classList.contains('ad-showing') || root.classList.contains('ad-interrupting');
}

/**
 * Hides YouTube's own caption layer while the extension renders its own.
 * Reversible, scoped to the one player element it owns, and inert otherwise.
 */
export class NativeCaptionGuard {
  private root: HTMLElement | null = null;
  private styleEl: HTMLStyleElement | null = null;
  private readonly doc: Document;

  constructor(doc: Document) {
    this.doc = doc;
  }

  get active(): boolean {
    return this.root !== null;
  }

  hide(root: HTMLElement): void {
    if (this.root === root) return;
    this.restore();
    if (!root.classList.contains(NATIVE_HIDDEN_CLASS)) {
      root.classList.add(NATIVE_HIDDEN_CLASS);
      this.root = root;
      this.ensureStyle();
    }
  }

  restore(): void {
    if (this.root) {
      this.root.classList.remove(NATIVE_HIDDEN_CLASS);
      this.root = null;
    }
    this.styleEl?.remove();
    this.styleEl = null;
  }

  destroy(): void {
    this.restore();
  }

  private ensureStyle(): void {
    if (this.styleEl && this.styleEl.isConnected) return;
    const existing = this.doc.querySelector<HTMLStyleElement>(`style[${GUARD_STYLE_ATTR}]`);
    if (existing) {
      this.styleEl = existing;
      return;
    }
    const style = this.doc.createElement('style');
    style.setAttribute(GUARD_STYLE_ATTR, '');
    style.textContent = `.html5-video-player.${NATIVE_HIDDEN_CLASS} .ytp-caption-window-container,
.html5-video-player.${NATIVE_HIDDEN_CLASS} .caption-window { visibility: hidden !important; }`;
    (this.doc.head ?? this.doc.documentElement).append(style);
    this.styleEl = style;
  }
}

/** Removes any stale guard left behind by a previous content-script instance. */
export function clearStaleGuard(doc: Document): void {
  for (const el of doc.querySelectorAll<HTMLElement>(`.${NATIVE_HIDDEN_CLASS}`)) {
    el.classList.remove(NATIVE_HIDDEN_CLASS);
  }
  doc.querySelectorAll(`style[${GUARD_STYLE_ATTR}]`).forEach((el) => el.remove());
}
