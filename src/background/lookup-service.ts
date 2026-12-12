/**
 * Background lookup orchestration: consent + permission gating,
 * bounded concurrency, per-tab rate limiting, cache-first.
 */
import type { IDBPDatabase } from 'idb';
import type { OperationHandler } from '@/src/background/router';
import type { LookupInput } from '@/src/core/types';
import type { ProviderConfigInput } from '@/src/core/messages';
import { AppError, fail, ok } from '@/src/core/errors';
import { providerFingerprint, validateProviderConfig } from '@/src/dictionary/config';
import { ConcurrencyGate, OpenAICompatibleDictionary, type FetchLike } from '@/src/dictionary/openai-compatible';
import { LookupCache, lookupCacheKey } from '@/src/storage/lookup-cache';
import { ProviderStore } from '@/src/storage/provider-store';
import { openLinguaDb, type LinguaDB } from '@/src/storage/db';

export interface LookupServiceDeps {
  providers: ProviderStore;
  hasPermission(origin: string): Promise<boolean>;
  fetchImpl?: FetchLike;
  rateLimitPerMinute?: number;
}

export class LookupService {
  private dbPromise: Promise<IDBPDatabase<LinguaDB>> | null = null;
  private cachePromise: Promise<LookupCache> | null = null;
  private readonly gate = new ConcurrencyGate(3);
  private readonly recent: Map<string, number[]> = new Map();
  private readonly activeTabs = new Set<string>();

  constructor(private readonly deps: LookupServiceDeps) {}

  private async cache(): Promise<LookupCache> {
    if (!this.cachePromise) {
      this.cachePromise = (async () => {
        this.dbPromise = openLinguaDb();
        return new LookupCache(await this.dbPromise);
      })();
    }
    return this.cachePromise;
  }

  handlers(): Partial<
    Record<'provider.configure' | 'provider.test' | 'provider.status' | 'provider.clearCache' | 'lookup.request', OperationHandler>
  > {
    return {
      'provider.status': async () => ok(await this.deps.providers.status()),

      'provider.configure': async (payload) => {
        const input = payload as ProviderConfigInput | { clear: true };
        if ('clear' in input) return ok(await this.deps.providers.clear());
        // An empty or masked key means "keep the stored one"; the mask itself is
        // never persisted as a key.
        const existing = await this.deps.providers.read();
        const incoming = input.apiKey.trim();
        const apiKey = incoming === '' ? (existing?.apiKey ?? '') : incoming;
        let validated;
        try {
          validated = validateProviderConfig({ ...input, apiKey });
        } catch (error) {
          if (error instanceof AppError) return fail(error.code, error.message);
          throw error;
        }
        if (!(await this.deps.hasPermission(validated.origin))) {
          return fail('PERMISSION_DENIED', 'Grant this provider origin before saving the configuration');
        }
        const status = await this.deps.providers.save(validated);
        await (await this.cache()).clear();
        return ok(status);
      },

      // A connection test does not need the provider to be enabled: it answers
      // "can this endpoint and key reach the model", nothing else.
      'provider.test': async () => {
        const config = await this.deps.providers.read();
        if (!config) return fail('NO_PROVIDER', 'No provider saved');
        if (config.apiKey === '') return fail('NO_PROVIDER', 'No API key saved');
        if (!config.consent) return fail('PERMISSION_DENIED', 'Consent not granted');
        if (!(await this.deps.hasPermission(config.origin))) {
          return fail('PERMISSION_DENIED', 'Provider origin permission missing');
        }
        // The adapter refuses to run while disabled, but a connectivity test is
        // exactly what a disabled configuration needs, so enable it for this call.
        const provider = new OpenAICompatibleDictionary({ ...config, enabled: true }, {
          ...(this.deps.fetchImpl ? { fetchImpl: this.deps.fetchImpl } : {}),
        });
        const definition = await provider.lookup(
          {
            text: 'hello',
            kind: 'word',
            sourceLanguage: 'en',
            targetLanguage: 'id',
            context: 'This is a provider connectivity test.',
          },
          new AbortController().signal,
        );
        return ok({ ok: true, translation: definition.translation });
      },

      'provider.clearCache': async () => {
        const cache = await this.cache();
        const cleared = await cache.count();
        await cache.clear();
        return ok({ cleared });
      },

      'lookup.request': async (payload, sender) => {
        const input = payload as LookupInput;
        const config = await this.deps.providers.read();
        if (!config || !config.enabled || !config.consent) {
          return fail('NO_PROVIDER', 'No dictionary provider is configured');
        }
        if (!(await this.deps.hasPermission(config.origin))) {
          return fail('PERMISSION_DENIED', 'The provider origin permission is missing');
        }
        const tabKey = String(sender.tab?.url ?? sender.url ?? 'unknown');
        if (!this.allow(tabKey)) return fail('RATE_LIMIT', 'Too many lookups; wait a moment');
        if (this.activeTabs.has(tabKey)) return fail('RATE_LIMIT', 'A lookup is already running in this tab');
        this.activeTabs.add(tabKey);

        try {
          const fingerprint = providerFingerprint(config, config.model);
          const key = lookupCacheKey({ providerFingerprint: fingerprint, model: config.model, input });
          const cache = await this.cache();
          const hit = await cache.get(key);
          if (hit) return ok({ definition: hit, cached: true });

          const provider = new OpenAICompatibleDictionary(config, {
            ...(this.deps.fetchImpl ? { fetchImpl: this.deps.fetchImpl } : {}),
          });
          const definition = await this.gate.run(() => provider.lookup(input, new AbortController().signal));
          await cache.set(key, definition);
          return ok({ definition, cached: false });
        } finally {
          this.activeTabs.delete(tabKey);
        }
      },
    };
  }

  private allow(tabKey: string): boolean {
    const limit = this.deps.rateLimitPerMinute ?? 10;
    const now = Date.now();
    const window = (this.recent.get(tabKey) ?? []).filter((time) => now - time < 60_000);
    if (window.length >= limit) {
      this.recent.set(tabKey, window);
      return false;
    }
    window.push(now);
    this.recent.set(tabKey, window);
    return true;
  }

  async close(): Promise<void> {
    const db = await this.dbPromise;
    db?.close();
    this.dbPromise = null;
    this.cachePromise = null;
  }
}
