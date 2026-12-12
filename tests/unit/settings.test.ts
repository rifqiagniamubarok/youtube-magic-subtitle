import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  readSettings,
  sanitizePatch,
  applyPatch,
} from '@/src/core/settings';
import { SettingsStore, type StorageAreaLike } from '@/src/storage/settings-store';

class MemoryStorage implements StorageAreaLike {
  data: Record<string, unknown> = {};
  writes = 0;
  failNextWrite = false;
  async get(key: string) {
    await Promise.resolve();
    return { [key]: this.data[key] };
  }
  async set(items: Record<string, unknown>) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (this.failNextWrite) {
      this.failNextWrite = false;
      throw new Error('quota');
    }
    this.writes += 1;
    Object.assign(this.data, items);
  }
}

describe('readSettings', () => {
  it('returns defaults for missing or corrupt storage', () => {
    expect(readSettings(undefined).settings).toEqual(DEFAULT_SETTINGS);
    expect(readSettings('nonsense').settings).toEqual(DEFAULT_SETTINGS);
    expect(readSettings(null).settings).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps valid fields and repairs invalid ones', () => {
    const { settings } = readSettings({
      schemaVersion: 1,
      enabled: true,
      layout: 'floating',
      subtitleMode: 'bogus',
      sourceLanguage: 'EN',
      targetLanguage: '<script>',
      primaryFontPx: 999,
      secondaryFontPx: 'big',
      primaryColor: '#ff0000',
      secondaryColor: 'red',
      backgroundOpacity: 4,
      position: { x: 2, y: -1 },
      autoPauseOnLookup: 'yes',
    });
    expect(settings.enabled).toBe(true);
    expect(settings.layout).toBe('floating');
    expect(settings.subtitleMode).toBe('dual');
    expect(settings.sourceLanguage).toBe('auto');
    expect(settings.targetLanguage).toBe('id');
    expect(settings.primaryFontPx).toBe(48);
    expect(settings.secondaryFontPx).toBe(18);
    expect(settings.primaryColor).toBe('#ff0000');
    expect(settings.secondaryColor).toBe(DEFAULT_SETTINGS.secondaryColor);
    expect(settings.backgroundOpacity).toBe(1);
    expect(settings.position).toEqual({ x: 1, y: 0 });
    expect(settings.autoPauseOnLookup).toBe(true);
  });

  it('refuses to interpret a future schema version', () => {
    const result = readSettings({ schemaVersion: 2, enabled: false });
    expect(result.futureSchema).toBe(true);
    expect(result.settings).toEqual(DEFAULT_SETTINGS);
  });

  it('defaults enabled to false before onboarding', () => {
    expect(DEFAULT_SETTINGS.enabled).toBe(false);
    expect(DEFAULT_SETTINGS.hideNative).toBe(true);
    expect(DEFAULT_SETTINGS.autoResumeAfterLookup).toBe(false);
  });
});

describe('sanitizePatch', () => {
  it('accepts a valid partial patch', () => {
    const result = sanitizePatch({ subtitleMode: 'original', targetLanguage: 'ja', primaryFontPx: 30 });
    expect(result).toEqual({ ok: true, data: { subtitleMode: 'original', targetLanguage: 'ja', primaryFontPx: 30 } });
  });

  it('clamps numbers instead of rejecting them', () => {
    expect(sanitizePatch({ primaryFontPx: 1000 })).toEqual({ ok: true, data: { primaryFontPx: 48 } });
    expect(sanitizePatch({ backgroundOpacity: -3 })).toEqual({ ok: true, data: { backgroundOpacity: 0 } });
  });

  it('rejects unknown keys, invalid enums and injected CSS', () => {
    expect(sanitizePatch({ evil: true }).ok).toBe(false);
    expect(sanitizePatch({ layout: 'sidebar' }).ok).toBe(false);
    expect(sanitizePatch({ primaryColor: 'url(javascript:alert(1))' }).ok).toBe(false);
    expect(sanitizePatch({ targetLanguage: '"><img>' }).ok).toBe(false);
    expect(sanitizePatch({ schemaVersion: 2 }).ok).toBe(false);
    expect(sanitizePatch('nope').ok).toBe(false);
  });
});

describe('SettingsStore', () => {
  it('persists a patch and reads it back after a restart', async () => {
    const storage = new MemoryStorage();
    const store = new SettingsStore(storage);
    await store.patch({ enabled: true, targetLanguage: 'ja' });

    const restarted = new SettingsStore(storage);
    const settings = await restarted.getSettings();
    expect(settings.enabled).toBe(true);
    expect(settings.targetLanguage).toBe('ja');
  });

  it('serializes concurrent patches without losing updates', async () => {
    const storage = new MemoryStorage();
    const store = new SettingsStore(storage);
    await Promise.all([
      store.patch({ targetLanguage: 'ja' }),
      store.patch({ subtitleMode: 'original' }),
      store.patch({ enabled: true }),
    ]);
    const settings = await store.getSettings();
    expect(settings.targetLanguage).toBe('ja');
    expect(settings.subtitleMode).toBe('original');
    expect(settings.enabled).toBe(true);
  });

  it('rejects invalid patches without writing', async () => {
    const storage = new MemoryStorage();
    const store = new SettingsStore(storage);
    await expect(store.patch({ layout: 'nope' })).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(storage.writes).toBe(0);
  });

  it('never overwrites a future schema', async () => {
    const storage = new MemoryStorage();
    storage.data['linguacaption.settings'] = { schemaVersion: 9, enabled: true };
    const store = new SettingsStore(storage);
    await expect(store.patch({ enabled: false })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(storage.data['linguacaption.settings']).toEqual({ schemaVersion: 9, enabled: true });
  });

  it('surfaces storage write failure as QUOTA', async () => {
    const storage = new MemoryStorage();
    storage.failNextWrite = true;
    const store = new SettingsStore(storage);
    await expect(store.patch({ enabled: true })).rejects.toMatchObject({ code: 'QUOTA' });
  });

  it('applies patches to defaults, keeping untouched fields', () => {
    const next = applyPatch(DEFAULT_SETTINGS, { subtitleMode: 'translated' });
    expect(next.subtitleMode).toBe('translated');
    expect(next.targetLanguage).toBe(DEFAULT_SETTINGS.targetLanguage);
    expect(next.position).not.toBe(DEFAULT_SETTINGS.position);
  });
});
