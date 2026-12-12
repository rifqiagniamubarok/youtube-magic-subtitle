/**
 * Background-only OpenAI-compatible adapter.
 * Non-streaming, bounded, no redirects, no automatic retry, no secret in errors.
 */
import type { Definition, LookupInput } from '@/src/core/types';
import { AppError } from '@/src/core/errors';
import type { ValidatedProviderConfig } from '@/src/dictionary/config';
import { buildChatRequest, extractMessageContent, MAX_RESPONSE_BYTES, parseDefinitionResponse } from '@/src/dictionary/prompt';

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface AdapterOptions {
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

const MAX_REQUEST_CHARS = 16 * 1024;

function mapStatus(status: number): AppError {
  if (status === 401 || status === 403) return new AppError('PERMISSION_DENIED', 'Provider rejected the credentials');
  if (status === 429) return new AppError('RATE_LIMIT', 'Provider rate limit reached; try again later');
  if (status >= 500) return new AppError('NETWORK', 'Provider is unavailable right now');
  return new AppError('INVALID_RESPONSE', `Provider returned status ${status}`);
}

export class OpenAICompatibleDictionary {
  readonly kind = 'ai' as const;

  constructor(
    private readonly config: ValidatedProviderConfig,
    private readonly options: AdapterOptions = {},
  ) {}

  get configured(): boolean {
    return this.config.enabled && this.config.consent && this.config.apiKey !== '';
  }

  async lookup(input: LookupInput, signal: AbortSignal): Promise<Definition> {
    if (!this.configured) throw new AppError('NO_PROVIDER', 'No dictionary provider is configured');
    const body = buildChatRequest(this.config.model, input);
    const serialized = JSON.stringify(body);
    if (serialized.length > MAX_REQUEST_CHARS) throw new AppError('INVALID_RESPONSE', 'Lookup payload is too large');

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 15_000);
    const onAbort = () => controller.abort();
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      const fetchImpl = this.options.fetchImpl ?? ((url, init) => fetch(url, init));
      const response = await fetchImpl(this.config.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: serialized,
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
        signal: controller.signal,
      });

      if (!response.ok) throw mapStatus(response.status);

      const text = await response.text();
      if (text.length > MAX_RESPONSE_BYTES) throw new AppError('INVALID_RESPONSE', 'Provider response is too large');
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new AppError('INVALID_RESPONSE', 'Provider response was not valid JSON');
      }
      return parseDefinitionResponse(extractMessageContent(parsed));
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (signal.aborted) throw new AppError('ABORTED', 'Lookup aborted');
      if (controller.signal.aborted) throw new AppError('NETWORK', 'Provider request timed out');
      const message = error instanceof Error ? error.message : 'Provider request failed';
      throw new AppError('NETWORK', message.slice(0, 160));
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', onAbort);
    }
  }
}

/** Small concurrency gate so provider requests stay bounded. */
export class ConcurrencyGate {
  private active = 0;
  private readonly queue: (() => void)[] = [];

  constructor(private readonly limit = 3) {}

  get pending(): number {
    return this.queue.length;
  }

  get running(): number {
    return this.active;
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}
