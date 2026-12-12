/**
 * Dictionary popover: local-first. Shows the selected text,
 * frozen context, optional translation, and lets the user save a meaning even
 * with no provider configured. Saving is always explicit.
 */
import type { Definition, LookupInput, SelectionKind } from '@/src/core/types';
import type { SelectionRequest } from '@/src/ui/word-selection';
import { LIMITS } from '@/src/utils/limits';
import { createIcon } from '@/src/extension/icons';

export interface PopoverSavePayload {
  text: string;
  kind: SelectionKind;
  sourceLanguage: string;
  targetLanguage: string;
  context: string;
  translatedContext?: string;
  timestampMs: number;
  videoId: string;
  videoTitle?: string;
  meaning: string;
  /** Full definition to persist, so an AI explanation is stored with the word. */
  definition?: Definition;
}

export type SaveResult =
  | { status: 'saved'; duplicate: boolean }
  | { status: 'failed'; code: string; message: string };

export interface PopoverDeps {
  /** Optional configured dictionary lookup; already gated by consent + provider. */
  lookup?: (input: LookupInput, signal: AbortSignal) => Promise<Definition>;
  save: (payload: PopoverSavePayload) => Promise<SaveResult>;
  onOpen?: () => void;
  onClose?: () => void;
  /** Opens the AI Provider settings menu; only used while no provider is set. */
  onConfigureProvider?: () => void;
}

const NO_PROVIDER_HINT = 'Type the meaning yourself.';

export class DictionaryPopover {
  private panel: HTMLElement | null = null;
  private titleEl: HTMLElement | null = null;
  private contextEl: HTMLElement | null = null;
  private translationEl: HTMLElement | null = null;
  private input: HTMLInputElement | null = null;
  private saveButton: HTMLButtonElement | null = null;
  private statusEl: HTMLElement | null = null;
  private providerHint: HTMLElement | null = null;
  private closeButton: HTMLButtonElement | null = null;
  private current: SelectionRequest | null = null;
  private seed: Definition | null = null;
  private lookedUp: Definition | null = null;
  private anchor: HTMLElement | null = null;
  private lookupId = 0;
  private abort: AbortController | null = null;
  private saving = false;
  private saved = false;
  private cleanup: (() => void)[] = [];

  constructor(
    private readonly getRoot: () => ShadowRoot | null,
    private readonly deps: PopoverDeps,
  ) {}

  get isOpen(): boolean {
    return this.panel !== null && this.panel.hidden === false;
  }

  /**
   * Opens for a selection. `seed` is a definition already saved for this word:
   * the meaning is pre-filled (and protected from accidental edits until focused)
   * and no lookup is made, so a word saved before never hits the provider again.
   */
  open(request: SelectionRequest, anchor: HTMLElement | null, seed: Definition | null = null): void {
    const shadow = this.getRoot();
    if (!shadow) return;
    if (!this.panel) this.build(shadow);
    this.current = request;
    this.anchor = anchor;
    this.seed = seed;
    this.lookedUp = null;
    this.saved = false;
    this.saving = false;

    if (this.titleEl) this.titleEl.textContent = request.text;
    if (this.contextEl) this.contextEl.textContent = request.context;
    if (this.translationEl) {
      this.translationEl.textContent = request.translatedContext ?? '';
      this.translationEl.hidden = !request.translatedContext;
    }
    if (this.input) {
      this.input.value = seed?.translation ?? '';
      // Pre-filled from the saved entry: readable at a glance, still editable.
      this.input.readOnly = Boolean(seed);
      this.input.dataset.prefilled = String(Boolean(seed));
    }
    if (this.saveButton) this.saveButton.disabled = false;
    if (seed) {
      this.setStatus(seed.explanation ?? (seed.provider === 'ai' ? 'From your vocabulary' : 'Saved meaning'));
    } else {
      this.setStatus(this.deps.lookup ? 'Looking up…' : NO_PROVIDER_HINT);
    }
    if (this.providerHint) this.providerHint.hidden = Boolean(this.deps.lookup) || !this.deps.onConfigureProvider;
    if (this.panel) this.panel.hidden = false;
    this.anchor?.setAttribute('aria-expanded', 'true');
    this.deps.onOpen?.();

    if (!seed && this.deps.lookup) void this.runLookup(request);

    // Seeded: focus the dialog, not the field, so the stored meaning is not
    // replaced by the first keystroke. Tab or click unlocks the field.
    if (seed && this.panel) this.panel.focus();
    else this.input?.focus();
    this.installKeyHandler();
  }

  close(): void {
    this.lookupId += 1;
    this.abort?.abort();
    this.abort = null;
    if (this.panel) this.panel.hidden = true;
    this.anchor?.setAttribute('aria-expanded', 'false');
    this.anchor?.focus?.();
    this.anchor = null;
    this.current = null;
    this.removeKeyHandler();
    this.deps.onClose?.();
  }

  destroy(): void {
    this.removeKeyHandler();
    this.panel?.remove();
    this.panel = null;
    this.titleEl = null;
    this.contextEl = null;
    this.translationEl = null;
    this.input = null;
    this.saveButton = null;
    this.statusEl = null;
    this.providerHint = null;
    this.closeButton = null;
    this.anchor = null;
    this.current = null;
  }

