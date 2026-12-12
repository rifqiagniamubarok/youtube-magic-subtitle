/**
 * Word click and phrase selection over caption text.
 * Selections are frozen into a LookupInput snapshot at click time.
 */
import type { Cue, SelectionKind } from '@/src/core/types';
import { collapseWhitespace, isWithinSelectionBounds } from '@/src/utils/limits';
import { tokenize } from '@/src/ui/tokenizer';

export interface SelectionContext {
  videoId: string;
  videoTitle?: string;
  sourceLanguage: string;
  targetLanguage: string;
  originalCues: readonly Cue[];
  translatedCues: readonly Cue[];
}

export interface SelectionRequest {
  text: string;
  kind: SelectionKind;
  context: string;
  translatedContext?: string;
  timestampMs: number;
  videoId: string;
  videoTitle?: string;
  sourceLanguage: string;
  targetLanguage: string;
}

export interface SelectionDeps {
  currentContext(): SelectionContext | null;
  onSelect(request: SelectionRequest, anchor: HTMLElement | null): void;
}

const CUE_ATTR = 'data-lc-cue';

export class SelectionController {
  private readonly cueByElement = new WeakMap<Element, Cue>();
  private root: HTMLElement | null = null;
  private listeners: (() => void)[] = [];
  private phraseGuardUntil = 0;
  private drag: { cueRoot: Element; startWord: HTMLElement; lastWord: HTMLElement } | null = null;

  constructor(private readonly deps: SelectionDeps) {}

  /** Attaches delegated listeners to the overlay line container. */
  attach(root: HTMLElement): void {
    this.detach();
    this.root = root;
    const doc = root.ownerDocument;
    const onClick = (event: Event) => this.handleClick(event);
    const onKeyDown = (event: Event) => this.handleKeyDown(event);
    const onMouseDown = (event: Event) => this.handleMouseDown(event);
    const onMouseMove = (event: Event) => this.handleMouseMove(event);
    const onMouseUp = (event: Event) => this.handleMouseUp(event);
    const onKeyUp = (event: Event) => this.handleNativeSelection(event);

    root.addEventListener('click', onClick);
    root.addEventListener('keydown', onKeyDown);
    root.addEventListener('mousedown', onMouseDown);
    root.addEventListener('mousemove', onMouseMove);
    doc.addEventListener('mouseup', onMouseUp);
    root.addEventListener('keyup', onKeyUp);

    this.listeners = [
      () => root.removeEventListener('click', onClick),
      () => root.removeEventListener('keydown', onKeyDown),
      () => root.removeEventListener('mousedown', onMouseDown),
      () => root.removeEventListener('mousemove', onMouseMove),
      () => doc.removeEventListener('mouseup', onMouseUp),
      () => root.removeEventListener('keyup', onKeyUp),
    ];
  }

  detach(): void {
    for (const off of this.listeners) off();
    this.listeners = [];
    this.root = null;
  }

  /** Builds clickable word spans for one cue inside its own container. */
  decorate(container: HTMLElement, cue: Cue, language: string): void {
    this.cueByElement.set(container, cue);
    container.setAttribute(CUE_ATTR, cue.id);
    container.replaceChildren();
    const doc = container.ownerDocument;
    for (const token of tokenize(cue.text, language)) {
      if (!token.isWord) {
        container.append(doc.createTextNode(token.text));
        continue;
      }
      const span = doc.createElement('span');
      span.className = 'lc-word';
      span.textContent = token.text;
      span.tabIndex = 0;
      span.setAttribute('role', 'button');
      span.setAttribute('aria-label', `Look up ${token.text}`);
      container.append(span);
    }
  }

  private handleClick(event: Event): void {
    if (Date.now() < this.phraseGuardUntil) return;
    const target = event.target as HTMLElement | null;
    const word = target?.closest('.lc-word') as HTMLElement | null;
    if (!word) return;
    const container = word.closest(`[${CUE_ATTR}]`);
    const cue = container ? this.cueByElement.get(container) : undefined;
    const text = word.textContent?.trim() ?? '';
    if (!cue || text === '') return;
    event.preventDefault();
    this.emit(text, 'word', cue, word);
  }

  private handleKeyDown(event: Event): void {
    const key = (event as KeyboardEvent).key;
    if (key !== 'Enter' && key !== ' ') return;
    const target = event.target as HTMLElement | null;
    if (!target?.classList.contains('lc-word')) return;
    event.preventDefault();
    this.handleClick({ target, preventDefault: () => undefined } as unknown as Event);
  }

