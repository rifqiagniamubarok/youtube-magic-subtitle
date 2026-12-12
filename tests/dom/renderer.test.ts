/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { OverlayHost, findOverlayHosts } from '@/src/ui/overlay';
import { NativeRenderer } from '@/src/ui/native';
import type { ActiveFrame, Cue, PublicSettings } from '@/src/core/types';

const cue = (id: string, text: string): Cue => ({ id, startMs: 0, endMs: 1000, text });

const frame = (original: Cue[], translated: Cue[] = []): ActiveFrame => ({
  videoId: 'aaaaaaaaaaa',
  original,
  translated,
});

const settings = (over: Partial<PublicSettings> = {}): PublicSettings => ({
  schemaVersion: 1,
  enabled: true,
  layout: 'native',
  subtitleMode: 'dual',
  sourceLanguage: 'auto',
  targetLanguage: 'id',
  autoPauseOnLookup: true,
  autoResumeAfterLookup: false,
  hideNative: true,
  primaryFontPx: 24,
  secondaryFontPx: 18,
  primaryColor: '#ffffff',
  secondaryColor: '#ffe082',
  backgroundOpacity: 0.7,
  position: { x: 0.5, y: 1 },
  followTranscript: true,
  highlightSaved: false,
  ...over,
});

function mount() {
  document.body.innerHTML = `<div id="player" class="html5-video-player" style="position:relative"><video></video></div>`;
  const playerRoot = document.getElementById('player') as HTMLElement;
  const host = new OverlayHost(document);
  const renderer = new NativeRenderer(host);
  renderer.mount(playerRoot);
  const primary = host.root?.getElementById('lc-primary') as HTMLElement;
  const secondary = host.root?.getElementById('lc-secondary') as HTMLElement;
  return { playerRoot, host, renderer, primary, secondary };
}

describe('OverlayHost', () => {
  it('mounts a shadow host inside the player element, not on body', () => {
    const { playerRoot, host } = mount();
    expect(findOverlayHosts(document)).toHaveLength(1);
    expect(playerRoot.querySelector('[data-linguacaption-overlay]')).not.toBeNull();
    expect(document.body.querySelector(':scope > [data-linguacaption-overlay]')).toBeNull();
    expect(host.root).not.toBeNull();
    expect(host.root?.querySelector('style')).not.toBeNull();
  });

  it('does not duplicate the host on repeated mounts', () => {
    const { playerRoot, host, renderer } = mount();
    renderer.mount(playerRoot);
    renderer.mount(playerRoot);
    expect(findOverlayHosts(document)).toHaveLength(1);
    expect(host.isAttachedTo(playerRoot)).toBe(true);
  });

  it('remounts onto a replaced player element and leaves one host', () => {
    const { host } = mount();
    document.body.innerHTML = `<div id="player2" class="html5-video-player"><video></video></div>`;
    const next = document.getElementById('player2') as HTMLElement;
    host.mount(next);
    expect(findOverlayHosts(document)).toHaveLength(1);
    expect(host.isAttachedTo(next)).toBe(true);
  });

  it('destroys cleanly', () => {
    const { host } = mount();
    host.destroy();
    expect(findOverlayHosts(document)).toHaveLength(0);
    expect(host.root).toBeNull();
  });
});

