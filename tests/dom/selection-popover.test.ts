/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { OverlayHost } from '@/src/ui/overlay';
import { SelectionController, type SelectionRequest } from '@/src/ui/word-selection';
import { DictionaryPopover } from '@/src/ui/dictionary-popover';
import type { Cue } from '@/src/core/types';

const cue = (over: Partial<Cue> = {}): Cue => ({
  id: 'c0-0',
  startMs: 1000,
  endMs: 3000,
  text: 'Learning requires consistency.',
  ...over,
});

function setupSelection(contextText = 'Belajar membutuhkan konsistensi.') {
  const host = new OverlayHost(document);
  document.body.innerHTML = '<div id="player"></div>';
  host.mount(document.getElementById('player') as HTMLElement);
  const lines = host.root?.getElementById('lc-lines') as HTMLElement;
  const requests: SelectionRequest[] = [];
  const controller = new SelectionController({
    currentContext: () => ({
      videoId: 'aaaaaaaaaaa',
      videoTitle: 'Fixture',
      sourceLanguage: 'en',
      targetLanguage: 'id',
      originalCues: [cue()],
      translatedCues: [cue({ id: 't0', startMs: 1000, endMs: 2500, text: contextText })],
    }),
    onSelect: (request) => requests.push(request),
  });
  controller.attach(lines);

  const container = document.createElement('span');
  lines.append(container);
  controller.decorate(container, cue(), 'en');
  return { host, lines, controller, requests, container };
}

describe('SelectionController', () => {
  it('renders word spans that reconstruct the caption text', () => {
    const { container } = setupSelection();
    expect(container.textContent).toBe('Learning requires consistency.');
    expect(container.querySelectorAll('.lc-word')).toHaveLength(3);
  });

  it('emits a frozen word selection with context and timing', () => {
    const { container, requests } = setupSelection();
    const word = container.querySelector('.lc-word') as HTMLElement;
    word.click();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      text: 'Learning',
      kind: 'word',
      context: 'Learning requires consistency.',
      timestampMs: 1000,
      videoId: 'aaaaaaaaaaa',
      sourceLanguage: 'en',
      targetLanguage: 'id',
      translatedContext: 'Belajar membutuhkan konsistensi.',
    });
  });

  it('supports keyboard activation of a word', () => {
    const { container, requests } = setupSelection();
    const word = container.querySelectorAll('.lc-word')[2] as HTMLElement;
    word.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(requests[0]?.text).toBe('consistency');
  });

});

function setupPopover() {
  document.body.innerHTML = '<div id="player"></div>';
  const host = new OverlayHost(document);
  host.mount(document.getElementById('player') as HTMLElement);
  const anchor = document.createElement('button');
  anchor.setAttribute('aria-expanded', 'false');
  document.body.append(anchor);
  const saved: unknown[] = [];
  let opened = 0;
  let closed = 0;
  const popover = new DictionaryPopover(() => host.root, {
    save: async (payload) => {
      saved.push(payload);
      return { status: 'saved', duplicate: false };
    },
    onOpen: () => (opened += 1),
    onClose: () => (closed += 1),
  });
  return {
    host,
    anchor,
    popover,
    saved,
    opened: () => opened,
    closed: () => closed,
  };
}

const request = (over: Partial<SelectionRequest> = {}): SelectionRequest => ({
  text: 'consistency',
  kind: 'word',
  context: 'Learning requires consistency.',
  translatedContext: 'Belajar membutuhkan konsistensi.',
  timestampMs: 1000,
  videoId: 'aaaaaaaaaaa',
  videoTitle: 'Fixture',
  sourceLanguage: 'en',
  targetLanguage: 'id',
  ...over,
});

