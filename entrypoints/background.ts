/**
 * MV3 background service worker: durable settings, validated routing,
 * restart-safe (all state lives in storage).
 */
import { browser } from 'wxt/browser';
import { createRouter } from '@/src/background/router';
import { VocabularyService } from '@/src/background/vocabulary-service';
import { LookupService } from '@/src/background/lookup-service';
import { ProviderStore, type StorageAreaWithAccess } from '@/src/storage/provider-store';
import { ok } from '@/src/core/errors';
import type { SettingsPanel } from '@/src/core/messages';
import type { SettingsChangedNotification } from '@/src/core/messages';
import { SettingsStore, type StorageAreaLike } from '@/src/storage/settings-store';

function settingsStore(): SettingsStore {
  const area: StorageAreaLike = {
    async get(key) {
      const result = await browser.storage.local.get(key);
      return result as Record<string, unknown>;
    },
    async set(items) {
      await browser.storage.local.set(items);
    },
  };
  return new SettingsStore(area);
}

export default defineBackground(() => {
  const store = settingsStore();
  const vocabulary = new VocabularyService();
  const providerArea: StorageAreaWithAccess = {
    async get(key) {
      return (await browser.storage.local.get(key)) as Record<string, unknown>;
    },
    async set(items) {
      await browser.storage.local.set(items);
    },
    async remove(key) {
      await browser.storage.local.remove(key);
    },
    async setAccessLevel(level) {
      const storage = browser.storage.local as unknown as {
        setAccessLevel(options: { accessLevel: string }): Promise<void>;
      };
      await storage.setAccessLevel({ accessLevel: level });
    },
  };
  const providers = new ProviderStore(providerArea);
  const lookup = new LookupService({
    providers,
    hasPermission: async (origin) => browser.permissions.contains({ origins: [`${origin}/*`] }),
  });
  const extensionOrigin = browser.runtime.getURL('/');

  const route = createRouter({
    settings: store,
    handlers: {
      ...vocabulary.handlers(),
      ...lookup.handlers(),
      'options.open': async (payload) => {
        const panel = (payload as { panel: SettingsPanel }).panel;
        await browser.tabs.create({ url: `${extensionOrigin}options.html#${panel}` }).catch(() => undefined);
        return ok({ panel });
      },
    },
    extensionId: browser.runtime.id,
    extensionOrigin,
    notifySettingsChanged: (notification: SettingsChangedNotification) => {
      browser.runtime.sendMessage(notification).catch(() => undefined);
    },
  });

  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    const handled = route(message, {
      id: sender.id,
      url: sender.url,
      origin: sender.origin,
      frameId: sender.frameId,
      tab: sender.tab ? { url: sender.tab.url } : undefined,
    });
    if (!handled) return false;
    handled
      .then((response) => {
        if (response) sendResponse(response);
      })
      .catch(() => undefined);
    return true;
  });
});
