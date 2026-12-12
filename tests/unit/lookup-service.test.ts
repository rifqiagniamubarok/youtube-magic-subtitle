import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { LookupService } from '@/src/background/lookup-service';
import { ProviderStore, type StorageAreaWithAccess } from '@/src/storage/provider-store';
import { validateProviderConfig } from '@/src/dictionary/config';
import type { LookupInput } from '@/src/core/types';

class MemoryArea implements StorageAreaWithAccess {
  data: Record<string, unknown> = {};
  async get(key: string) {
    return { [key]: this.data[key] };
  }
  async set(items: Record<string, unknown>) {
    Object.assign(this.data, items);
  }
  async remove(key: string) {
    delete this.data[key];
  }
  async setAccessLevel() {}
}

const configInput = {
  baseUrl: 'https://provider.example/v1',
  apiKey: 'sk-test',
  model: 'm',
  enabled: true,
  consent: true,
};

const lookupInput = (over: Partial<LookupInput> = {}): LookupInput => ({
  text: 'consistency',
  kind: 'word',
  sourceLanguage: 'en',
  targetLanguage: 'id',
  context: 'Learning requires consistency.',
  ...over,
});

const sender = { id: 'ext', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', frameId: 0 };

function setup(overrides: { permission?: boolean } = {}) {
  const area = new MemoryArea();
  const providers = new ProviderStore(area);
  const calls: string[] = [];
  const service = new LookupService({
    providers,
    hasPermission: async () => overrides.permission ?? true,
    fetchImpl: async () => {
      calls.push('fetch');
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({ choices: [{ message: { content: JSON.stringify({ translation: 'konsistensi' }) } }] }),
      } as Response;
    },
  });
  const handlers = service.handlers();
  return { area, providers, service, handlers, calls };
}

