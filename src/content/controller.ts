/**
 * Watch-page controller: wires session lifecycle, engine, renderer, selection,
 * dictionary popover, pause ownership and settings. One teardown path.
 */
import type { ActiveFrame, CaptionProvider, EngineStatus, PublicSettings } from '@/src/core/types';
import type { EngineStatusUpdate } from '@/src/captions/engine';
import { CaptionEngine } from '@/src/captions/engine';
import { WatchSessionManager, type WatchSession } from '@/src/youtube/navigation';
import { NativeCaptionGuard, isAdActive } from '@/src/youtube/player';
import { PageBridgeClient, createWindowTransport } from '@/src/youtube/bridge-client';
import { YouTubeCaptionProvider } from '@/src/youtube/provider';
import { PauseOwnership } from '@/src/youtube/playback-pause';
import { OverlayHost, PopoverHost } from '@/src/ui/overlay';
import { NativeRenderer } from '@/src/ui/native';
import { SelectionController } from '@/src/ui/word-selection';
import type { SelectionRequest } from '@/src/ui/word-selection';
import { DictionaryPopover, type PopoverSavePayload, type SaveResult } from '@/src/ui/dictionary-popover';
import { TranscriptPanel } from '@/src/ui/transcript';
import { vocabularyKey } from '@/src/core/keys';
import { tokenize } from '@/src/ui/tokenizer';
import type { Definition, LookupInput } from '@/src/core/types';
import type { RuntimeRequestError } from '@/src/extension/client';

export interface ContentClient {
  getSettings(): Promise<PublicSettings>;
  onSettingsChanged(callback: (settings: PublicSettings) => void): () => void;
  saveVocabulary(payload: PopoverSavePayload): Promise<{ duplicate: boolean }>;
  setPosition?(position: { x: number; y: number }): Promise<void>;
  openOptions?(panel: 'provider'): Promise<void>;
  getSavedDefinition?(query: {
    text: string;
    kind: 'word' | 'phrase';
    sourceLanguage: string;
    targetLanguage: string;
  }): Promise<Definition | null>;
  hasVocabulary?(keys: string[]): Promise<string[]>;
  lookup?(input: LookupInput): Promise<Definition>;
}

export interface ControllerOptions {
  client: ContentClient;
  document?: Document;
  window?: Window;
  location?: Location;
  providerFactory?: (bridge: PageBridgeClient) => CaptionProvider;
}

const READY: ReadonlySet<EngineStatus> = new Set<EngineStatus>(['ready-dual', 'ready-original', 'translation-unavailable']);
const RETRYABLE: ReadonlySet<EngineStatus> = new Set<EngineStatus>([
  'no-captions',
  'error',
  'translation-unavailable',
  'unsupported',
]);

export class ContentController {
  private readonly doc: Document;
  private readonly win: Window;
  private readonly overlay: OverlayHost;
  private readonly popoverHost: PopoverHost;
  private readonly guard: NativeCaptionGuard;
  private readonly pause = new PauseOwnership();
  private readonly sessions: WatchSessionManager;

  private renderer: NativeRenderer | null = null;
  private engine: CaptionEngine | null = null;
  private provider: CaptionProvider | null = null;
  private bridge: PageBridgeClient | null = null;
  private selection: SelectionController | null = null;
  private panelSelection: SelectionController | null = null;
  private popover: DictionaryPopover | null = null;
  private transcript: TranscriptPanel | null = null;
  private adObserver: MutationObserver | null = null;
  private settings: PublicSettings | null = null;
  private session: WatchSession | null = null;
  private lastFrame: ActiveFrame | null = null;
  /** Saved keys for the current language pair, used for opt-in highlighting. */
  private savedKeys = new Set<string>();
  private unsubscribers: (() => void)[] = [];
  private started = false;

