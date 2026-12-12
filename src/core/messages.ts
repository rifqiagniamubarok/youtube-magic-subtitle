/**
 * Runtime messaging contract: discriminated requests, validated
 * payloads, explicit sender policy. Bridge messages never travel through here.
 */
import type { LookupInput, PublicSettings, SelectionKind, VocabularyEntry } from '@/src/core/types';
import { isWithinSelectionBounds, LIMITS, truncateCodePoints } from '@/src/utils/limits';
import { isPlausibleLanguageTag } from '@/src/utils/language';
import { fail, ok, type Result, type SerializedError } from '@/src/core/errors';
import { sanitizePatch } from '@/src/core/settings';

export type RuntimeRequestType =
  | 'settings.get'
  | 'settings.patch'
  | 'settings.setPosition'
  | 'provider.configure'
  | 'provider.test'
  | 'provider.status'
  | 'provider.clearCache'
  | 'lookup.request'
  | 'vocab.save'
  | 'vocab.list'
  | 'vocab.update'
  | 'vocab.delete'
  | 'vocab.has'
  | 'vocab.definition'
  | 'options.open';

export interface ProviderConfigInput {
  baseUrl: string;
  apiKey: string;
  model: string;
  enabled: boolean;
  consent: boolean;
}

/** Definition payload accepted from the content script (AI or manual). */
export interface DefinitionInput {
  translation: string;
  lemma?: string;
  partOfSpeech?: string;
  explanation?: string;
  example?: string;
  synonyms?: string[];
  antonyms?: string[];
  wordFamily?: string[];
  provider: 'ai' | 'manual';
}

export interface VocabSaveInput {
  text: string;
  kind: SelectionKind;
  sourceLanguage: string;
  targetLanguage: string;
  occurrence: {
    videoId: string;
    videoTitle?: string;
    timestampMs: number;
    originalContext: string;
    translatedContext?: string;
    surfaceForm: string;
  };
  definition?: DefinitionInput;
}

export interface VocabQuery {
  search?: string;
  sourceLanguage?: string;
  targetLanguage?: string;
  kind?: SelectionKind | 'all';
  sort?: 'newest' | 'oldest';
  page?: number;
  pageSize?: number;
}

export interface VocabUpdateInput {
  id: string;
  definition?: { translation: string };
}

export interface VocabDefinitionQuery {
  text: string;
  kind: SelectionKind;
  sourceLanguage: string;
  targetLanguage: string;
}

export interface RequestPayloads {
  'settings.get': Record<string, never>;
  'settings.patch': Partial<PublicSettings>;
  'settings.setPosition': { x: number; y: number };
  'provider.configure': ProviderConfigInput | { clear: true };
  'provider.test': { confirm: true };
  'provider.status': Record<string, never>;
  'provider.clearCache': Record<string, never>;
  'lookup.request': LookupInput;
  'vocab.save': VocabSaveInput;
  'vocab.list': VocabQuery;
  'vocab.update': VocabUpdateInput;
  'vocab.delete': { id: string };
  'vocab.has': { keys: string[] };
  'vocab.definition': VocabDefinitionQuery;
  'options.open': { panel: SettingsPanel };
}

export type RuntimeRequest = {
  [K in RuntimeRequestType]: { type: K; requestId: string; payload: RequestPayloads[K] };
}[RuntimeRequestType];

export interface RuntimeResponse {
  requestId: string;
  ok: boolean;
  data?: unknown;
  error?: SerializedError;
}

export interface SettingsChangedNotification {
  type: 'settings.changed';
  payload: PublicSettings;
}

export const SETTINGS_PANELS = [
  'languages',
  'playback',
  'appearance',
  'provider',
  'vocabulary',
  'changelog',
  'privacy',
] as const;
export type SettingsPanel = (typeof SETTINGS_PANELS)[number];

export const MESSAGE_SIZE_LIMIT = 64 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requestId(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= 64 ? value : undefined;
}

function boundedText(value: unknown, max: number, allowEmpty = false): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!allowEmpty && trimmed === '') return undefined;
  if ([...trimmed].length > max) return undefined;
  return truncatedOrSame(trimmed, max);
}

function truncatedOrSame(value: string, max: number): string {
  return truncateCodePoints(value, max);
}