describe('DictionaryPopover with a saved definition', () => {
  function setupSaved() {
    document.body.innerHTML = '<div id="player"></div>';
    const host = new OverlayHost(document);
    host.mount(document.getElementById('player') as HTMLElement);
    const saved: unknown[] = [];
    let lookups = 0;
    const popover = new DictionaryPopover(() => host.root, {
      lookup: async () => {
        lookups += 1;
        return { translation: 'from-ai', provider: 'ai' };
      },
      save: async (payload) => {
        saved.push(payload);
        return { status: 'saved', duplicate: false };
      },
    });
    return { host, popover, saved, lookups: () => lookups };
  }

  it('pre-fills the saved meaning and skips the provider', async () => {
    const { host, popover, lookups } = setupSaved();
    popover.open(request(), null, {
      translation: 'konsistensi',
      provider: 'ai',
      explanation: 'Staying the same over time.',
    });
    const input = host.root?.getElementById('lc-popover-meaning') as HTMLInputElement;
    expect(input.value).toBe('konsistensi');
    expect(input.readOnly).toBe(true);
    expect(host.root?.querySelector('.lc-popover-status')?.textContent).toBe('Staying the same over time.');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(lookups()).toBe(0);

    input.focus();
    expect(input.readOnly).toBe(false);
  });

  it('saves the AI explanation with the word, even when the meaning is edited', async () => {
    const { host, popover, saved } = setupSaved();
    popover.open(request(), null, {
      translation: 'konsistensi',
      provider: 'ai',
      explanation: 'Staying the same over time.',
      synonyms: ['steadiness'],
    });
    const input = host.root?.getElementById('lc-popover-meaning') as HTMLInputElement;
    input.focus();
    input.value = 'kestabilan';
    (host.root?.querySelector('.lc-popover button[data-tone="primary"]') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(saved[0]).toMatchObject({
      meaning: 'kestabilan',
      definition: {
        translation: 'kestabilan',
        provider: 'ai',
        explanation: 'Staying the same over time.',
        synonyms: ['steadiness'],
      },
    });
  });

  it('stores a typed meaning as a manual definition when nothing was saved', async () => {
    const { host, popover, saved } = setupSaved();
    popover.open(request(), null);
    const input = host.root?.getElementById('lc-popover-meaning') as HTMLInputElement;
    input.value = 'konsistensi';
    (host.root?.querySelector('.lc-popover button[data-tone="primary"]') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(saved[0]).toMatchObject({ definition: { translation: 'konsistensi', provider: 'manual' } });
  });
});

describe('DictionaryPopover', () => {
  it('opens with the frozen selection and manual-entry hint', () => {
    const { popover, anchor, host, opened } = setupPopover();
    popover.open(request(), anchor);
    const panel = host.root?.querySelector('.lc-popover') as HTMLElement;
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector('h3')?.textContent).toBe('consistency');
    expect(panel.textContent).toContain('Belajar membutuhkan konsistensi.');
    expect(panel.textContent).toContain('Type the meaning yourself.');
    expect(opened()).toBe(1);
    expect(anchor.getAttribute('aria-expanded')).toBe('true');
  });

  it('offers a small AI Provider link only when none is configured', () => {
    const { popover, anchor, host } = setupPopover();
    popover.open(request(), anchor);
    const hint = host.root?.querySelector('.lc-popover-linkline') as HTMLElement;
    expect(hint.hidden).toBe(true);

    document.body.innerHTML = '<div id="player"></div>';
    const configuredHost = new OverlayHost(document);
    configuredHost.mount(document.getElementById('player') as HTMLElement);
    let opened = 0;
    const configured = new DictionaryPopover(() => configuredHost.root, {
      lookup: async () => ({ translation: 'konsistensi', provider: 'ai' }),
      save: async () => ({ status: 'saved', duplicate: false }),
      onConfigureProvider: () => {
        opened += 1;
      },
    });
    configured.open(request(), null);
    const link = configuredHost.root?.querySelector('.lc-popover-link') as HTMLButtonElement;
    expect(link.textContent).toBe('Set up AI Provider');
    link.click();
    expect(opened).toBe(1);
  });

  it('saves the meaning explicitly and reports the saved state', async () => {
    const { popover, anchor, host, saved } = setupPopover();
    popover.open(request(), anchor);
    const input = host.root?.getElementById('lc-popover-meaning') as HTMLInputElement;
    input.value = 'konsistensi';
    (host.root?.querySelector('.lc-popover button[data-tone="primary"]') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ text: 'consistency', meaning: 'konsistensi', timestampMs: 1000 });
    const status = host.root?.querySelector('.lc-popover-status') as HTMLElement;
    expect(status.textContent).toBe('Saved to vocabulary');

    // A second click must not save twice.
    (host.root?.querySelector('.lc-popover button[data-tone="primary"]') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(saved).toHaveLength(1);
  });

  it('saves without any meaning (manual fallback)', async () => {
    const { popover, anchor, saved } = setupPopover();
    popover.open(request(), anchor);
    (document.querySelector('.lc-popover') as HTMLElement | null)?.remove();
    popover.destroy();
    const fresh = setupPopover();
    fresh.popover.open(request(), fresh.anchor);
    (fresh.host.root?.querySelector('.lc-popover button[data-tone="primary"]') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fresh.saved[0]).toMatchObject({ meaning: '' });
    void saved;
  });

  it('closes on Escape and returns focus to the anchor', () => {
    const { popover, anchor, host, closed } = setupPopover();
    popover.open(request(), anchor);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const panel = host.root?.querySelector('.lc-popover') as HTMLElement;
    expect(panel.hidden).toBe(true);
    expect(closed()).toBe(1);
    expect(document.activeElement).toBe(anchor);
  });

  it('reports a save failure without claiming success', async () => {
    document.body.innerHTML = '<div id="player"></div>';
    const host = new OverlayHost(document);
    host.mount(document.getElementById('player') as HTMLElement);
    const popover = new DictionaryPopover(() => host.root, {
      save: async () => ({ status: 'failed', code: 'QUOTA', message: 'Vocabulary is full' }),
    });
    popover.open(request(), null);
    (host.root?.querySelector('.lc-popover button[data-tone="primary"]') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const status = host.root?.querySelector('.lc-popover-status') as HTMLElement;
    expect(status.textContent).toBe('Vocabulary is full');
    expect(status.dataset.tone).toBe('error');
  });

  it('drops stale lookup responses', async () => {
    document.body.innerHTML = '<div id="player"></div>';
    const host = new OverlayHost(document);
    host.mount(document.getElementById('player') as HTMLElement);
    const resolvers: ((value: { translation: string; provider: 'ai' }) => void)[] = [];
    const popover = new DictionaryPopover(() => host.root, {
      lookup: () =>
        new Promise((resolve) => {
          resolvers.push(resolve as (value: { translation: string; provider: 'ai' }) => void);
        }),
      save: async () => ({ status: 'saved', duplicate: false }),
    });

    popover.open(request({ text: 'first' }), null);
    popover.close();
    popover.open(request({ text: 'second' }), null);
    resolvers[0]?.({ translation: 'stale', provider: 'ai' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const input = host.root?.getElementById('lc-popover-meaning') as HTMLInputElement;
    expect(input.value).toBe('');

    resolvers[1]?.({ translation: 'konsistensi', provider: 'ai' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(input.value).toBe('konsistensi');
  });
});