  /**
   * Drag selection is computed from the pressed word to the released word inside
   * one cue. This works where native shadow-DOM selection does not, and keeps
   * the selection independent of the browser's own text selection.
   */
  private handleMouseDown(event: Event): void {
    const mouse = event as MouseEvent;
    if (mouse.button !== 0) return;
    const target = event.target as HTMLElement | null;
    const word = target?.closest('.lc-word') as HTMLElement | null;
    const cueRoot = word?.closest(`[${CUE_ATTR}]`) ?? null;
    if (!word || !cueRoot) {
      this.drag = null;
      return;
    }
    this.drag = { cueRoot, startWord: word, lastWord: word };
  }

  private handleMouseMove(event: Event): void {
    if (!this.drag) return;
    const mouse = event as MouseEvent;
    const element = this.elementFromPoint(mouse.clientX, mouse.clientY);
    const word = element?.closest('.lc-word') as HTMLElement | null;
    if (!word || word.closest(`[${CUE_ATTR}]`) !== this.drag.cueRoot) return;
    this.drag.lastWord = word;
  }

  private handleMouseUp(event: Event): void {
    const drag = this.drag;
    this.drag = null;
    if (!drag) {
      this.handleNativeSelection(event);
      return;
    }
    if (drag.startWord === drag.lastWord) return; // a plain click is handled by click
    const cue = this.cueByElement.get(drag.cueRoot);
    const text = phraseBetween(drag.cueRoot, drag.startWord, drag.lastWord);
    if (!cue || !isWithinSelectionBounds(text)) return;
    this.phraseGuardUntil = Date.now() + 250;
    this.emit(text, 'phrase', cue, drag.startWord);
  }

  private elementFromPoint(x: number, y: number): Element | null {
    const root = this.root;
    if (!root) return null;
    const shadow = root.getRootNode() as ShadowRoot & {
      elementFromPoint?: (x: number, y: number) => Element | null;
    };
    const fromShadow = shadow?.elementFromPoint?.(x, y);
    if (fromShadow) return fromShadow;
    return root.ownerDocument.elementFromPoint(x, y);
  }

  /** Fallback for browsers that create real shadow-DOM text selections. */
  private handleNativeSelection(event: Event): void {
    if ((event as KeyboardEvent).key === 'Escape') return;
    const root = this.root;
    if (!root) return;
    const shadow = root.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null };
    const selection = shadow.getSelection?.() ?? root.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;

    const range = selection.getRangeAt(0);
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;

    const startElement = elementOf(range.startContainer);
    const endElement = elementOf(range.endContainer);
    if (!startElement || !endElement) return;
    const startCue = startElement.closest(`[${CUE_ATTR}]`);
    const endCue = endElement.closest(`[${CUE_ATTR}]`);
    // Phrase must live inside exactly one caption cue of the original track.
    if (!startCue || startCue !== endCue) return;

    const cue = this.cueByElement.get(startCue);
    if (!cue) return;

    const text = collapseWhitespace(range.toString());
    if (!isWithinSelectionBounds(text)) return;
    this.phraseGuardUntil = Date.now() + 250;
    this.emit(text, 'phrase', cue, startCue instanceof HTMLElement ? startCue : null);
  }

  private emit(text: string, kind: SelectionKind, cue: Cue, anchor: HTMLElement | null): void {
    const context = this.deps.currentContext();
    if (!context) return;
    const translatedContext = translatedFor(context, cue);
    this.deps.onSelect(
      {
        text,
        kind,
        context: cue.text,
        ...(translatedContext ? { translatedContext } : {}),
        timestampMs: cue.startMs,
        videoId: context.videoId,
        ...(context.videoTitle ? { videoTitle: context.videoTitle } : {}),
        sourceLanguage: context.sourceLanguage,
        targetLanguage: context.targetLanguage,
      },
      anchor,
    );
  }
}

/** Text between two word spans inside one cue container, whitespace-normalized. */
function phraseBetween(container: Element, a: Element, b: Element): string {
  const nodes = [...container.childNodes];
  const first = nodes.indexOf(a);
  const second = nodes.indexOf(b);
  if (first < 0 || second < 0) return '';
  const from = Math.min(first, second);
  const to = Math.max(first, second);
  return collapseWhitespace(
    nodes
      .slice(from, to + 1)
      .map((node) => node.textContent ?? '')
      .join(''),
  );
}

function elementOf(node: Node): Element | null {
  if (node.nodeType === Node.ELEMENT_NODE) return node as Element;
  return node.parentElement;
}

/** Translated cues overlapping the original cue's time window. */
export function translatedFor(context: SelectionContext, cue: Cue): string | undefined {
  const overlapping = context.translatedCues.filter(
    (candidate) => candidate.startMs < cue.endMs && candidate.endMs > cue.startMs,
  );
  if (overlapping.length === 0) return undefined;
  const text = overlapping.map((candidate) => candidate.text).join('\n').trim();
  return text === '' ? undefined : text;
}
