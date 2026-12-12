/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import {
  NativeCaptionGuard,
  clearStaleGuard,
  findPlayer,
  getVideoId,
  getVideoTitle,
  isAdActive,
} from '@/src/youtube/player';
import { WatchSessionManager, type WatchSession } from '@/src/youtube/navigation';

function mountWatchDom(): HTMLElement {
  document.body.innerHTML = `
    <div id="movie_player" class="html5-video-player">
      <div class="html5-video-container"><video class="html5-main-video"></video></div>
      <div class="ytp-caption-window-container"><span class="ytp-caption-segment">native</span></div>
    </div>
    <h1 class="ytd-watch-metadata"><yt-formatted-string>Test video</yt-formatted-string></h1>
  `;
  document.title = 'Test video - YouTube';
  return document.getElementById('movie_player') as HTMLElement;
}

describe('getVideoId', () => {
  it('parses watch URLs only', () => {
    expect(getVideoId('https://www.youtube.com/watch?v=aaaaaaaaaaa')).toBe('aaaaaaaaaaa');
    expect(getVideoId('https://www.youtube.com/watch?v=aaaaaaaaaaa&t=42s&list=PL1')).toBe('aaaaaaaaaaa');
    expect(getVideoId('https://www.youtube.com/watch?v=abc')).toBeNull();
    expect(getVideoId('https://www.youtube.com/shorts/aaaaaaaaaaa')).toBeNull();
    expect(getVideoId('https://www.youtube.com/')).toBeNull();
    expect(getVideoId('https://notyoutube.example/watch?v=aaaaaaaaaaa')).toBeNull();
    expect(getVideoId('not a url')).toBeNull();
  });
});

describe('findPlayer', () => {
  it('finds the video and its player root', () => {
    const root = mountWatchDom();
    const player = findPlayer(document);
    expect(player?.video.tagName).toBe('VIDEO');
    expect(player?.root).toBe(root);
  });

  it('returns null without a video element', () => {
    document.body.innerHTML = '<div></div>';
    expect(findPlayer(document)).toBeNull();
  });
});

describe('getVideoTitle', () => {
  it('reads the watch heading first, capped at 200 chars', () => {
    mountWatchDom();
    expect(getVideoTitle(document)).toBe('Test video');
    const heading = document.querySelector('yt-formatted-string');
    if (heading) heading.textContent = 'x'.repeat(300);
    expect(getVideoTitle(document)?.length).toBe(200);
  });

  it('falls back to the document title', () => {
    document.body.innerHTML = '';
    document.title = 'Fallback title - YouTube';
    expect(getVideoTitle(document)).toBe('Fallback title');
  });
});

describe('NativeCaptionGuard', () => {
  it('hides and restores the native caption layer reversibly', () => {
    const root = mountWatchDom();
    const guard = new NativeCaptionGuard(document);
    expect(guard.active).toBe(false);

    guard.hide(root);
    expect(root.classList.contains('lc-native-hidden')).toBe(true);
    expect(document.querySelector('style[data-linguacaption-guard]')).not.toBeNull();
    expect(guard.active).toBe(true);

    guard.restore();
    expect(root.classList.contains('lc-native-hidden')).toBe(false);
    expect(document.querySelector('style[data-linguacaption-guard]')).toBeNull();
    expect(guard.active).toBe(false);
  });

  it('is idempotent and does not steal a class it did not add', () => {
    const root = mountWatchDom();
    const guard = new NativeCaptionGuard(document);
    guard.hide(root);
    guard.hide(root);
    expect(document.querySelectorAll('style[data-linguacaption-guard]')).toHaveLength(1);
    guard.restore();

    root.classList.add('lc-native-hidden'); // hypothetical other owner
    guard.hide(root);
    guard.restore();
    expect(root.classList.contains('lc-native-hidden')).toBe(true);
  });

  it('removes stale guard markup from a previous instance', () => {
    const root = mountWatchDom();
    const guard = new NativeCaptionGuard(document);
    guard.hide(root);
    clearStaleGuard(document);
    expect(root.classList.contains('lc-native-hidden')).toBe(false);
    expect(document.querySelector('style[data-linguacaption-guard]')).toBeNull();
  });

  it('restores the guard when the player element changes', () => {
    const first = mountWatchDom();
    const guard = new NativeCaptionGuard(document);
    guard.hide(first);
    const second = mountWatchDom();
    guard.hide(second);
    expect(first.classList.contains('lc-native-hidden')).toBe(false);
    expect(second.classList.contains('lc-native-hidden')).toBe(true);
  });
});

