import '@/src/extension/ui.css';
import type { Layout, PublicSettings, SubtitleMode } from '@/src/core/types';
import { getSettings, getVersion, onSettingsChanged, openExtensionPage, patchSettings } from '@/src/extension/client';
import { createSearchSelect } from '@/src/extension/search-select';
import { browser } from 'wxt/browser';
import { sourceLanguageOptions, targetLanguageOptions } from '@/src/utils/languages';

const enabled = document.getElementById('enabled') as HTMLInputElement;
const mode = document.getElementById('mode') as HTMLSelectElement;
const sourceSlot = document.getElementById('source-slot') as HTMLElement;
const targetSlot = document.getElementById('target-slot') as HTMLElement;

const sourceSelect = createSearchSelect(sourceSlot, {
  id: 'source',
  labelledBy: 'source-label',
  options: sourceLanguageOptions(),
  value: 'auto',
  searchPlaceholder: 'Search source language',
  onChange: (value) => void save({ sourceLanguage: value }),
});

const targetSelect = createSearchSelect(targetSlot, {
  id: 'target',
  labelledBy: 'target-label',
  options: targetLanguageOptions(),
  value: 'id',
  searchPlaceholder: 'Search target language',
  onChange: (value) => void save({ targetLanguage: value }),
});
const status = document.getElementById('status') as HTMLElement;

function showStatus(message: string, tone: 'ok' | 'error' | 'info' = 'info'): void {
  status.textContent = message;
  status.dataset.tone = tone;
}

const versionEl = document.getElementById('version');
if (versionEl) versionEl.textContent = `v${getVersion()}`;

function apply(settings: PublicSettings): void {
  enabled.checked = settings.enabled;
  mode.value = settings.subtitleMode;
  sourceSelect.setValue(settings.sourceLanguage);
  targetSelect.setValue(settings.targetLanguage);
  // Only the native layout is implemented in Release A.
  const layouts: Layout[] = ['native'];
  if (!layouts.includes(settings.layout)) showStatus('This layout is not available in this build.', 'error');
}

async function save(patch: Partial<PublicSettings>): Promise<void> {
  try {
    const next = await patchSettings(patch);
    apply(next);
    showStatus('Saved', 'ok');
  } catch (error) {
    showStatus(error instanceof Error ? error.message : 'Unable to save', 'error');
  }
}

enabled.addEventListener('change', () => void save({ enabled: enabled.checked }));
mode.addEventListener('change', () => void save({ subtitleMode: mode.value as SubtitleMode }));
document.getElementById('recheck')?.addEventListener('click', () => {
  void (async () => {
    try {
      const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('No active tab');
      await browser.tabs.sendMessage(tab.id, { type: 'linguacaption:content-refresh' });
      showStatus('Rechecked this tab', 'ok');
    } catch {
      showStatus('Open a YouTube watch page first', 'error');
    }
  })();
});
document.getElementById('open-settings')?.addEventListener('click', () => void openExtensionPage('options'));
document.getElementById('open-vocabulary')?.addEventListener('click', () => void openExtensionPage('vocabulary'));

void getSettings()
  .then(apply)
  .catch((error: unknown) => showStatus(error instanceof Error ? error.message : 'Unable to load settings', 'error'));

onSettingsChanged(apply);