describe('LookupService', () => {
  let ctx: ReturnType<typeof setup>;

  beforeEach(async () => {
    ctx = setup();
    await ctx.providers.save(validateProviderConfig(configInput));
    // The IndexedDB name is shared within this worker; start from a clean cache.
    await ctx.handlers['provider.clearCache']?.({}, sender);
  });

  it('returns NO_PROVIDER when nothing is configured', async () => {
    const fresh = setup();
    const handler = fresh.handlers['lookup.request'];
    await expect(handler?.(lookupInput(), sender)).resolves.toMatchObject({
      ok: false,
      error: { code: 'NO_PROVIDER' },
    });
    expect(fresh.calls).toHaveLength(0);
  });

  it('requires the provider origin permission before any request', async () => {
    const denied = setup({ permission: false });
    await denied.providers.save(validateProviderConfig(configInput));
    await expect(denied.handlers['lookup.request']?.(lookupInput(), sender)).resolves.toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED' },
    });
    expect(denied.calls).toHaveLength(0);
  });

  it('looks up once and serves repeats from cache', async () => {
    const first = await ctx.handlers['lookup.request']?.(lookupInput(), sender);
    expect(first).toMatchObject({ ok: true, data: { cached: false } });
    expect((first as { data: { definition: { translation: string } } }).data.definition.translation).toBe('konsistensi');

    const second = await ctx.handlers['lookup.request']?.(lookupInput(), sender);
    expect(second).toMatchObject({ ok: true, data: { cached: true } });
    expect(ctx.calls).toHaveLength(1);
  });

  it('misses the cache for a different context in the same word', async () => {
    await ctx.handlers['lookup.request']?.(lookupInput(), sender);
    await ctx.handlers['lookup.request']?.(lookupInput({ context: 'A different sentence.' }), sender);
    expect(ctx.calls).toHaveLength(2);
  });

  it('refuses a second concurrent lookup in the same tab', async () => {
    const [a, b] = await Promise.all([
      ctx.handlers['lookup.request']?.(lookupInput(), sender),
      ctx.handlers['lookup.request']?.(lookupInput({ text: 'learning' }), sender),
    ]);
    const outcomes = [a, b];
    expect(outcomes.some((result) => (result as { ok: boolean }).ok === false)).toBe(true);
    expect(ctx.calls).toHaveLength(1);
  });

  it('rate limits repeated lookups', async () => {
    let limited = false;
    for (let index = 0; index < 12; index += 1) {
      const result = await ctx.handlers['lookup.request']?.(
        lookupInput({ context: `context ${index}` }),
        sender,
      );
      if (!(result as { ok: boolean }).ok) {
        limited = true;
        expect(result).toMatchObject({ error: { code: 'RATE_LIMIT' } });
        break;
      }
    }
    expect(limited).toBe(true);
  });

  it('reports provider configuration without exposing the key', async () => {
    const status = await ctx.handlers['provider.status']?.({}, sender);
    expect(status).toMatchObject({ ok: true, data: { configured: true, enabled: true } });
    expect(JSON.stringify(status)).not.toContain('sk-test');
  });

  it('keeps the stored key when the masked field is submitted again', async () => {
    await ctx.handlers['provider.configure']?.({ ...configInput, apiKey: '' }, sender);
    const stored = await ctx.providers.read();
    expect(stored?.apiKey).toBe('sk-test');
    const status = await ctx.providers.status();
    expect(status.configured).toBe(true);
  });

  it('refuses to enable a provider with no key and none stored', async () => {
    const fresh = setup();
    await expect(
      fresh.handlers['provider.configure']?.({ ...configInput, apiKey: '' }, sender),
    ).resolves.toMatchObject({ ok: false, error: { code: 'INVALID_RESPONSE' } });
    expect(fresh.area.data).toEqual({});
  });

  it('refuses to save a provider config without the origin permission', async () => {
    const denied = setup({ permission: false });
    await expect(
      denied.handlers['provider.configure']?.({ ...configInput }, sender),
    ).resolves.toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(denied.area.data).toEqual({});
  });

  it('clears the lookup cache without touching saved vocabulary', async () => {
    await ctx.handlers['lookup.request']?.(lookupInput(), sender);
    const cleared = await ctx.handlers['provider.clearCache']?.({}, sender);
    expect(cleared).toMatchObject({ ok: true, data: { cleared: 1 } });
    const again = await ctx.handlers['lookup.request']?.(lookupInput(), sender);
    expect(again).toMatchObject({ data: { cached: false } });
  });

  it('clears the cache when the provider configuration changes', async () => {
    await ctx.handlers['lookup.request']?.(lookupInput(), sender);
    await ctx.handlers['provider.configure']?.({ ...configInput, model: 'other' }, sender);
    const result = await ctx.handlers['lookup.request']?.(lookupInput(), sender);
    expect(result).toMatchObject({ data: { cached: false } });
  });

  it('tests the configured provider and returns a draft translation', async () => {
    const result = await ctx.handlers['provider.test']?.({ confirm: true }, sender);
    expect(result).toMatchObject({ ok: true, data: { ok: true } });
    const translation = (result as { data: { translation: string } }).data.translation;
    expect(translation).toBe('konsistensi');
    expect(ctx.calls).toHaveLength(1);
  });

  it('tests a saved provider even while lookups are disabled', async () => {
    await ctx.providers.save(validateProviderConfig({ ...configInput, enabled: false }));
    const result = await ctx.handlers['provider.test']?.({ confirm: true }, sender);
    expect(result).toMatchObject({ ok: true, data: { ok: true } });
  });

  it('names the reason when consent or the key is missing', async () => {
    await ctx.providers.save(validateProviderConfig(configInput));
    const withoutConsent = { ...configInput, consent: false, enabled: false };
    await ctx.providers.save(validateProviderConfig(withoutConsent));
    await expect(ctx.handlers['provider.test']?.({ confirm: true }, sender)).resolves.toMatchObject({
      ok: false,
      error: { code: 'PERMISSION_DENIED', message: 'Consent not granted' },
    });
  });

  it('does not test a provider that is not configured', async () => {
    const fresh = setup();
    await expect(fresh.handlers['provider.test']?.({ confirm: true }, sender)).resolves.toMatchObject({
      ok: false,
      error: { code: 'NO_PROVIDER' },
    });
    expect(fresh.calls).toHaveLength(0);
  });
});
