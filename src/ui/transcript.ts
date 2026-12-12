/**
 * Transcript side panel: windowed rows, timestamp seek,
 * search, follow playback. Rendering is bounded to a window of rows.
 */
import type { ActiveFrame, Cue, PublicSettings } from '@/src/core/types';
import { activeRowIndex, buildTranscriptRows, filterRows, formatTimestamp, type TranscriptRow } from '@/src/ui/transcript-model';

export interface TranscriptDeps {
  onSeek(timestampMs: number): void;
  decorate?: (container: HTMLElement, cue: Cue, language: string) => void;
}

const WINDOW_SIZE = 200;
const WINDOW_LEAD = 60;
const MAX_SEARCH_RESULTS = 200;

export class TranscriptPanel {
  private panel: HTMLElement | null = null;
  private rowsContainer: HTMLElement | null = null;
  private searchInput: HTMLInputElement | null = null;
  private followButton: HTMLButtonElement | null = null;
  private rows: TranscriptRow[] = [];
  private visibleRows: TranscriptRow[] = [];
  private activeIndex = -1;
  private renderedStart = -1;
  private follow = true;
  private search = '';
  private settings: PublicSettings | null = null;
  private lastFrame: ActiveFrame | null = null;

  constructor(
    private readonly doc: Document,
    private readonly deps: TranscriptDeps,
  ) {}

  get element(): HTMLElement | null {
    return this.panel;
  }

  mount(): void {
    if (this.panel) return;
    const panel = this.doc.createElement('aside');
    panel.className = 'lc-transcript-panel';
    panel.setAttribute('aria-label', 'Transcript');

    const header = this.doc.createElement('div');
    header.className = 'lc-transcript-header';
    const search = this.doc.createElement('input');
    search.type = 'search';
    search.placeholder = 'Search transcript';
    search.setAttribute('aria-label', 'Search transcript');
    search.addEventListener('input', () => {
      this.search = search.value;
      this.render(true);
    });
    const followButton = this.doc.createElement('button');
    followButton.type = 'button';
    followButton.textContent = 'Follow';
    followButton.dataset.active = 'true';
    followButton.setAttribute('aria-pressed', 'true');
    followButton.addEventListener('click', () => {
      this.follow = !this.follow;
      followButton.dataset.active = String(this.follow);
      followButton.setAttribute('aria-pressed', String(this.follow));
      if (this.follow) this.render(true);
    });
    const showButton = this.doc.createElement('button');
    showButton.type = 'button';
    showButton.textContent = 'Transcript';
    showButton.style.display = 'none';
    showButton.setAttribute('aria-label', 'Show transcript');
    showButton.addEventListener('click', () => {
      panel.hidden = false;
      showButton.style.display = 'none';
    });

    const collapse = this.doc.createElement('button');
    collapse.type = 'button';
    collapse.textContent = 'Hide';
    collapse.setAttribute('aria-label', 'Hide transcript');
    collapse.addEventListener('click', () => {
      panel.hidden = true;
      showButton.style.display = 'inline-block';
    });
    header.append(search, followButton, collapse);
    this.followButton = followButton;

    const rows = this.doc.createElement('div');
    rows.className = 'lc-transcript-rows';

    panel.append(header, rows);
    this.doc.body.append(showButton, panel);

    this.panel = panel;
    this.rowsContainer = rows;
    this.searchInput = search;
  }

  setTracks(original: readonly Cue[], translated: readonly Cue[]): void {
    this.rows = buildTranscriptRows(original, translated);
    this.renderedStart = -1;
    this.render(true);
  }

  updateFrame(frame: ActiveFrame, timeMs: number): void {
    this.lastFrame = frame;
    const original = frame.original[0];
    if (!original) {
      this.setActiveIndex(activeRowIndex(this.rows, timeMs));
      return;
    }
    const index = this.search === '' ? activeRowIndex(this.rows, timeMs) : this.rows.findIndex((row) => row.cue.id === original.id);
    this.setActiveIndex(index);
  }