function parseLookupInput(raw: unknown): Result<LookupInput> {
  if (!isRecord(raw)) return fail('INVALID_RESPONSE', 'lookup.request payload must be an object');
  const text = boundedText(raw.text, LIMITS.selectionMax);
  if (!text || !isWithinSelectionBounds(text)) return fail('INVALID_RESPONSE', 'Invalid selection text');
  if (raw.kind !== 'word' && raw.kind !== 'phrase') return fail('INVALID_RESPONSE', 'Invalid selection kind');
  if (typeof raw.sourceLanguage !== 'string' || !isPlausibleLanguageTag(raw.sourceLanguage)) {
    return fail('INVALID_RESPONSE', 'Invalid source language');
  }
  if (typeof raw.targetLanguage !== 'string' || !isPlausibleLanguageTag(raw.targetLanguage)) {
    return fail('INVALID_RESPONSE', 'Invalid target language');
  }
  const context = boundedText(raw.context, LIMITS.contextMax);
  if (!context) return fail('INVALID_RESPONSE', 'Invalid context');
  const translatedContext =
    typeof raw.translatedContext === 'string' ? boundedText(raw.translatedContext, LIMITS.contextMax, true) : undefined;
  return ok({
    text,
    kind: raw.kind,
    sourceLanguage: raw.sourceLanguage,
    targetLanguage: raw.targetLanguage,
    context,
    ...(translatedContext === undefined ? {} : { translatedContext }),
  });
}

function parseList(value: unknown, max: number): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: string[] = [];
  for (const entry of value.slice(0, LIMITS.listMaxItems)) {
    const text = boundedText(entry, max, true);
    if (text) items.push(text);
  }
  return items.length > 0 ? items : undefined;
}

export function parseDefinitionInput(raw: unknown): Result<DefinitionInput> {
  if (!isRecord(raw)) return fail('INVALID_RESPONSE', 'Invalid definition');
  const provider = raw.provider === 'ai' ? 'ai' : raw.provider === 'manual' ? 'manual' : undefined;
  if (!provider) return fail('INVALID_RESPONSE', 'Invalid definition provider');
  const translation = boundedText(raw.translation, LIMITS.translationMax, true);
  if (translation === undefined) return fail('INVALID_RESPONSE', 'Invalid definition');
  if (translation === '' && raw.explanation === undefined) {
    return fail('INVALID_RESPONSE', 'Empty definition');
  }
  const definition: DefinitionInput = { translation, provider };
  const lemma = boundedText(raw.lemma, LIMITS.listItemMax, true);
  const partOfSpeech = boundedText(raw.partOfSpeech, 40, true);
  const explanation = boundedText(raw.explanation, LIMITS.explanationMax, true);
  const example = boundedText(raw.example, LIMITS.translationMax, true);
  const synonyms = parseList(raw.synonyms, LIMITS.listItemMax);
  const antonyms = parseList(raw.antonyms, LIMITS.listItemMax);
  const wordFamily = parseList(raw.wordFamily, LIMITS.listItemMax);
  if (lemma) definition.lemma = lemma;
  if (partOfSpeech) definition.partOfSpeech = partOfSpeech;
  if (explanation) definition.explanation = explanation;
  if (example) definition.example = example;
  if (synonyms) definition.synonyms = synonyms;
  if (antonyms) definition.antonyms = antonyms;
  if (wordFamily) definition.wordFamily = wordFamily;
  return ok(definition);
}

