/**
 * Caption renderer: stacked original/translated lines inside
 * the player. The native layout is fixed above the controls; the floating layout
 * adds a drag grip and a persisted normalized position. Text is always assigned
 * via textContent; caption content is never parsed as HTML.
 */
import type { ActiveFrame, Cue, PublicSettings, Renderer } from '@/src/core/types';
import type { OverlayHost } from '@/src/ui/overlay';
import { clamp } from '@/src/utils/limits';
import { createIcon } from '@/src/extension/icons';

/** Caught by word-selection (T23) to decorate caption text. */
export interface CueDecorator {
  (container: HTMLElement, cue: Cue, language: string): void;
}

export interface NativeRendererOptions {
  decorate?: CueDecorator;
  onPositionCommit?: (position: { x: number; y: number }) => void;
}

const FLOAT_WIDTH_RATIO = 0.8;

export class NativeRenderer implements Renderer {
  private lines: HTMLElement | null = null;
  private statusEl: HTMLElement | null = null;
  private statusTextEl: HTMLSpanElement | null = null;
  private retryButton: HTMLButtonElement | null = null;
  private retryHandler: (() => void) | null = null;
  private overlay: HTMLElement | null = null;
  private grip: HTMLButtonElement | null = null;
  private primaryEl: HTMLElement | null = null;
  private secondaryEl: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private playerRoot: HTMLElement | null = null;
  private settings: PublicSettings | null = null;
  private lastFrame: ActiveFrame | null = null;
  private lastPrimary = '';
  private lastSecondary = '';
  private drag: { pointerId: number; offsetX: number; offsetY: number; width: number; height: number } | null = null;
  private readonly onFullscreenChange = () => this.applyLayout();

  constructor(
    private readonly host: OverlayHost,
    private readonly options: NativeRendererOptions = {},
  ) {}

  mount(playerRoot: HTMLElement): void {
    const shadow = this.host.mount(playerRoot);
    this.playerRoot = playerRoot;
    this.lines = shadow.getElementById('lc-lines');
    this.statusEl = shadow.getElementById('lc-status');
    this.overlay = shadow.querySelector<HTMLElement>('.lc-overlay');

    const doc = shadow.ownerDocument;
    const primary = doc.createElement('div');
    primary.className = 'lc-line lc-line--primary';
    primary.id = 'lc-primary';
    primary.setAttribute('dir', 'auto');
    const secondary = doc.createElement('div');
    secondary.className = 'lc-line lc-line--secondary';
    secondary.id = 'lc-secondary';
    secondary.setAttribute('dir', 'auto');

    const grip = doc.createElement('button');
    grip.type = 'button';
    grip.className = 'lc-grip';
    grip.id = 'lc-grip';
    grip.textContent = '⠿ Move subtitles';
    grip.hidden = true;
    grip.setAttribute('aria-label', 'Drag to move subtitles');
    this.attachDrag(grip);

    const statusText = doc.createElement('span');
    // Generic recovery action, repeated in a compact status line: icon only,
    // labelled for assistive tech and on hover.
    const retry = doc.createElement('button');
    retry.type = 'button';
    retry.className = 'lc-retry';
    retry.setAttribute('aria-label', 'Recheck captions');
    retry.title = 'Recheck captions';
    retry.append(createIcon('refresh'));
    retry.hidden = true;
    retry.addEventListener('click', () => this.retryHandler?.());
    this.statusTextEl = statusText;
    this.retryButton = retry;
    this.statusEl?.replaceChildren(statusText, retry);

    this.lines?.replaceChildren(grip, primary, secondary);
    this.grip = grip;
    this.primaryEl = primary;
    this.secondaryEl = secondary;

    if (this.settings) this.applySettings(this.settings);
    this.observeResize(playerRoot);
    doc.addEventListener('fullscreenchange', this.onFullscreenChange);
  }

  update(frame: ActiveFrame): void {
    this.lastFrame = frame;
    this.renderLines(frame);
  }

  setSettings(settings: PublicSettings): void {
    this.settings = settings;
    this.applySettings(settings);
  }

  /**
   * Status text for degraded modes. When `onRetry` is provided a small "Recheck"
   * button lets the user re-ask the player without reloading the page.
   */
  setNotice(text: string | null, onRetry: (() => void) | null = null): void {
    if (!this.statusEl || !this.statusTextEl || !this.retryButton) return;
    this.statusTextEl.textContent = text ?? '';
    this.retryHandler = onRetry;
    this.retryButton.hidden = !text || !onRetry;
    this.statusEl.hidden = !text;
  }