  setSettings(settings: PublicSettings): void {
    this.settings = settings;
    if (this.panel) this.panel.style.display = settings.layout === 'transcript' ? 'flex' : 'none';
    this.follow = settings.followTranscript;
    if (this.followButton) {
      this.followButton.dataset.active = String(this.follow);
      this.followButton.setAttribute('aria-pressed', String(this.follow));
    }
  }

  destroy(): void {
    this.panel?.remove();
    this.panel = null;
    this.rowsContainer = null;
    this.searchInput = null;
    this.rows = [];
    this.visibleRows = [];
    this.activeIndex = -1;
    this.renderedStart = -1;
  }

  private setActiveIndex(index: number): void {
    if (index === this.activeIndex) return;
    this.activeIndex = index;
    if (this.activeIndex >= 0) this.render(false);
  }

  private render(force: boolean): void {
    const container = this.rowsContainer;
    if (!container) return;
    this.visibleRows = this.search.trim() === '' ? this.rows : filterRows(this.rows, this.search).slice(0, MAX_SEARCH_RESULTS);

    if (this.search.trim() !== '') {
      if (force) this.renderWindow(0, Math.min(this.visibleRows.length, WINDOW_SIZE));
      return;
    }

    const total = this.visibleRows.length;
    if (total === 0) {
      if (force) {
        container.replaceChildren();
        const empty = this.doc.createElement('p');
        empty.className = 'lc-transcript-empty';
        empty.textContent = 'No captions available.';
        container.append(empty);
      }
      return;
    }

    const center = this.activeIndex >= 0 ? this.activeIndex : 0;
    let start = Math.max(0, center - WINDOW_LEAD);
    if (start + WINDOW_SIZE > total) start = Math.max(0, total - WINDOW_SIZE);
    if (!force && start === this.renderedStart && this.renderedStart >= 0) {
      this.updateActiveHighlight();
      return;
    }
    this.renderWindow(start, start + WINDOW_SIZE);
  }

  private renderWindow(start: number, end: number): void {
    const container = this.rowsContainer;
    if (!container) return;
    this.renderedStart = start;
    const language = this.settings?.sourceLanguage === 'auto' ? '' : (this.settings?.sourceLanguage ?? '');
    const fragment = this.doc.createDocumentFragment();

    for (let index = start; index < end && index < this.visibleRows.length; index += 1) {
      const row = this.visibleRows[index];
      if (!row) continue;
      const element = this.doc.createElement('div');
      element.className = 'lc-transcript-row';
      element.dataset.index = String(index);
      element.dataset.active = String(index === this.activeIndex);

      const time = this.doc.createElement('button');
      time.type = 'button';
      time.className = 'lc-transcript-time';
      time.textContent = formatTimestamp(row.cue.startMs);
      time.setAttribute('aria-label', `Seek to ${formatTimestamp(row.cue.startMs)}`);
      time.addEventListener('click', () => this.deps.onSeek(row.cue.startMs));

      const text = this.doc.createElement('span');
      text.className = 'lc-transcript-text';
      if (this.deps.decorate) this.deps.decorate(text, row.cue, language);
      else text.textContent = row.cue.text;

      element.append(time, text);
      for (const translation of row.translations) {
        const translated = this.doc.createElement('span');
        translated.className = 'lc-transcript-translation';
        translated.textContent = translation.text;
        element.append(translated);
      }
      fragment.append(element);
    }
    container.replaceChildren(fragment);
    if (this.follow && this.activeIndex >= start && this.activeIndex < end) {
      const active = container.querySelector<HTMLElement>(`[data-index="${this.activeIndex}"]`);
      if (typeof active?.scrollIntoView === 'function') active.scrollIntoView({ block: 'center' });
    }
  }

  private updateActiveHighlight(): void {
    const container = this.rowsContainer;
    if (!container) return;
    for (const element of container.querySelectorAll<HTMLElement>('.lc-transcript-row')) {
      element.dataset.active = String(Number(element.dataset.index) === this.activeIndex);
    }
    if (this.follow) {
      const active = container.querySelector<HTMLElement>(`[data-index="${this.activeIndex}"]`);
      if (typeof active?.scrollIntoView === 'function') active.scrollIntoView({ block: 'center' });
    }
  }
}