function parseVocabSaveInput(raw: unknown): Result<VocabSaveInput> {
  if (!isRecord(raw)) return fail('INVALID_RESPONSE', 'vocab.save payload must be an object');
  const text = boundedText(raw.text, LIMITS.selectionMax);
  if (!text || !isWithinSelectionBounds(text)) return fail('INVALID_RESPONSE', 'Invalid vocabulary text');
  if (raw.kind !== 'word' && raw.kind !== 'phrase') return fail('INVALID_RESPONSE', 'Invalid selection kind');
  if (typeof raw.sourceLanguage !== 'string' || !isPlausibleLanguageTag(raw.sourceLanguage)) {
    return fail('INVALID_RESPONSE', 'Invalid source language');
  }
  if (typeof raw.targetLanguage !== 'string' || !isPlausibleLanguageTag(raw.targetLanguage)) {
    return fail('INVALID_RESPONSE', 'Invalid target language');
  }
  if (!isRecord(raw.occurrence)) return fail('INVALID_RESPONSE', 'Missing occurrence');
  const occurrence = raw.occurrence;
  if (typeof occurrence.videoId !== 'string' || !/^[A-Za-z0-9_-]{11}$/u.test(occurrence.videoId)) {
    return fail('INVALID_RESPONSE', 'Invalid video id');
  }
  if (typeof occurrence.timestampMs !== 'number' || !Number.isFinite(occurrence.timestampMs) || occurrence.timestampMs < 0) {
    return fail('INVALID_RESPONSE', 'Invalid timestamp');
  }
  const originalContext = boundedText(occurrence.originalContext, LIMITS.contextMax);
  if (!originalContext) return fail('INVALID_RESPONSE', 'Invalid original context');
  const surfaceForm = boundedText(occurrence.surfaceForm, LIMITS.selectionMax);
  if (!surfaceForm) return fail('INVALID_RESPONSE', 'Invalid surface form');
  const translatedContext =
    typeof occurrence.translatedContext === 'string'
      ? boundedText(occurrence.translatedContext, LIMITS.contextMax, true)
      : undefined;
  const videoTitle =
    typeof occurrence.videoTitle === 'string' ? boundedText(occurrence.videoTitle, LIMITS.titleMax, true) : undefined;

  let definition: VocabSaveInput['definition'];
  if (isRecord(raw.definition)) {
    const parsedDefinition = parseDefinitionInput(raw.definition);
    if (!parsedDefinition.ok) return fail(parsedDefinition.error.code, parsedDefinition.error.message);
    definition = parsedDefinition.data;
  }

  return ok({
    text,
    kind: raw.kind,
    sourceLanguage: raw.sourceLanguage,
    targetLanguage: raw.targetLanguage,
    occurrence: {
      videoId: occurrence.videoId,
      ...(videoTitle ? { videoTitle } : {}),
      timestampMs: Math.floor(occurrence.timestampMs),
      originalContext,
      ...(translatedContext ? { translatedContext } : {}),
      surfaceForm,
    },
    ...(definition ? { definition } : {}),
  });
}

function parseVocabQuery(raw: unknown): Result<VocabQuery> {
  if (!isRecord(raw)) return fail('INVALID_RESPONSE', 'vocab.list payload must be an object');
  const query: VocabQuery = {};
  if (raw.search !== undefined) {
    if (typeof raw.search !== 'string' || raw.search.length > 200) return fail('INVALID_RESPONSE', 'Invalid search');
    query.search = raw.search.trim();
  }
  if (raw.sourceLanguage !== undefined) {
    if (typeof raw.sourceLanguage !== 'string' || !isPlausibleLanguageTag(raw.sourceLanguage)) {
      return fail('INVALID_RESPONSE', 'Invalid source language filter');
    }
    query.sourceLanguage = raw.sourceLanguage;
  }
  if (raw.targetLanguage !== undefined) {
    if (typeof raw.targetLanguage !== 'string' || !isPlausibleLanguageTag(raw.targetLanguage)) {
      return fail('INVALID_RESPONSE', 'Invalid target language filter');
    }
    query.targetLanguage = raw.targetLanguage;
  }
  if (raw.kind !== undefined) {
    if (raw.kind !== 'word' && raw.kind !== 'phrase' && raw.kind !== 'all') return fail('INVALID_RESPONSE', 'Invalid kind filter');
    query.kind = raw.kind;
  }
  if (raw.sort !== undefined) {
    if (raw.sort !== 'newest' && raw.sort !== 'oldest') return fail('INVALID_RESPONSE', 'Invalid sort');
    query.sort = raw.sort;
  }
  if (raw.page !== undefined) {
    if (typeof raw.page !== 'number' || !Number.isInteger(raw.page) || raw.page < 0) return fail('INVALID_RESPONSE', 'Invalid page');
    query.page = raw.page;
  }
  if (raw.pageSize !== undefined) {
    if (typeof raw.pageSize !== 'number' || !Number.isInteger(raw.pageSize) || raw.pageSize < 1 || raw.pageSize > 100) {
      return fail('INVALID_RESPONSE', 'Invalid page size');
    }
    query.pageSize = raw.pageSize;
  }
  return ok(query);
}

