import '@/src/extension/ui.css';
import type { PublicSettings } from '@/src/core/types';
import { getSettings, getVersion, onSettingsChanged, patchSettings, request } from '@/src/extension/client';
import { CHANGELOG } from '@/src/changelog';
import { createSearchSelect } from '@/src/extension/search-select';
import { mountVocabularyView, type VocabularyView } from '@/src/extension/vocabulary-view';
import { sourceLanguageOptions, targetLanguageOptions } from '@/src/utils/languages';
import { validateProviderBaseUrl } from '@/src/dictionary/config';
import { MASKED_KEY, apiKeyFieldValue, apiKeyForSave } from '@/src/dictionary/mask';
import { browser } from 'wxt/browser';

interface ProviderStatus {
  configured: boolean;
  enabled: boolean;
  consent: boolean;
  baseUrl?: string;
  model?: string;
}

const el = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const status = el<HTMLElement>('settings-status');
const currentVersion = getVersion();
const versionEl = document.getElementById('version');
if (versionEl) versionEl.textContent = currentVersion === '' ? '' : `v${currentVersion}`;
const sourceSelect = createSearchSelect(el('source-slot'), {
  id: 'source',
  labelledBy: 'source-label',
  options: sourceLanguageOptions(),
  value: 'auto',
  searchPlaceholder: 'Search source language',
  onChange: (value) => void save({ sourceLanguage: value }),
});

const targetSelect = createSearchSelect(el('target-slot'), {
  id: 'target',
  labelledBy: 'target-label',
  options: targetLanguageOptions(),
  value: 'id',
  searchPlaceholder: 'Search target language',
  onChange: (value) => void save({ targetLanguage: value }),
});
const hideNative = el<HTMLInputElement>('hide-native');
const autoPause = el<HTMLInputElement>('auto-pause');
const autoResume = el<HTMLInputElement>('auto-resume');
const layout = el<HTMLSelectElement>('layout');
const highlightSaved = el<HTMLInputElement>('highlight-saved');
const followTranscript = el<HTMLInputElement>('follow-transcript');
const primaryFont = el<HTMLInputElement>('primary-font');
const secondaryFont = el<HTMLInputElement>('secondary-font');
const primaryColor = el<HTMLInputElement>('primary-color');
const secondaryColor = el<HTMLInputElement>('secondary-color');
const opacity = el<HTMLInputElement>('opacity');

function showStatus(message: string, tone: 'ok' | 'error' | 'info' = 'info'): void {
  status.textContent = message;
  status.dataset.tone = tone;
}

function apply(settings: PublicSettings): void {
  sourceSelect.setValue(settings.sourceLanguage);
  targetSelect.setValue(settings.targetLanguage);
  hideNative.checked = settings.hideNative;
  autoPause.checked = settings.autoPauseOnLookup;
  autoResume.checked = settings.autoResumeAfterLookup;
  layout.value = settings.layout;
  highlightSaved.checked = settings.highlightSaved;
  followTranscript.checked = settings.followTranscript;
  primaryFont.value = String(settings.primaryFontPx);
  secondaryFont.value = String(settings.secondaryFontPx);
  primaryColor.value = settings.primaryColor;
  secondaryColor.value = settings.secondaryColor;
  opacity.value = String(settings.backgroundOpacity);
}

async function save(patch: Partial<PublicSettings>): Promise<void> {
  try {
    apply(await patchSettings(patch));
    showStatus('Saved', 'ok');
  } catch (error) {
    showStatus(error instanceof Error ? error.message : 'Unable to save', 'error');
  }
}

hideNative.addEventListener('change', () => void save({ hideNative: hideNative.checked }));
autoPause.addEventListener('change', () => void save({ autoPauseOnLookup: autoPause.checked }));
autoResume.addEventListener('change', () => void save({ autoResumeAfterLookup: autoResume.checked }));
layout.addEventListener('change', () => void save({ layout: layout.value as PublicSettings['layout'] }));
highlightSaved.addEventListener('change', () => void save({ highlightSaved: highlightSaved.checked }));
followTranscript.addEventListener('change', () => void save({ followTranscript: followTranscript.checked }));
primaryFont.addEventListener('change', () => void save({ primaryFontPx: Number(primaryFont.value) }));
secondaryFont.addEventListener('change', () => void save({ secondaryFontPx: Number(secondaryFont.value) }));
primaryColor.addEventListener('change', () => void save({ primaryColor: primaryColor.value }));
secondaryColor.addEventListener('change', () => void save({ secondaryColor: secondaryColor.value }));
opacity.addEventListener('change', () => void save({ backgroundOpacity: Number(opacity.value) }));

