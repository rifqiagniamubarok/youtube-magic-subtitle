/**
 * Typed runtime client shared by popup, options, vocabulary page and content script.
 * Background responses are discriminated; failures surface as typed errors.
 */
import { browser } from 'wxt/browser';
import type { PublicSettings } from '@/src/core/types';
import type { RequestPayloads, RuntimeRequestType } from '@/src/core/messages';
import { readSettings, SETTINGS_STORAGE_KEY } from '@/src/core/settings';

export class RuntimeRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RuntimeRequestError';
  }
}

let counter = 0;

export async function request<T>(type: RuntimeRequestType, payload: unknown = {}): Promise<T> {
  counter += 1;
  const requestId = `ui${Date.now().toString(36)}${counter.toString(36)}`;
  let response: unknown;
  try {
    response = await browser.runtime.sendMessage({ type, requestId, payload });
  } catch {
    throw new RuntimeRequestError('NOT_READY', 'Extension background is unavailable. Reload the page and try again.');
  }
  if (!response || typeof response !== 'object') {
    throw new RuntimeRequestError('INVALID_RESPONSE', 'Malformed response from extension background');
  }
  const record = response as { requestId?: unknown; ok?: unknown; data?: unknown; error?: { code?: string; message?: string } };
  if (record.requestId !== requestId) {
    throw new RuntimeRequestError('INVALID_RESPONSE', 'Response did not match the request');
  }
  if (record.ok === true) return record.data as T;
  throw new RuntimeRequestError(record.error?.code ?? 'INVALID_RESPONSE', record.error?.message ?? 'Request failed');
}

export async function getSettings(): Promise<PublicSettings> {
  return request<PublicSettings>('settings.get');
}

export async function patchSettings(patch: Partial<PublicSettings>): Promise<PublicSettings> {
  return request<PublicSettings>('settings.patch', patch);
}

/**
 * Storage changes reach every context (content scripts do not receive
 * runtime.sendMessage broadcasts), so this is the single change signal.
 */
export function onSettingsChanged(callback: (settings: PublicSettings) => void): () => void {
  const listener = (changes: Record<string, { newValue?: unknown }>, areaName: string) => {
    if (areaName !== 'local') return;
    const change = changes[SETTINGS_STORAGE_KEY];
    if (!change) return;
    callback(readSettings(change.newValue).settings);
  };
  browser.storage.onChanged.addListener(listener);
  return () => browser.storage.onChanged.removeListener(listener);
}

/** Extension version from the manifest, so UI text cannot drift from the build. */
export function getVersion(): string {
  try {
    return browser.runtime.getManifest().version;
  } catch {
    return '';
  }
}

export async function openOptions(panel: string): Promise<void> {
  await request('options.open', { panel });
}

export async function openExtensionPage(path: 'options' | 'vocabulary'): Promise<void> {
  const base = browser.runtime.getURL('/options.html');
  const url = path === 'vocabulary' ? `${base}#vocabulary` : base;
  await browser.tabs.create({ url }).catch(() => undefined);
}

export type { RequestPayloads };