describe('NativeRenderer', () => {
  it('renders both lines in dual mode and keeps gaps blank', () => {
    const { renderer, primary, secondary } = mount();
    renderer.setSettings(settings());
    renderer.update(frame([cue('a', 'Hello')], [cue('b', 'Halo')]));
    expect(primary.textContent).toBe('Hello');
    expect(secondary.textContent).toBe('Halo');

    renderer.update(frame([], []));
    expect(primary.textContent).toBe('');
    expect(secondary.textContent).toBe('');
  });

  it('never parses caption text as HTML', () => {
    const { renderer, primary } = mount();
    renderer.setSettings(settings());
    renderer.update(frame([cue('a', '<img src=x onerror="alert(1)">')]));
    expect(primary.textContent).toBe('<img src=x onerror="alert(1)">');
    expect(primary.querySelector('img')).toBeNull();
  });

  it('renders only the original line in original mode', () => {
    const { renderer, primary, secondary } = mount();
    renderer.setSettings(settings({ subtitleMode: 'original' }));
    renderer.update(frame([cue('a', 'Hello')], [cue('b', 'Halo')]));
    expect(primary.textContent).toBe('Hello');
    expect(secondary.textContent).toBe('');
  });

  it('renders the target line in translated mode and falls back to the original', () => {
    const { renderer, primary, secondary } = mount();
    renderer.setSettings(settings({ subtitleMode: 'translated' }));
    renderer.update(frame([cue('a', 'Hello')], [cue('b', 'Halo')]));
    expect(primary.textContent).toBe('');
    expect(secondary.textContent).toBe('Halo');

    renderer.update(frame([cue('a', 'Hello')], []));
    expect(primary.textContent).toBe('Hello');
    expect(secondary.textContent).toBe('');
  });

  it('does not duplicate identical source and target lines', () => {
    const { renderer, primary, secondary } = mount();
    renderer.setSettings(settings());
    renderer.update(frame([cue('a', 'Sama')], [cue('b', 'Sama')]));
    expect(primary.textContent).toBe('Sama');
    expect(secondary.textContent).toBe('');
  });

  it('joins overlapping cues with line breaks', () => {
    const { renderer, primary } = mount();
    renderer.setSettings(settings());
    renderer.update(frame([cue('a', 'one'), cue('b', 'two')]));
    expect(primary.textContent).toBe('one\ntwo');
  });

  it('shows and clears a status notice', () => {
    const { host, renderer } = mount();
    const status = host.root?.getElementById('lc-status') as HTMLElement;
    renderer.setNotice('Translated captions unavailable');
    expect(status.querySelector('span')?.textContent).toBe('Translated captions unavailable');
    expect(status.hidden).toBe(false);
    expect((status.querySelector('.lc-retry') as HTMLElement).hidden).toBe(true);
    renderer.setNotice(null);
    expect(status.hidden).toBe(true);
  });

  it('shows a Recheck button when a retry handler is provided', () => {
    const { host, renderer } = mount();
    const status = host.root?.getElementById('lc-status') as HTMLElement;
    let retried = 0;
    renderer.setNotice('This video has no caption tracks.', () => {
      retried += 1;
    });
    const button = status.querySelector('.lc-retry') as HTMLButtonElement;
    expect(button.hidden).toBe(false);
    expect(button.getAttribute('aria-label')).toBe('Recheck captions');
    button.click();
    expect(retried).toBe(1);
    renderer.setNotice('Changed', null);
    expect(button.hidden).toBe(true);
  });

  it('applies style settings as CSS variables on the overlay', () => {
    const { host, renderer, playerRoot } = mount();
    Object.defineProperty(playerRoot, 'clientWidth', { value: 1280, configurable: true });
    Object.defineProperty(playerRoot, 'clientHeight', { value: 720, configurable: true });
    renderer.setSettings(settings({ primaryFontPx: 30, secondaryFontPx: 20, backgroundOpacity: 0.5 }));
    const overlay = host.root?.querySelector<HTMLElement>('.lc-overlay');
    expect(overlay?.style.getPropertyValue('--lc-primary-font')).toBe('30px');
    expect(overlay?.style.getPropertyValue('--lc-secondary-font')).toBe('20px');
    expect(overlay?.style.getPropertyValue('--lc-opacity')).toBe('0.5');
    expect(overlay?.style.getPropertyValue('--lc-bottom')).toBe('65px');
  });

  it('shrinks text on small players and clamps font size', () => {
    const { host, renderer, playerRoot } = mount();
    Object.defineProperty(playerRoot, 'clientWidth', { value: 400, configurable: true });
    renderer.setSettings(settings({ primaryFontPx: 12 }));
    const overlay = host.root?.querySelector<HTMLElement>('.lc-overlay');
    expect(overlay?.style.getPropertyValue('--lc-primary-font')).toBe('12px');
  });

  it('decorates cue text through the injected decorator', () => {
    const playerRoot = document.createElement('div');
    document.body.append(playerRoot);
    const host = new OverlayHost(document);
    const renderer = new NativeRenderer(host, {
      decorate: (container, currentCue, language) => {
        container.textContent = `${currentCue.text}@${language}`;
      },
    });
    renderer.mount(playerRoot);
    renderer.setSettings(settings({ sourceLanguage: 'en' }));
    renderer.update(frame([cue('a', 'Hello')]));
    const primary = host.root?.getElementById('lc-primary');
    expect(primary?.textContent).toBe('Hello@en');
    renderer.destroy();
  });

  it('removes the overlay on destroy', () => {
    const { renderer } = mount();
    renderer.destroy();
    expect(findOverlayHosts(document)).toHaveLength(0);
  });
});