document.getElementById('reset-appearance')?.addEventListener('click', () => {
  void save({
    primaryFontPx: 24,
    secondaryFontPx: 18,
    primaryColor: '#ffffff',
    secondaryColor: '#ffe082',
    backgroundOpacity: 0.7,
    position: { x: 0.5, y: 1 },
  });
});

const providerStatusEl = el<HTMLElement>('provider-status');
const providerBaseUrl = el<HTMLInputElement>('provider-base-url');
const providerKey = el<HTMLInputElement>('provider-key');
const providerModel = el<HTMLInputElement>('provider-model');
const providerEnable = el<HTMLInputElement>('provider-enable');
const providerConsent = el<HTMLInputElement>('provider-consent');

function showProviderStatus(message: string, tone: 'ok' | 'error' | 'info' = 'info', target: HTMLElement = providerStatusEl): void {
  target.textContent = message;
  target.dataset.tone = tone;
}

let applied: ProviderStatus | null = null;

function applyProviderStatus(status: ProviderStatus): void {
  applied = status;
  providerBaseUrl.value = status.baseUrl ?? '';
  providerModel.value = status.model ?? '';
  providerEnable.checked = status.enabled;
  providerConsent.checked = status.consent;
  // A stored key is represented by the mask: the field stays filled to show it is
  // saved, and the real secret is never written into the page.
  providerKey.value = apiKeyFieldValue(status.configured);
  providerKey.placeholder = status.configured ? '' : 'sk-...';
  showProviderStatus(status.configured ? (status.enabled ? 'Configured' : 'Configured, disabled') : 'Not configured');
}

async function loadProviderStatus(): Promise<void> {
  try {
    applyProviderStatus(await request<ProviderStatus>('provider.status'));
  } catch (error) {
    showProviderStatus(error instanceof Error ? error.message : 'Unable to read provider status', 'error');
  }
}

function providerFormValues(): Record<string, unknown> {
  return {
    baseUrl: providerBaseUrl.value.trim(),
    apiKey: apiKeyForSave(providerKey.value),
    model: providerModel.value.trim(),
    enabled: providerEnable.checked,
    consent: providerConsent.checked,
  };
}

/** True when the form holds changes that are not stored yet. */
function providerFormDirty(): boolean {
  if (!applied?.configured) return true;
  const key = providerKey.value.trim();
  return (
    (key !== '' && key !== MASKED_KEY) ||
    providerBaseUrl.value.trim() !== (applied.baseUrl ?? '') ||
    providerModel.value.trim() !== (applied.model ?? '') ||
    providerEnable.checked !== applied.enabled ||
    providerConsent.checked !== applied.consent
  );
}

async function saveProvider(): Promise<ProviderStatus> {
  const origin = validateProviderBaseUrl(providerBaseUrl.value).origin;
  // The permission request must stay inside the click gesture.
  let granted: boolean;
  try {
    granted = await browser.permissions.request({ origins: [`${origin}/*`] });
  } catch {
    granted = false;
  }
  if (!granted) throw new Error('Origin permission not granted');
  const status = await request<ProviderStatus>('provider.configure', providerFormValues());
  applyProviderStatus(status);
  return status;
}

const testButton = el<HTMLButtonElement>('provider-test');
const testResult = el<HTMLElement>('provider-test-result');

function setTestResult(text: string, tone: 'info' | 'ok' | 'error'): void {
  testResult.textContent = text;
  testResult.dataset.tone = tone;
}

async function runConnectionTest(): Promise<void> {
  if (testButton.disabled) return;
  const label = testButton.textContent ?? 'Test connection';
  testButton.disabled = true;
  testButton.textContent = 'Testing...';
  setTestResult('Testing connection', 'info');
  const started = Date.now();
  try {
    // Testing an unsaved provider is the common case: save first so the test
    // exercises exactly what the user typed, then verify it.
    if (providerFormDirty()) await saveProvider();
    const result = await request<{ translation: string }>('provider.test', { confirm: true });
    const elapsed = ((Date.now() - started) / 1000).toFixed(1);
    setTestResult(`Connected in ${elapsed}s, hello: ${result.translation}`, 'ok');
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    setTestResult(`Connection failed: ${message}`, 'error');
  } finally {
    testButton.disabled = false;
    testButton.textContent = label;
  }
}

testButton.addEventListener('click', () => void runConnectionTest());