  destroy(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.playerRoot?.ownerDocument.removeEventListener('fullscreenchange', this.onFullscreenChange);
    this.lines?.replaceChildren();
    this.statusTextEl = null;
    this.retryButton = null;
    this.retryHandler = null;
    this.grip = null;
    this.primaryEl = null;
    this.secondaryEl = null;
    this.lines = null;
    this.statusEl = null;
    this.overlay = null;
    this.playerRoot = null;
    this.lastFrame = null;
    this.lastPrimary = '';
    this.lastSecondary = '';
    this.drag = null;
    this.host.destroy();
  }

  private applySettings(settings: PublicSettings): void {
    this.applyStyles(settings);
    this.applyLayout();
    if (this.lastFrame) this.renderLines(this.lastFrame);
  }

  private applyStyles(settings: PublicSettings): void {
    if (!this.overlay) return;
    const scale = this.scaleForViewport(settings);
    const set = (name: string, value: string) => this.overlay?.style.setProperty(name, value);
    set('--lc-primary-font', `${Math.round(clamp(settings.primaryFontPx * scale, 12, 48))}px`);
    set('--lc-secondary-font', `${Math.round(clamp(settings.secondaryFontPx * scale, 12, 48))}px`);
    set('--lc-primary-color', settings.primaryColor);
    set('--lc-secondary-color', settings.secondaryColor);
    set('--lc-opacity', String(clamp(settings.backgroundOpacity, 0, 1)));
    set('--lc-bottom', `${this.bottomOffset()}px`);
    set('--lc-float-x', `${Math.round(settings.position.x * 1000) / 10}%`);
    set('--lc-float-y', `${Math.round(settings.position.y * 1000) / 10}%`);
    set('--lc-float-width', `${Math.round(FLOAT_WIDTH_RATIO * 100)}%`);
  }

  private isFullscreen(): boolean {
    return Boolean(this.playerRoot?.ownerDocument.fullscreenElement);
  }

  /**
   * Floating only applies outside fullscreen; in fullscreen the box rests at the
   * bottom center so it stays inside the fullscreen element.
   */
  private applyLayout(): void {
    const settings = this.settings;
    if (!this.overlay || !settings) return;
    // Transcript layout shows the side panel instead of the overlay, except in
    // fullscreen where the panel is unavailable.
    const transcriptHidden = settings.layout === 'transcript' && !this.isFullscreen();
    this.overlay.style.display = transcriptHidden ? 'none' : '';
    const floating = settings.layout === 'floating' && !this.isFullscreen();
    this.overlay.classList.toggle('lc-overlay--floating', floating);
    if (this.grip) this.grip.hidden = !floating;
    if (floating) {
      this.overlay.style.setProperty('--lc-float-x', `${Math.round(settings.position.x * 1000) / 10}%`);
      this.overlay.style.setProperty('--lc-float-y', `${Math.round(settings.position.y * 1000) / 10}%`);
      return;
    }
    this.overlay.style.removeProperty('--lc-float-x');
    this.overlay.style.removeProperty('--lc-float-y');
  }

  /** Small players get proportionally smaller text. */
  private scaleForViewport(settings: PublicSettings): number {
    if (!this.playerRoot) return 1;
    const width = this.playerRoot.clientWidth || 1280;
    if (settings.layout !== 'native' && settings.layout !== 'floating') return 1;
    if (width < 420) return 0.62;
    if (width < 640) return 0.8;
    if (width < 900) return 0.92;
    return 1;
  }

  /** Keeps the caption block above YouTube's control bar. */
  private bottomOffset(): number {
    const height = this.playerRoot?.clientHeight ?? 720;
    return Math.round(clamp(height * 0.09, 40, 96));
  }

