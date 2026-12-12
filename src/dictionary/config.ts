/**
 * OpenAI-compatible provider configuration validation.
 * Pure: no storage, no network, no secrets beyond what is passed in.
 */
import { AppError } from '@/src/core/errors';

export interface ProviderEndpoint {
  /** Origin used for the optional host permission, e.g. https://provider.example */
  origin: string;
  /** Base URL without a trailing slash. */
  baseUrl: string;
  /** Derived once: `${baseUrl}/chat/completions`. */
  endpoint: string;
}

export interface ValidatedProviderConfig extends ProviderEndpoint {
  apiKey: string;
  model: string;
  enabled: boolean;
  consent: boolean;
}

const MAX_URL = 300;
const MAX_KEY = 400;
const MAX_MODEL = 120;

/**
 * Accepts an https base URL and derives the chat endpoint once. Rejects
 * credentials, query strings, fragments, non-https and already-complete
 * endpoints, so a stored value can never point somewhere unexpected.
 */
export function validateProviderBaseUrl(raw: string): ProviderEndpoint {
  const trimmed = raw.trim();
  if (trimmed === '' || trimmed.length > MAX_URL) throw new AppError('INVALID_RESPONSE', 'Invalid provider base URL');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new AppError('INVALID_RESPONSE', 'Provider base URL is not a valid URL');
  }
  if (url.protocol !== 'https:') throw new AppError('INVALID_RESPONSE', 'Provider base URL must use https');
  if (url.username !== '' || url.password !== '') {
    throw new AppError('INVALID_RESPONSE', 'Provider base URL must not contain credentials');
  }
  if (url.search !== '' || url.hash !== '') {
    throw new AppError('INVALID_RESPONSE', 'Provider base URL must not contain query or fragment');
  }
  const baseUrl = `${url.origin}${url.pathname}`.replace(/\/+$/u, '');
  if (baseUrl.endsWith('/chat/completions')) {
    throw new AppError('INVALID_RESPONSE', 'Enter the API base URL (e.g. https://provider.example/v1), not the chat endpoint');
  }
  return { origin: url.origin, baseUrl, endpoint: `${baseUrl}/chat/completions` };
}

export function validateProviderConfig(input: {
  baseUrl: string;
  apiKey: string;
  model: string;
  enabled: boolean;
  consent: boolean;
}): ValidatedProviderConfig {
  const endpoint = validateProviderBaseUrl(input.baseUrl);
  const apiKey = input.apiKey.trim();
  const model = input.model.trim();
  if (input.enabled && apiKey === '') throw new AppError('INVALID_RESPONSE', 'An API key is required when the provider is enabled');
  if (apiKey.length > MAX_KEY) throw new AppError('INVALID_RESPONSE', 'API key is too long');
  if (input.enabled && model === '') throw new AppError('INVALID_RESPONSE', 'A model id is required when the provider is enabled');
  if (model.length > MAX_MODEL) throw new AppError('INVALID_RESPONSE', 'Model id is too long');
  if (!/^[\w.:\-/]+$/u.test(model) && model !== '') throw new AppError('INVALID_RESPONSE', 'Model id contains invalid characters');
  if (input.enabled && !input.consent) {
    throw new AppError('PERMISSION_DENIED', 'Consent is required before enabling a dictionary provider');
  }
  return {
    ...endpoint,
    apiKey,
    model,
    enabled: input.enabled,
    consent: input.consent,
  };
}

/** Non-secret identifier of a provider setup, for lookup cache keys. */
export function providerFingerprint(endpoint: Pick<ProviderEndpoint, 'endpoint'>, model: string): string {
  return `${endpoint.endpoint}#${model}`;
}

export function originPattern(origin: string): string {
  return `${origin}/*`;
}

export interface RedactedProviderStatus {
  configured: boolean;
  enabled: boolean;
  consent: boolean;
  origin?: string;
  baseUrl?: string;
  model?: string;
}