describe('isAdActive', () => {
  it('detects the player ad classes', () => {
    const root = mountWatchDom();
    expect(isAdActive(root)).toBe(false);
    root.classList.add('ad-showing');
    expect(isAdActive(root)).toBe(true);
    root.classList.remove('ad-showing');
    root.classList.add('ad-interrupting');
    expect(isAdActive(root)).toBe(true);
  });
});

describe('WatchSessionManager', () => {
  function setup(initial = 'https://www.youtube.com/watch?v=aaaaaaaaaaa') {
    const location = { href: initial };
    const events: string[] = [];
    const sessions: WatchSession[] = [];
    const manager = new WatchSessionManager(
      {
        onStart: (session) => {
          events.push(`start:${session.videoId}`);
          sessions.push(session);
        },
        onEnd: () => events.push('end'),
        onVideoReplaced: (session) => events.push(`replaced:${session.videoId}`),
      },
      { document, location: location as Location, window, pollMs: 100000 },
    );
    return {
      location,
      events,
      manager,
      get sessions() {
        return sessions;
      },
    };
  }

  it('starts a session on a watch page and ends it when leaving', () => {
    mountWatchDom();
    const ctx = setup();
    ctx.manager.start();
    expect(ctx.events).toEqual(['start:aaaaaaaaaaa']);

    document.getElementById('movie_player')?.remove();
    document.querySelector('video')?.remove();
    ctx.location.href = 'https://www.youtube.com/';
    ctx.manager.check();
    expect(ctx.events).toEqual(['start:aaaaaaaaaaa', 'end']);
    expect(ctx.manager.session).toBeNull();
    ctx.manager.stop();
  });

  it('tears down the previous session when the video changes', () => {
    mountWatchDom();
    const ctx = setup();
    ctx.manager.start();
    ctx.location.href = 'https://www.youtube.com/watch?v=bbbbbbbbbbb';
    ctx.manager.check();
    expect(ctx.events).toEqual(['start:aaaaaaaaaaa', 'end', 'start:bbbbbbbbbbb']);
    expect(ctx.manager.session?.videoId).toBe('bbbbbbbbbbb');
    ctx.manager.stop();
  });

  it('keeps the same session for a query-only change on the same video', () => {
    mountWatchDom();
    const ctx = setup();
    ctx.manager.start();
    ctx.location.href = 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=100s';
    ctx.manager.check();
    expect(ctx.events).toEqual(['start:aaaaaaaaaaa']);
    ctx.manager.stop();
  });

  it('reports a replaced video element for the same video', () => {
    mountWatchDom();
    const ctx = setup();
    ctx.manager.start();
    const oldVideo = document.querySelector('video') as HTMLVideoElement;
    const newVideo = document.createElement('video');
    newVideo.className = 'html5-main-video';
    oldVideo.replaceWith(newVideo);
    ctx.manager.check();
    expect(ctx.events).toEqual(['start:aaaaaaaaaaa', 'replaced:aaaaaaaaaaa']);
    expect(ctx.manager.session?.video).toBe(newVideo);
    ctx.manager.stop();
  });

  it('is idempotent on repeated start and emits one end on stop', () => {
    mountWatchDom();
    const ctx = setup();
    ctx.manager.start();
    ctx.manager.start();
    ctx.manager.stop();
    ctx.manager.stop();
    expect(ctx.events).toEqual(['start:aaaaaaaaaaa', 'end']);
  });

  it('ignores non-watch routes', () => {
    mountWatchDom();
    const ctx = setup('https://www.youtube.com/feed/subscriptions');
    ctx.manager.start();
    expect(ctx.events).toEqual([]);
    ctx.manager.stop();
  });
});
