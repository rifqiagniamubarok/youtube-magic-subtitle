/**
 * ISOLATED-world content script: watch lifecycle, engine, overlay, selection,
 * local vocabulary save. Caption metadata comes from the MAIN-world adapter
 * through a validated bridge.
 */
import { ContentController } from '@/src/content/controller';
import { clearStaleGuard } from '@/src/youtube/player';
import { getSettings, onSettingsChanged, request } from '@/src/extension/client';
import { browser } from 'wxt/browser';

interface ProviderStatus {
  configured: boolean;
  enabled: boolean;
  consent: boolean;
}

export default defineContentScript({
  matches: ['https://www.youtube.com/*'],
  runAt: 'document_idle',
  allFrames: false,
  async main() {
    clearStaleGuard(document);
    const provider = await request<ProviderStatus>('provider.status').catch(() => null);
    const aiEnabled = Boolean(provider?.configured && provider.enabled && provider.consent);

    const controller = new ContentController({
      client: {
        getSettings,
        onSettingsChanged,
        async setPosition(position) {
          await request('settings.setPosition', position);
        },
        async openOptions(panel) {
          await request('options.open', { panel });
        },
        async hasVocabulary(keys) {
          const result = await request<{ keys: string[] }>('vocab.has', { keys });
          return result.keys;
        },
        ...(aiEnabled
          ? {
              lookup: async (input: Parameters<NonNullable<import('@/src/content/controller').ContentClient['lookup']>>[0]) => {
                const result = await request<{ definition: import('@/src/core/types').Definition }>('lookup.request', input);
                return result.definition;
              },
            }
          : {}),
        async saveVocabulary(payload) {
          const result = await request<{ duplicate: boolean }>('vocab.save', {
            text: payload.text,
            kind: payload.kind,
            sourceLanguage: payload.sourceLanguage,
            targetLanguage: payload.targetLanguage,
            occurrence: {
              videoId: payload.videoId,
              ...(payload.videoTitle ? { videoTitle: payload.videoTitle } : {}),
              timestampMs: payload.timestampMs,
              originalContext: payload.context,
              ...(payload.translatedContext ? { translatedContext: payload.translatedContext } : {}),
              surfaceForm: payload.text,
            },
            ...(payload.definition
              ? {
                  definition: {
                    ...payload.definition,
                    translation:
                      payload.meaning.trim() !== '' ? payload.meaning.trim() : payload.definition.translation,
                  },
                }
              : {}),
          });
          return { duplicate: result.duplicate };
        },
        async getSavedDefinition(query) {
          const result = await request<{ definition: import('@/src/core/types').Definition | null }>(
            'vocab.definition',
            query,
          );
          return result.definition;
        },
      },
    });
    void controller.start();
    browser.runtime.onMessage.addListener((message: unknown) => {
      if (!message || typeof message !== 'object') return;
      if ((message as { type?: unknown }).type === 'linguacaption:content-refresh') {
        void controller.refresh();
      }
    });
  },
});
