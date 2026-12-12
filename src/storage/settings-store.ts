/**
 * Persisted settings: serialized read-modify-write, schema-aware, restart-safe.
 * Storage access is injected so this module stays testable without browser APIs.
 */
import type { PublicSettings } from '@/src/core/types';
import { AppError } from '@/src/core/errors';
import {
  SETTINGS_STORAGE_KEY,
  applyPatch,
  readSettings,
  sanitizePatch,
  type SettingsReadResult,
} from '@/src/core/settings';

export interface StorageAreaLike {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export class SettingsStore {
  private queue: Promise<unknown> = Promise.resolve();
  private cachedFutureSchema = false;

  constructor(
    private readonly storage: StorageAreaLike,
    private readonly key: string = SETTINGS_STORAGE_KEY,
  ) {}

  async read(): Promise<SettingsReadResult> {
    let raw: Record<string, unknown>;
    try {
      raw = await this.storage.get(this.key);
    } catch {
      throw new AppError('QUOTA', 'Unable to read settings');
    }
    const result = readSettings(raw[this.key]);
    this.cachedFutureSchema = result.futureSchema;
    return result;
  }

  async getSettings(): Promise<PublicSettings> {
    return (await this.read()).settings;
  }

  /** Serialized patch; rejects while a future schema version is stored. */
  patch(rawPatch: unknown): Promise<PublicSettings> {
    const validated = sanitizePatch(rawPatch);
    const run = async (): Promise<PublicSettings> => {
      if (!validated.ok) throw new AppError(validated.error.code, validated.error.message);
      const current = await this.read();
      if (current.futureSchema) {
        throw new AppError('UNSUPPORTED', 'Settings were written by a newer version; nothing was changed.');
      }
      const next = applyPatch(current.settings, validated.data);
      try {
        await this.storage.set({ [this.key]: next });
      } catch {
        throw new AppError('QUOTA', 'Unable to save settings');
      }
      return next;
    };
    // Chain so concurrent patches cannot interleave their read-modify-write.
    const queued = this.queue.then(run, run);
    this.queue = queued.catch(() => undefined);
    return queued;
  }

  get hasFutureSchema(): boolean {
    return this.cachedFutureSchema;
  }
}