function parseProviderConfig(raw: unknown): Result<ProviderConfigInput | { clear: true }> {
  if (isRecord(raw) && raw.clear === true) return ok({ clear: true });
  if (!isRecord(raw)) return fail('INVALID_RESPONSE', 'Invalid provider configuration');
  if (typeof raw.baseUrl !== 'string' || raw.baseUrl.length > 300) return fail('INVALID_RESPONSE', 'Invalid base URL');
  if (typeof raw.apiKey !== 'string' || raw.apiKey.length > 400) return fail('INVALID_RESPONSE', 'Invalid API key');
  if (typeof raw.model !== 'string' || raw.model.length > 120) return fail('INVALID_RESPONSE', 'Invalid model id');
  if (typeof raw.enabled !== 'boolean' || typeof raw.consent !== 'boolean') {
    return fail('INVALID_RESPONSE', 'Invalid provider flags');
  }
  return ok({ baseUrl: raw.baseUrl, apiKey: raw.apiKey, model: raw.model, enabled: raw.enabled, consent: raw.consent });
}

/** Validates an incoming runtime request. Unknown shapes are rejected outright. */
export function parseRuntimeRequest(raw: unknown): { request: RuntimeRequest } | { error: SerializedError; requestId: string } {
  const asRecord = isRecord(raw) ? raw : {};
  const id = requestId(asRecord.requestId) ?? '';
  const reject = (message: string) => ({ error: { code: 'INVALID_RESPONSE' as const, message }, requestId: id });
  if (!isRecord(raw)) return reject('Malformed request');
  const type = raw.type;
  if (typeof type !== 'string') return reject('Missing request type');

  switch (type) {
    case 'settings.get':
    case 'provider.status':
    case 'provider.clearCache':
      return { request: { type, requestId: id, payload: {} } };
    case 'settings.patch': {
      const validated = sanitizePatch(raw.payload);
      if (!validated.ok) return reject(validated.error.message);
      return { request: { type, requestId: id, payload: validated.data } };
    }
    case 'settings.setPosition': {
      if (!isRecord(raw.payload)) return reject('Invalid position payload');
      const x = raw.payload.x;
      const y = raw.payload.y;
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
        return reject('Invalid position');
      }
      return { request: { type, requestId: id, payload: { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) } } };
    }
    case 'provider.configure': {
      const parsed = parseProviderConfig(raw.payload);
      if (!parsed.ok) return reject(parsed.error.message);
      return { request: { type, requestId: id, payload: parsed.data } };
    }
    case 'provider.test':
      return { request: { type, requestId: id, payload: { confirm: true } } };
    case 'lookup.request': {
      const parsed = parseLookupInput(raw.payload);
      if (!parsed.ok) return reject(parsed.error.message);
      return { request: { type, requestId: id, payload: parsed.data } };
    }
    case 'vocab.save': {
      const parsed = parseVocabSaveInput(raw.payload);
      if (!parsed.ok) return reject(parsed.error.message);
      return { request: { type, requestId: id, payload: parsed.data } };
    }
    case 'vocab.list': {
      const parsed = parseVocabQuery(raw.payload);
      if (!parsed.ok) return reject(parsed.error.message);
      return { request: { type, requestId: id, payload: parsed.data } };
    }
    case 'vocab.update': {
      if (!isRecord(raw.payload) || typeof raw.payload.id !== 'string' || raw.payload.id === '') {
        return reject('Invalid vocabulary id');
      }
      let definition: VocabUpdateInput['definition'];
      if (isRecord(raw.payload.definition)) {
        const translation = boundedText(raw.payload.definition.translation, LIMITS.translationMax, true);
        if (translation === undefined) return reject('Invalid definition');
        definition = { translation };
      }
      return { request: { type, requestId: id, payload: { id: raw.payload.id, ...(definition ? { definition } : {}) } } };
    }
    case 'vocab.delete': {
      if (!isRecord(raw.payload) || typeof raw.payload.id !== 'string' || raw.payload.id === '') {
        return reject('Invalid vocabulary id');
      }
      return { request: { type, requestId: id, payload: { id: raw.payload.id } } };
    }
    case 'options.open': {
      const panel = isRecord(raw.payload) ? raw.payload.panel : undefined;
      if (typeof panel !== 'string' || !(SETTINGS_PANELS as readonly string[]).includes(panel)) {
        return reject('Invalid settings panel');
      }
      return { request: { type, requestId: id, payload: { panel: panel as SettingsPanel } } };
    }
    case 'vocab.definition': {
      if (!isRecord(raw.payload)) return reject('Invalid definition query');
      const text = boundedText(raw.payload.text, LIMITS.selectionMax);
      if (!text || !isWithinSelectionBounds(text)) return reject('Invalid vocabulary text');
      if (raw.payload.kind !== 'word' && raw.payload.kind !== 'phrase') return reject('Invalid selection kind');
      if (typeof raw.payload.sourceLanguage !== 'string' || !isPlausibleLanguageTag(raw.payload.sourceLanguage)) {
        return reject('Invalid source language');
      }
      if (typeof raw.payload.targetLanguage !== 'string' || !isPlausibleLanguageTag(raw.payload.targetLanguage)) {
        return reject('Invalid target language');
      }
      return {
        request: {
          type,
          requestId: id,
          payload: {
            text,
            kind: raw.payload.kind,
            sourceLanguage: raw.payload.sourceLanguage,
            targetLanguage: raw.payload.targetLanguage,
          },
        },
      };
    }
    case 'vocab.has': {
      if (!isRecord(raw.payload) || !Array.isArray(raw.payload.keys)) return reject('Invalid key list');
      const keys = raw.payload.keys.filter((key): key is string => typeof key === 'string' && key.length <= 400);
      if (keys.length > 500) return reject('Too many keys');
      return { request: { type, requestId: id, payload: { keys } } };
    }
    default:
      return reject('Unknown request type');
  }
}