  private observeResize(playerRoot: HTMLElement): void {
    this.resizeObserver?.disconnect();
    if (typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver(() => {
      if (this.settings) this.applyStyles(this.settings);
      // Clamp a persisted position that would fall outside after a resize.
      if (this.settings?.layout === 'floating' && this.overlay) {
        const clamped = this.clampPosition(this.settings.position, this.settings);
        if (clamped.x !== this.settings.position.x || clamped.y !== this.settings.position.y) {
          this.settings = { ...this.settings, position: clamped };
          this.applyLayout();
        }
      }
    });
    this.resizeObserver.observe(playerRoot);
  }

  private clampPosition(position: { x: number; y: number }, settings: PublicSettings): { x: number; y: number } {
    void settings;
    return { x: clamp(position.x, 0.05, 0.95), y: clamp(position.y, 0.1, 1) };
  }

  private attachDrag(grip: HTMLElement): void {
    grip.addEventListener('pointerdown', (event) => {
      const pointer = event as PointerEvent;
      if (pointer.button !== 0 || !this.overlay || !this.playerRoot) return;
      const rect = this.overlay.getBoundingClientRect();
      this.drag = {
        pointerId: pointer.pointerId,
        offsetX: pointer.clientX - rect.left,
        offsetY: pointer.clientY - rect.top,
        width: rect.width,
        height: rect.height,
      };
      grip.setPointerCapture?.(pointer.pointerId);
      event.preventDefault();
    });

    grip.addEventListener('pointermove', (event) => {
      const drag = this.drag;
      const root = this.playerRoot;
      if (!drag || !root || !this.overlay) return;
      const pointer = event as PointerEvent;
      if (pointer.pointerId !== drag.pointerId) return;
      const rootRect = root.getBoundingClientRect();
      if (rootRect.width <= 0 || rootRect.height <= 0) return;
      const x = clamp((pointer.clientX - drag.offsetX + drag.width / 2 - rootRect.left) / rootRect.width, 0.05, 0.95);
      const y = clamp((pointer.clientY - drag.offsetY + drag.height - rootRect.top) / rootRect.height, 0.1, 1);
      this.overlay.style.setProperty('--lc-float-x', `${Math.round(x * 1000) / 10}%`);
      this.overlay.style.setProperty('--lc-float-y', `${Math.round(y * 1000) / 10}%`);
    });

    const finish = (event: Event) => {
      const drag = this.drag;
      if (!drag || !this.overlay) return;
      const pointer = event as PointerEvent;
      if (pointer.pointerId !== drag.pointerId) return;
      this.drag = null;
      const x = Number.parseFloat(this.overlay.style.getPropertyValue('--lc-float-x')) / 100;
      const y = Number.parseFloat(this.overlay.style.getPropertyValue('--lc-float-y')) / 100;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const position = { x: clamp(x, 0.05, 0.95), y: clamp(y, 0.1, 1) };
      if (this.settings) this.settings = { ...this.settings, position };
      this.options.onPositionCommit?.(position);
    };
    grip.addEventListener('pointerup', finish);
    grip.addEventListener('pointercancel', finish);
  }

  private renderLines(frame: ActiveFrame): void {
    const settings = this.settings;
    if (!settings) return;

    const originalText = joinCues(frame.original);
    const translatedText = joinCues(frame.translated);
    const sameText = translatedText !== '' && translatedText === originalText;

    if (settings.subtitleMode === 'original') {
      this.renderPrimary(frame.original, originalText);
      this.renderSecondary(frame.translated, '');
      return;
    }

    if (settings.subtitleMode === 'translated') {
      // Never label original text as translated: fall back to the original line.
      this.renderPrimary(frame.original, translatedText === '' ? originalText : '');
      this.renderSecondary(frame.translated, translatedText);
      return;
    }

    this.renderPrimary(frame.original, originalText);
    this.renderSecondary(frame.translated, sameText ? '' : translatedText);
  }

  private renderPrimary(cues: readonly Cue[], text: string): void {
    if (!this.primaryEl) return;
    const language = this.settings?.sourceLanguage === 'auto' ? '' : (this.settings?.sourceLanguage ?? '');
    this.renderIntoCue(this.primaryEl, cues, text, language, this.lastPrimary, (next) => (this.lastPrimary = next));
  }

  private renderSecondary(cues: readonly Cue[], text: string): void {
    if (!this.secondaryEl) return;
    const language = this.settings?.targetLanguage ?? '';
    this.renderIntoCue(this.secondaryEl, cues, text, language, this.lastSecondary, (next) => (this.lastSecondary = next));
  }

  private renderIntoCue(
    element: HTMLElement,
    cues: readonly Cue[],
    text: string,
    language: string,
    previous: string,
    remember: (next: string) => void,
  ): void {
    if (text === previous && element.textContent === text) return;
    remember(text);
    if (text === '') {
      element.replaceChildren();
      return;
    }
    const doc = element.ownerDocument;
    const fragment = doc.createDocumentFragment();
    const decorator = this.options.decorate;
    if (decorator && cues.length > 0) {
      for (const cue of cues) {
        const holder = doc.createElement('span');
        holder.className = 'lc-cue';
        decorator(holder, cue, language);
        fragment.append(holder);
      }
    } else {
      fragment.append(doc.createTextNode(text));
    }
    element.replaceChildren(fragment);
  }
}

function joinCues(cues: readonly Cue[]): string {
  return cues.map((cue) => cue.text).join('\n').trim();
}