  constructor(private readonly options: ControllerOptions) {
    this.doc = options.document ?? document;
    this.win = options.window ?? window;
    this.overlay = new OverlayHost(this.doc);
    this.popoverHost = new PopoverHost(this.doc);
    this.guard = new NativeCaptionGuard(this.doc);
    this.sessions = new WatchSessionManager(
      {
        onStart: (session) => void this.activate(session),
        onEnd: () => this.deactivate(),
        onVideoReplaced: (session) => void this.activate(session),
      },
      { document: this.doc, window: this.win, location: options.location ?? this.win.location },
    );
  }

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.settings = await this.options.client.getSettings().catch(() => null);
    this.unsubscribers.push(
      this.options.client.onSettingsChanged((settings) => {
        void this.onSettingsChanged(settings);
      }),
    );
    this.sessions.start();
  }

  stop(): void {
    this.started = false;
    for (const unsubscribe of this.unsubscribers) unsubscribe();
    this.unsubscribers = [];
    this.sessions.stop();
    this.deactivate();
  }

  private async onSettingsChanged(settings: PublicSettings): Promise<void> {
    this.settings = settings;
    if (!settings.enabled) {
      this.deactivate();
      return;
    }
    if (!this.session) {
      this.sessions.check();
      return;
    }
    if (!this.engine) {
      await this.activate(this.session);
      return;
    }
    this.renderer?.setSettings(settings);
    this.syncTranscript(settings);
    if (this.lastFrame) void this.refreshHighlights(this.lastFrame);
    if (!settings.hideNative) this.guard.restore();
    await this.engine.applySettings(settings);
  }

  private async activate(session: WatchSession): Promise<void> {
    this.deactivate();
    this.session = session;
    const settings = this.settings;
    if (!settings?.enabled) return;

    const bridge = new PageBridgeClient(createWindowTransport(this.win));
    const provider = this.options.providerFactory
      ? this.options.providerFactory(bridge)
      : new YouTubeCaptionProvider(bridge);
    const engine = new CaptionEngine(provider, {
      onStatus: (update) => this.onStatus(update),
      onFrame: (frame) => this.onFrame(frame),
    });
    const selection = new SelectionController({
      currentContext: () => this.selectionContext(),
      onSelect: (request, anchor) => {
        void this.openLookup(request, anchor);
      },
    });
    const renderer = new NativeRenderer(this.overlay, {
      decorate: (container, cue, language) => selection.decorate(container, cue, language),
      onPositionCommit: (position) => {
        void this.options.client.setPosition?.(position).catch(() => undefined);
      },
    });
    renderer.mount(session.root);
    renderer.setSettings(settings);

    const lines = this.overlay.root?.getElementById('lc-lines');
    if (lines) selection.attach(lines);

    this.popoverHost.mount(session.root);
    const popover = new DictionaryPopover(() => this.popoverHost.root, {
      ...(this.options.client.lookup ? { lookup: (input, signal) => this.lookupWithSignal(input, signal) } : {}),
      save: (payload) => this.saveFromPopover(payload),
      onOpen: () => {
        if (settings.autoPauseOnLookup && this.session) {
          this.pause.take(this.session.video, this.session.videoId);
        }
      },
      onClose: () => {
        this.pause.release({
          autoResume: this.settings?.autoResumeAfterLookup ?? false,
          sessionId: this.session?.videoId ?? null,
          video: this.session?.video ?? null,
        });
      },
      ...(this.options.client.openOptions
        ? { onConfigureProvider: () => void this.options.client.openOptions?.('provider').catch(() => undefined) }
        : {}),
    });

    this.bridge = bridge;
    this.provider = provider;
    this.engine = engine;
    this.renderer = renderer;
    this.selection = selection;
    this.popover = popover;
    this.lastFrame = null;

    this.syncTranscript(settings);

    this.observeAds(session.root);
    await engine.start({ videoId: session.videoId, video: session.video }, settings);
  }

  private onFrame(frame: ActiveFrame): void {
    this.lastFrame = frame;
    this.renderer?.update(frame);
    const video = this.session?.video;
    if (this.transcript && video) this.transcript.updateFrame(frame, Math.round(video.currentTime * 1000));
    void this.refreshHighlights(frame);
  }

  /** One batched membership query per rendered cue change, never per word tick. */
  private async refreshHighlights(frame: ActiveFrame): Promise<void> {
    const settings = this.settings;
    const selection = this.engine?.tracks.selection;
    if (!settings?.highlightSaved || !selection?.source || !this.options.client.hasVocabulary) return;

    const sourceLanguage = selection.source.language;
    const targetLanguage = selection.target?.language ?? settings.targetLanguage;
    const words = new Set<string>();
    for (const cue of frame.original) {
      for (const token of tokenize(cue.text, sourceLanguage)) {
        if (token.isWord) words.add(token.text);
      }
    }
    if (words.size === 0) {
      this.savedKeys.clear();
      this.applyHighlights(sourceLanguage, targetLanguage);
      return;
    }
    const keys = [...words].map((text) => vocabularyKey({ sourceLanguage, targetLanguage, kind: 'word', text }));
    try {
      const found = await this.options.client.hasVocabulary(keys);
      this.savedKeys = new Set(found);
      this.applyHighlights(sourceLanguage, targetLanguage);
    } catch {
      // Highlighting is cosmetic; a failed membership check is not an error state.
    }
  }

  private applyHighlights(sourceLanguage: string, targetLanguage: string): void {
    const root = this.overlay.root;
    if (!root) return;
    const enabled = this.settings?.highlightSaved ?? false;
    for (const element of root.querySelectorAll<HTMLElement>('.lc-word')) {
      if (!enabled) {
        element.classList.remove('lc-word--saved');
        continue;
      }
      const text = element.textContent ?? '';
      const key = vocabularyKey({ sourceLanguage, targetLanguage, kind: 'word', text });
      element.classList.toggle('lc-word--saved', this.savedKeys.has(key));
    }
  }

  /** Mounts or removes the transcript panel for the current layout. */
  private syncTranscript(settings: PublicSettings): void {
    const session = this.session;
    if (!session) return;
    if (settings.layout !== 'transcript') {
      this.transcript?.destroy();
      this.transcript = null;
      this.panelSelection?.detach();
      this.panelSelection = null;
      return;
    }
    if (this.transcript) {
      this.transcript.setSettings(settings);
      return;
    }
    const panel = new TranscriptPanel(this.doc, {
      onSeek: (timestampMs) => {
        const video = this.session?.video;
        if (!video) return;
        video.currentTime = timestampMs / 1000;
        this.engine?.refresh(true);
      },
      decorate: (container, cue, language) => this.panelSelection?.decorate(container, cue, language),
    });
    panel.mount();
    panel.setSettings(settings);
    this.transcript = panel;

    const panelSelection = new SelectionController({
      currentContext: () => this.selectionContext(),
      onSelect: (request, anchor) => this.popover?.open(request, anchor),
    });
    const rowsContainer = panel.element?.querySelector<HTMLElement>('.lc-transcript-rows');
    if (rowsContainer) panelSelection.attach(rowsContainer);
    this.panelSelection = panelSelection;

    const cues = this.engine?.loadedCues();
    if (cues) panel.setTracks(cues.original, cues.translated);
  }

  private selectionContext() {
    const session = this.session;
    const frame = this.lastFrame;
    const selection = this.engine?.tracks.selection;
    if (!session || !frame || !selection?.source) return null;
    return {
      videoId: session.videoId,
      ...(session.title ? { videoTitle: session.title } : {}),
      sourceLanguage: selection.source.language,
      targetLanguage: selection.target?.language ?? this.settings?.targetLanguage ?? 'id',
      originalCues: frame.original,
      translatedCues: frame.translated,
    };
  }

  /**
   * Re-checks the current video: used by the overlay "Recheck" button and by the
   * popup, for the case where the player response was not ready at first attempt.
   */
  async refresh(): Promise<void> {
    const session = this.session;
    if (!session) {
      this.sessions.check();
      return;
    }
    if (!this.engine) {
      await this.activate(session);
      return;
    }
    await this.engine.retry();
  }

  /**
   * A word saved before opens with its stored meaning and explanation, so the
   * provider is not asked again for something already answered.
   */
  private async openLookup(request: SelectionRequest, anchor: HTMLElement | null): Promise<void> {
    let seed: Definition | null;
    try {
      seed =
        (await this.options.client.getSavedDefinition?.({
          text: request.text,
          kind: request.kind,
          sourceLanguage: request.sourceLanguage,
          targetLanguage: request.targetLanguage,
        })) ?? null;
    } catch {
      seed = null;
    }
    this.popover?.open(request, anchor, seed);
  }

  private async lookupWithSignal(input: LookupInput, _signal: AbortSignal): Promise<Definition> {
    const lookup = this.options.client.lookup;
    if (!lookup) throw new Error('No dictionary provider configured');
    return lookup(input);
  }

  private async saveFromPopover(payload: PopoverSavePayload): Promise<SaveResult> {
    try {
      const result = await this.options.client.saveVocabulary(payload);
      this.savedKeys.add(
        vocabularyKey({
          sourceLanguage: payload.sourceLanguage,
          targetLanguage: payload.targetLanguage,
          kind: payload.kind,
          text: payload.text,
        }),
      );
      this.applyHighlights(payload.sourceLanguage, payload.targetLanguage);
      return { status: 'saved', duplicate: result.duplicate };
    } catch (error) {
      const typed = error as RuntimeRequestError;
      return {
        status: 'failed',
        code: typed?.code ?? 'INVALID_RESPONSE',
        message: error instanceof Error ? error.message : 'Unable to save',
      };
    }
  }

  private onStatus(update: EngineStatusUpdate): void {
    const renderer = this.renderer;
    const session = this.session;
    if (!renderer || !session || !this.settings) return;

    const retry = RETRYABLE.has(update.status) ? () => void this.refresh() : null;

    if (READY.has(update.status)) {
      if (this.transcript) {
        const cues = this.engine?.loadedCues();
        if (cues) this.transcript.setTracks(cues.original, cues.translated);
      }
      if (this.settings.hideNative) this.guard.hide(session.root);
      const notice = update.status === 'translation-unavailable' ? (update.notice ?? null) : null;
      renderer.setNotice(notice, notice ? retry : null);
      return;
    }

    // Never hide native captions before a usable track is rendered.
    this.guard.restore();
    if (update.status === 'loading' || update.status === 'idle' || update.status === 'disabled') {
      renderer.setNotice(null);
      return;
    }
    if (update.status === 'ad-suspended') {
      renderer.setNotice(null);
      renderer.update({ videoId: session.videoId, original: [], translated: [] });
      return;
    }
    renderer.setNotice(update.notice ?? null, retry);
    renderer.update({ videoId: session.videoId, original: [], translated: [] });
  }

  private observeAds(root: HTMLElement): void {
    this.adObserver?.disconnect();
    if (typeof MutationObserver === 'undefined') return;
    this.adObserver = new MutationObserver(() => {
      if (!this.engine || !this.session) return;
      if (isAdActive(root)) {
        this.popover?.close();
        this.pause.clear();
        this.engine.suspend();
      } else {
        this.engine.resume();
      }
    });
    this.adObserver.observe(root, { attributes: true, attributeFilter: ['class'] });
  }

  private deactivate(): void {
    this.adObserver?.disconnect();
    this.adObserver = null;
    this.popover?.destroy();
    this.popover = null;
    this.transcript?.destroy();
    this.transcript = null;
    this.selection?.detach();
    this.selection = null;
    this.panelSelection?.detach();
    this.panelSelection = null;
    this.popoverHost.destroy();
    this.pause.clear();
    this.engine?.destroy();
    this.engine = null;
    this.renderer?.destroy();
    this.renderer = null;
    this.bridge?.dispose();
    this.bridge = null;
    this.provider?.dispose();
    this.provider = null;
    this.guard.restore();
    this.lastFrame = null;
    this.session = null;
  }
}