export type SenderClass = 'extension-ui' | 'youtube-content' | 'unknown';

export interface SenderLike {
  id?: string | undefined;
  url?: string | undefined;
  origin?: string | undefined;
  frameId?: number | undefined;
  tab?: { url?: string | undefined } | undefined;
}

export function classifySender(sender: SenderLike, extensionId: string, extensionOrigin: string): SenderClass {
  if (sender.id !== extensionId) return 'unknown';
  const url = sender.url ?? sender.tab?.url ?? '';
  if (url.startsWith(extensionOrigin)) return 'extension-ui';
  if ((sender.origin === 'https://www.youtube.com' || url.startsWith('https://www.youtube.com/')) && sender.frameId === 0) {
    return 'youtube-content';
  }
  return 'unknown';
}

const POLICY: Record<RuntimeRequestType, SenderClass[]> = {
  'settings.get': ['extension-ui', 'youtube-content'],
  'settings.patch': ['extension-ui'],
  'settings.setPosition': ['extension-ui', 'youtube-content'],
  'provider.configure': ['extension-ui'],
  'provider.test': ['extension-ui'],
  'provider.status': ['extension-ui', 'youtube-content'],
  'provider.clearCache': ['extension-ui'],
  'lookup.request': ['extension-ui', 'youtube-content'],
  'vocab.save': ['extension-ui', 'youtube-content'],
  'vocab.list': ['extension-ui'],
  'vocab.update': ['extension-ui'],
  'vocab.delete': ['extension-ui'],
  'vocab.has': ['extension-ui', 'youtube-content'],
  'vocab.definition': ['extension-ui', 'youtube-content'],
  'options.open': ['extension-ui', 'youtube-content'],
};

/** Privileged operations are additionally restricted to their own page. */
const PATH_POLICY: Partial<Record<RuntimeRequestType, string[]>> = {
  'provider.configure': ['options'],
  'provider.test': ['options'],
  'provider.clearCache': ['options'],
};

export function isOperationAllowed(type: RuntimeRequestType, sender: SenderLike, extensionId: string, extensionOrigin: string): boolean {
  const kind = classifySender(sender, extensionId, extensionOrigin);
  if (kind === 'unknown') return false;
  if (kind === 'youtube-content' && !POLICY[type].includes('youtube-content')) return false;
  const allowedPaths = PATH_POLICY[type];
  if (allowedPaths && kind === 'extension-ui') {
    const url = sender.url ?? '';
    const path = url.slice(extensionOrigin.length).split(/[?#]/u)[0] ?? '';
    return allowedPaths.some((segment) => path.startsWith(segment) || path.includes(`/${segment}`));
  }
  return POLICY[type].includes(kind);
}

export interface VocabularyListPage {
  entries: VocabularyEntry[];
  total: number;
  page: number;
  pageSize: number;
}
