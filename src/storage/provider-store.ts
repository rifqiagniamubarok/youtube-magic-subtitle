/**
 * Provider secret storage. The API key lives in chrome.storage.local
 * with TRUSTED_CONTEXTS access, never in IndexedDB, exports, logs or the DOM.
 */
import type { ValidatedProviderConfig } from '@/src/dictionary/config';
import { AppError } from '@/src/core/errors';

export const PROVIDER_STORAGE_KEY = 'linguacaption.provider';

export interface StorageAreaWithAccess {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
  setAccessLevel?(accessLevel: 'TRUSTED_CONTEXTS' | 'TRUSTED_AND_UNTRUSTED_CONTEXTS'): Promise<void>;
}

export interface RedactedProviderState {
  configured: boolean;
  enabled: boolean;
  consent: boolean;
  baseUrl?: string;
  model?: string;
}

function str(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.length <= max ? value : undefined;
}

export function redactStoredConfig(raw: unknown): { config: ValidatedProviderConfig | null; state: RedactedProviderState } {
  if (typeof raw !== 'object' || raw === null) return { config: null, state: { configured: false, enabled: false, consent: false } };
  const record = raw as Record<string, unknown>;
  const baseUrl = str(record.baseUrl, 300);
  const endpoint = str(record.endpoint, 340);
  const origin = str(record.origin, 200);
  const apiKey = str(record.apiKey, 400);
  const model = str(record.model, 120);
  if (!baseUrl || !endpoint || !origin || !apiKey || !model) {
    return { config: null, state: { configured: false, enabled: false, consent: false } };
  }
  const enabled = record.enabled === true;
  const consent = record.consent === true;
  return {
    config: { baseUrl, endpoint, origin, apiKey, model, enabled, consent },
    state: { configured: true, enabled, consent, baseUrl, model },
  };
}

export class ProviderStore {
  constructor(private readonly storage: StorageAreaWithAccess) {}

  /** Must succeed before any secret is written. */
  private async protect(): Promise<void> {
    if (!this.storage.setAccessLevel) {
      throw new AppError('UNSUPPORTED', 'This browser cannot restrict storage access; refusing to save the key');
    }
    try {
      await this.storage.setAccessLevel('TRUSTED_CONTEXTS');
    } catch {
      throw new AppError('UNSUPPORTED', 'This browser cannot restrict storage access; refusing to save the key');
    }
  }

  async read(): Promise<ValidatedProviderConfig | null> {
    try {
      const stored = await this.storage.get(PROVIDER_STORAGE_KEY);
      return redactStoredConfig(stored[PROVIDER_STORAGE_KEY]).config;
    } catch {
      return null;
    }
  }

  async status(): Promise<RedactedProviderState> {
    try {
      const stored = await this.storage.get(PROVIDER_STORAGE_KEY);
      return redactStoredConfig(stored[PROVIDER_STORAGE_KEY]).state;
    } catch {
      return { configured: false, enabled: false, consent: false };
    }
  }

  async save(config: ValidatedProviderConfig): Promise<RedactedProviderState> {
    await this.protect();
    await this.storage.set({ [PROVIDER_STORAGE_KEY]: config });
    return redactStoredConfig(config).state;
  }

  async clear(): Promise<RedactedProviderState> {
    await this.storage.remove(PROVIDER_STORAGE_KEY);
    return { configured: false, enabled: false, consent: false };
  }
}