  private build(shadow: ShadowRoot): void {
    const doc = shadow.ownerDocument;
    const panel = doc.createElement('div');
    panel.className = 'lc-popover';
    panel.hidden = true;
    panel.tabIndex = -1;
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Dictionary lookup');

    const title = doc.createElement('h3');
    title.id = 'lc-popover-title';
    const context = doc.createElement('p');
    context.className = 'lc-popover-context';
    const translation = doc.createElement('p');
    translation.className = 'lc-popover-translation';
    translation.hidden = true;

    const label = doc.createElement('label');
    label.textContent = 'Meaning';
    label.htmlFor = 'lc-popover-meaning';
    const input = doc.createElement('input');
    input.type = 'text';
    input.id = 'lc-popover-meaning';
    input.maxLength = LIMITS.translationMax;
    input.autocomplete = 'off';

    const actions = doc.createElement('div');
    actions.className = 'lc-popover-actions';
    const saveButton = doc.createElement('button');
    saveButton.type = 'button';
    saveButton.textContent = 'Save word';
    saveButton.dataset.tone = 'primary';
    saveButton.addEventListener('click', () => void this.onSave());
    const closeButton = doc.createElement('button');
    closeButton.type = 'button';
    closeButton.className = 'lc-popover-close';
    closeButton.setAttribute('aria-label', 'Close');
    closeButton.title = 'Close';
    closeButton.append(createIcon('close'));
    closeButton.addEventListener('click', () => this.close());
    actions.append(saveButton, closeButton);

    const status = doc.createElement('div');
    status.className = 'lc-popover-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');

    const providerHint = doc.createElement('p');
    providerHint.className = 'lc-popover-linkline';
    providerHint.hidden = true;
    const providerLink = doc.createElement('button');
    providerLink.type = 'button';
    providerLink.className = 'lc-popover-link';
    providerLink.textContent = 'Set up AI Provider';
    providerLink.addEventListener('click', () => this.deps.onConfigureProvider?.());
    providerHint.append(providerLink, doc.createTextNode(' for automatic meaning'));

    panel.append(title, context, translation, label, input, actions, providerHint, status);
    shadow.append(panel);

    this.panel = panel;
    this.titleEl = title;
    this.contextEl = context;
    this.translationEl = translation;
    this.input = input;
    this.saveButton = saveButton;
    this.closeButton = closeButton;
    this.statusEl = status;
    this.providerHint = providerHint;

    input.addEventListener('focus', () => {
      // Pre-filled from vocabulary: editable as soon as the user means to edit.
      input.readOnly = false;
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        void this.onSave();
      }
    });
  }

  private installKeyHandler(): void {
    this.removeKeyHandler();
    const doc = this.panel?.ownerDocument;
    if (!doc) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && this.isOpen) {
        event.stopPropagation();
        this.close();
      }
    };
    doc.addEventListener('keydown', onKey, true);
    this.cleanup.push(() => doc.removeEventListener('keydown', onKey, true));
  }

  private removeKeyHandler(): void {
    for (const off of this.cleanup) off();
    this.cleanup = [];
  }

  private async runLookup(request: SelectionRequest): Promise<void> {
    const lookup = this.deps.lookup;
    if (!lookup) return;
    this.lookupId += 1;
    const id = this.lookupId;
    this.abort?.abort();
    const controller = new AbortController();
    this.abort = controller;
    try {
      const definition = await lookup(
        {
          text: request.text,
          kind: request.kind,
          sourceLanguage: request.sourceLanguage,
          targetLanguage: request.targetLanguage,
          context: request.context,
          ...(request.translatedContext ? { translatedContext: request.translatedContext } : {}),
        },
        controller.signal,
      );
      if (id !== this.lookupId) return; // stale response
      this.lookedUp = definition;
      if (this.input && this.input.value.trim() === '') this.input.value = definition.translation.slice(0, LIMITS.translationMax);
      this.setStatus(definition.explanation ?? definition.translation);
    } catch (error) {
      if (id !== this.lookupId) return;
      const message = error instanceof Error ? error.message : 'Lookup failed';
      this.setStatus(message, 'error');
    }
  }

  private async onSave(): Promise<void> {
    const request = this.current;
    if (!request || this.saving || this.saved) return;
    this.saving = true;
    if (this.saveButton) this.saveButton.disabled = true;
    this.setStatus('Saving…');
    try {
      const result = await this.deps.save({
        text: request.text,
        kind: request.kind,
        sourceLanguage: request.sourceLanguage,
        targetLanguage: request.targetLanguage,
        context: request.context,
        ...(request.translatedContext ? { translatedContext: request.translatedContext } : {}),
        timestampMs: request.timestampMs,
        videoId: request.videoId,
        ...(request.videoTitle ? { videoTitle: request.videoTitle } : {}),
        meaning: this.input?.value.trim() ?? '',
        ...(this.definitionForSave() ? { definition: this.definitionForSave() as Definition } : {}),
      });
      if (result.status === 'saved') {
        this.saved = true;
        this.setStatus(result.duplicate ? 'Already saved' : 'Saved to vocabulary');
      } else {
        this.setStatus(result.message, 'error');
      }
    } catch (error) {
      this.setStatus(error instanceof Error ? error.message : 'Unable to save', 'error');
    } finally {
      this.saving = false;
      if (this.saveButton) this.saveButton.disabled = this.saved;
    }
  }

  /** The definition to persist: saved seed or AI result, with the edited meaning. */
  private definitionForSave(): Definition | undefined {
    const base = this.seed ?? this.lookedUp;
    const translation = this.input?.value.trim() ?? '';
    if (!base) return translation === '' ? undefined : { translation, provider: 'manual' };
    return {
      ...base,
      translation: translation !== '' ? translation : base.translation,
    };
  }

  private setStatus(message: string, tone: 'info' | 'error' = 'info'): void {
    if (!this.statusEl) return;
    this.statusEl.textContent = message;
    this.statusEl.dataset.tone = tone;
  }
}
