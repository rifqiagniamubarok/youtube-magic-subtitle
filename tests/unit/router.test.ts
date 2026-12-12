import { describe, expect, it } from 'vitest';
import { createRouter } from '@/src/background/router';
import { SettingsStore, type StorageAreaLike } from '@/src/storage/settings-store';
import { BRIDGE_SOURCE } from '@/src/youtube/bridge';

const EXT_ID = 'extid';
const EXT_ORIGIN = 'chrome-extension://extid/';

class MemoryStorage implements StorageAreaLike {
  data: Record<string, unknown> = {};
  async get(key: string) {
    return { [key]: this.data[key] };
  }
  async set(items: Record<string, unknown>) {
    Object.assign(this.data, items);
  }
}

const extensionSender = { id: EXT_ID, url: `${EXT_ORIGIN}popup.html`, frameId: 0 };
const optionsSender = { id: EXT_ID, url: `${EXT_ORIGIN}options.html`, frameId: 0 };
const librarySender = { id: EXT_ID, url: `${EXT_ORIGIN}options.html#vocabulary`, frameId: 0 };
const pageSender = {
  id: EXT_ID,
  url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa',
  origin: 'https://www.youtube.com',
  frameId: 0,
  tab: { url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' },
};

function setup(handlers = {}) {
  const storage = new MemoryStorage();
  const store = new SettingsStore(storage);
  const notifications: unknown[] = [];
  const route = createRouter({
    settings: store,
    extensionId: EXT_ID,
    extensionOrigin: EXT_ORIGIN,
    notifySettingsChanged: (notification) => notifications.push(notification),
    handlers,
  });
  return { route, storage, notifications, store };
}

describe('createRouter', () => {
  it('serves public settings to extension UI and to the YouTube content script', async () => {
    const { route } = setup();
    const fromPopup = await route({ type: 'settings.get', requestId: 'r1', payload: {} }, extensionSender);
    const fromPage = await route({ type: 'settings.get', requestId: 'r2', payload: {} }, pageSender);
    expect(fromPopup?.ok).toBe(true);
    expect(fromPage?.ok).toBe(true);
    expect((fromPopup?.data as { targetLanguage: string }).targetLanguage).toBe('id');
    expect(fromPage?.data).not.toHaveProperty('apiKey');
  });

  it('rejects settings.patch from page content and from foreign senders', async () => {
    const { route, storage } = setup();
    const fromPage = await route(
      { type: 'settings.patch', requestId: 'r1', payload: { enabled: true } },
      pageSender,
    );
    expect(fromPage).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });

    const foreign = await route(
      { type: 'settings.patch', requestId: 'r2', payload: { enabled: true } },
      { id: 'other-extension', url: `${EXT_ORIGIN}options.html`, frameId: 0 },
    );
    expect(foreign).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(storage.data).toEqual({});
  });

  it('applies a valid patch and broadcasts the public snapshot', async () => {
    const { route, notifications } = setup();
    const response = await route(
      { type: 'settings.patch', requestId: 'r1', payload: { enabled: true, targetLanguage: 'ja' } },
      extensionSender,
    );
    expect(response?.ok).toBe(true);
    expect((response?.data as { enabled: boolean }).enabled).toBe(true);
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toMatchObject({ type: 'settings.changed', payload: { targetLanguage: 'ja' } });
  });

  it('rejects an invalid patch with the request id preserved', async () => {
    const { route, notifications } = setup();
    const response = await route(
      { type: 'settings.patch', requestId: 'r9', payload: { primaryColor: 'javascript:alert(1)' } },
      extensionSender,
    );
    expect(response).toMatchObject({ requestId: 'r9', ok: false });
    expect(notifications).toHaveLength(0);
  });

  it('returns NOT_READY for operations without a handler', async () => {
    const { route } = setup();
    const response = await route(
      { type: 'vocab.has', requestId: 'r1', payload: { keys: ['["en","id","word","hello"]'] } },
      pageSender,
    );
    expect(response).toMatchObject({ ok: false, error: { code: 'NOT_READY' } });
  });

  it('delegates implemented operations and maps failures', async () => {
    const { route } = setup({
      'vocab.has': async () => ({ ok: true, data: { keys: [] } }),
      'lookup.request': async () => ({ ok: false, error: { code: 'NO_PROVIDER' as const, message: 'none' } }),
    });
    const okResponse = await route(
      { type: 'vocab.has', requestId: 'r1', payload: { keys: [] } },
      pageSender,
    );
    expect(okResponse).toMatchObject({ ok: true, data: { keys: [] } });
    const failed = await route(
      {
        type: 'lookup.request',
        requestId: 'r2',
        payload: { text: 'word', kind: 'word', sourceLanguage: 'en', targetLanguage: 'id', context: 'a word here' },
      },
      pageSender,
    );
    expect(failed).toMatchObject({ ok: false, error: { code: 'NO_PROVIDER' } });
  });

  it('ignores messages that are not ours', async () => {
    const { route } = setup();
    expect(await route({ type: 'settings.changed', payload: {} }, extensionSender)).toBeUndefined();
    expect(await route({ hello: 'world' }, extensionSender)).toBeUndefined();
    expect(await route('string message', extensionSender)).toBeUndefined();
    expect(await route({ source: BRIDGE_SOURCE, kind: 'request', requestId: 'x' }, extensionSender)).toBeUndefined();
  });

  it('restricts provider and library operations to their own pages', async () => {
    const { route } = setup({
      'provider.test': async () => ({ ok: true, data: { ok: true } }),
      'vocab.list': async () => ({ ok: true, data: { entries: [], total: 0, page: 0, pageSize: 50 } }),
    });
    expect(await route({ type: 'provider.test', requestId: 'r1', payload: { confirm: true } }, extensionSender)).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED' },
    });
    expect(await route({ type: 'provider.test', requestId: 'r2', payload: { confirm: true } }, optionsSender)).toMatchObject({
      ok: true,
    });
    expect(await route({ type: 'vocab.list', requestId: 'r3', payload: {} }, librarySender)).toMatchObject({ ok: true });
    expect(await route({ type: 'vocab.list', requestId: 'r4', payload: {} }, pageSender)).toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED' },
    });
  });

  it('requires a top-frame YouTube sender', async () => {
    const { route } = setup();
    const iframe = await route({ type: 'settings.get', requestId: 'r1', payload: {} }, { ...pageSender, frameId: 3 });
    expect(iframe).toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
  });
});