el<HTMLButtonElement>('provider-save').addEventListener('click', () => {
  void (async () => {
    try {
      await saveProvider();
      showProviderStatus('Saved', 'ok');
      await runConnectionTest();
    } catch (error) {
      showProviderStatus(error instanceof Error ? error.message : 'Unable to save provider', 'error');
    }
  })();
});

el<HTMLButtonElement>('provider-clear').addEventListener('click', () => {
  void (async () => {
    try {
      const status = await request<ProviderStatus>('provider.configure', { clear: true });
      applyProviderStatus(status);
      await browser.permissions
        .remove({ origins: ['https://*/*'] })
        .catch(() => undefined);
      showProviderStatus('Provider key removed', 'ok');
    } catch (error) {
      showProviderStatus(error instanceof Error ? error.message : 'Unable to remove key', 'error');
    }
  })();
});

el<HTMLButtonElement>('provider-clear-cache').addEventListener('click', () => {
  void (async () => {
    try {
      const result = await request<{ cleared: number }>('provider.clearCache', {});
      showProviderStatus(`Lookup cache cleared (${result.cleared} entries)`, 'ok');
    } catch (error) {
      showProviderStatus(error instanceof Error ? error.message : 'Unable to clear cache', 'error');
    }
  })();
});

async function mountProviderSection(): Promise<void> {
  await loadProviderStatus();
}

/* Sidebar panels: one visible group at a time, deep-linkable by hash, arrow-key
   navigation inside the tablist, and the hash survives a reload. */
const tabs = [...document.querySelectorAll<HTMLButtonElement>('.settings-nav__item')];
const panels = [...document.querySelectorAll<HTMLElement>('.settings-panel')];
const nav = document.querySelector<HTMLElement>('.settings-nav');

function panelNameFromHash(): string {
  return location.hash.replace(/^#/u, '');
}

function renderChangelog(): void {
  const root = document.getElementById('changelog');
  if (!root) return;
  root.replaceChildren();
  for (const entry of CHANGELOG) {
    const section = document.createElement('section');
    section.className = 'changelog-entry';

    const head = document.createElement('div');
    head.className = 'entry__head';
    const title = document.createElement('h3');
    title.textContent = entry.version;
    head.append(title);
    if (entry.version === currentVersion) {
      const badge = document.createElement('span');
      badge.className = 'badge';
      badge.textContent = 'Current';
      head.append(badge);
    }

    const date = document.createElement('p');
    date.className = 'meta';
    date.textContent = entry.date;

    const list = document.createElement('ul');
    list.className = 'changelog-list';
    for (const change of entry.changes) {
      const item = document.createElement('li');
      item.textContent = change;
      list.append(item);
    }

    section.append(head, date, list);
    root.append(section);
  }
}

renderChangelog();

let vocabularyView: VocabularyView | null = null;

function ensureVocabulary(): void {
  if (vocabularyView) {
    vocabularyView.refresh();
    return;
  }
  const body = document.getElementById('vocabulary-body');
  if (body) vocabularyView = mountVocabularyView(body);
}

function activatePanel(name: string, focusTab = false): void {
  const valid = panels.some((panel) => panel.dataset.panel === name) ? name : 'languages';
  for (const tab of tabs) {
    const selected = tab.dataset.panel === valid;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    if (selected && focusTab) tab.focus();
  }
  for (const panel of panels) {
    panel.hidden = panel.dataset.panel !== valid;
  }
  if (valid === 'vocabulary') ensureVocabulary();
  if (panelNameFromHash() !== valid) history.replaceState(null, '', `#${valid}`);
}

for (const tab of tabs) {
  tab.addEventListener('click', () => activatePanel(tab.dataset.panel ?? 'languages'));
}

nav?.addEventListener('keydown', (event) => {
  const key = (event as KeyboardEvent).key;
  if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(key)) return;
  event.preventDefault();
  const current = Math.max(0, tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true'));
  let next = current;
  if (key === 'ArrowDown' || key === 'ArrowRight') next = (current + 1) % tabs.length;
  if (key === 'ArrowUp' || key === 'ArrowLeft') next = (current - 1 + tabs.length) % tabs.length;
  if (key === 'Home') next = 0;
  if (key === 'End') next = tabs.length - 1;
  const target = tabs[next];
  if (target) activatePanel(target.dataset.panel ?? 'languages', true);
});

window.addEventListener('hashchange', () => activatePanel(panelNameFromHash()));
activatePanel(panelNameFromHash());

void getSettings()
  .then((settings) => {
    apply(settings);
    void mountProviderSection();
  })
  .catch((error: unknown) => showStatus(error instanceof Error ? error.message : 'Unable to load settings', 'error'));

onSettingsChanged(apply);
