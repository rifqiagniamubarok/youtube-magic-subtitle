/**
 * Settings defaults, validation and schema versioning.
 * Pure module: storage and messaging live elsewhere.
 */
import type { Layout, PublicSettings, SubtitleMode } from '@/src/core/types';
import { fail, ok, type Result } from '@/src/core/errors';
import { clamp } from '@/src/utils/limits';
import { isPlausibleLanguageTag } from '@/src/utils/language';

export const SETTINGS_SCHEMA_VERSION = 1 as const;
export const SETTINGS_STORAGE_KEY = 'linguacaption.settings';

export const DEFAULT_SETTINGS: PublicSettings = {
  schemaVersion: SETTINGS_SCHEMA_VERSION,
  enabled: false,
  layout: 'native',
  subtitleMode: 'dual',
  sourceLanguage: 'auto',
  targetLanguage: 'id',
  autoPauseOnLookup: true,
  autoResumeAfterLookup: false,
  hideNative: true,
  primaryFontPx: 24,
  secondaryFontPx: 18,
  primaryColor: '#ffffff',
  secondaryColor: '#ffe082',
  backgroundOpacity: 0.7,
  position: { x: 0.5, y: 1 },
  followTranscript: true,
  highlightSaved: false,
};

const LAYOUTS: readonly Layout[] = ['native', 'floating', 'transcript'];
const MODES: readonly SubtitleMode[] = ['original', 'dual', 'translated'];
const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/u;

export interface SettingsReadResult {
  settings: PublicSettings;
  /** Stored schema is newer than this build: never overwrite it. */
  futureSchema: boolean;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function language(value: unknown, fallback: string): string {
  return typeof value === 'string' && isPlausibleLanguageTag(value) ? value : fallback;
}

function fontSize(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(clamp(value, 12, 48)) : fallback;
}

function color(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX_COLOR.test(value) ? value : fallback;
}

function unit(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, 0, 1) : fallback;
}

function position(value: unknown, fallback: { x: number; y: number }): { x: number; y: number } {
  if (typeof value !== 'object' || value === null) return { ...fallback };
  const record = value as Record<string, unknown>;
  return { x: unit(record.x, fallback.x), y: unit(record.y, fallback.y) };
}

/** Reads stored settings defensively: valid fields survive, corrupt ones reset. */
export function readSettings(raw: unknown): SettingsReadResult {
  const base = { ...DEFAULT_SETTINGS, position: { ...DEFAULT_SETTINGS.position } };
  if (typeof raw !== 'object' || raw === null) return { settings: base, futureSchema: false };

  const record = raw as Record<string, unknown>;
  const version = typeof record.schemaVersion === 'number' ? record.schemaVersion : SETTINGS_SCHEMA_VERSION;
  if (version > SETTINGS_SCHEMA_VERSION) return { settings: base, futureSchema: true };

  const layout = record.layout;
  const mode = record.subtitleMode;
  const sourceLanguage = record.sourceLanguage;

  return {
    settings: {
      schemaVersion: SETTINGS_SCHEMA_VERSION,
      enabled: bool(record.enabled, base.enabled),
      layout: LAYOUTS.includes(layout as Layout) ? (layout as Layout) : base.layout,
      subtitleMode: MODES.includes(mode as SubtitleMode) ? (mode as SubtitleMode) : base.subtitleMode,
      sourceLanguage:
        sourceLanguage === 'auto' ? 'auto' : language(sourceLanguage, base.sourceLanguage),
      targetLanguage: language(record.targetLanguage, base.targetLanguage),
      autoPauseOnLookup: bool(record.autoPauseOnLookup, base.autoPauseOnLookup),
      autoResumeAfterLookup: bool(record.autoResumeAfterLookup, base.autoResumeAfterLookup),
      hideNative: bool(record.hideNative, base.hideNative),
      primaryFontPx: fontSize(record.primaryFontPx, base.primaryFontPx),
      secondaryFontPx: fontSize(record.secondaryFontPx, base.secondaryFontPx),
      primaryColor: color(record.primaryColor, base.primaryColor),
      secondaryColor: color(record.secondaryColor, base.secondaryColor),
      backgroundOpacity: unit(record.backgroundOpacity, base.backgroundOpacity),
      position: position(record.position, base.position),
      followTranscript: bool(record.followTranscript, base.followTranscript),
      highlightSaved: bool(record.highlightSaved, base.highlightSaved),
    },
    futureSchema: false,
  };
}

const PATCH_KEYS = new Set<keyof PublicSettings>([
  'enabled',
  'layout',
  'subtitleMode',
  'sourceLanguage',
  'targetLanguage',
  'autoPauseOnLookup',
  'autoResumeAfterLookup',
  'hideNative',
  'primaryFontPx',
  'secondaryFontPx',
  'primaryColor',
  'secondaryColor',
  'backgroundOpacity',
  'position',
  'followTranscript',
  'highlightSaved',
]);

/**
 * Strict patch validation: an unknown key or an out-of-contract value rejects
 * the whole patch, so UI bugs cannot silently persist bad state.
 */
export function sanitizePatch(raw: unknown): Result<Partial<PublicSettings>> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return fail('INVALID_RESPONSE', 'Settings patch must be an object');
  }
  const patch: Partial<PublicSettings> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!PATCH_KEYS.has(key as keyof PublicSettings)) {
      return fail('INVALID_RESPONSE', `Unknown settings key: ${key.slice(0, 40)}`);
    }
    switch (key) {
      case 'schemaVersion':
        return fail('INVALID_RESPONSE', 'schemaVersion is not patchable');
      case 'layout':
        if (!LAYOUTS.includes(value as Layout)) return fail('INVALID_RESPONSE', 'Invalid layout');
        patch.layout = value as Layout;
        break;
      case 'subtitleMode':
        if (!MODES.includes(value as SubtitleMode)) return fail('INVALID_RESPONSE', 'Invalid subtitle mode');
        patch.subtitleMode = value as SubtitleMode;
        break;
      case 'sourceLanguage':
        if (value !== 'auto' && !(typeof value === 'string' && isPlausibleLanguageTag(value))) {
          return fail('INVALID_RESPONSE', 'Invalid source language');
        }
        patch.sourceLanguage = value;
        break;
      case 'targetLanguage':
        if (typeof value !== 'string' || !isPlausibleLanguageTag(value)) {
          return fail('INVALID_RESPONSE', 'Invalid target language');
        }
        patch.targetLanguage = value;
        break;
      case 'primaryColor':
      case 'secondaryColor':
        if (typeof value !== 'string' || !HEX_COLOR.test(value)) return fail('INVALID_RESPONSE', `Invalid ${key}`);
        patch[key] = value;
        break;
      case 'primaryFontPx':
      case 'secondaryFontPx':
        if (typeof value !== 'number' || !Number.isFinite(value)) return fail('INVALID_RESPONSE', `Invalid ${key}`);
        patch[key] = Math.round(clamp(value, 12, 48));
        break;
      case 'backgroundOpacity':
        if (typeof value !== 'number' || !Number.isFinite(value)) return fail('INVALID_RESPONSE', `Invalid ${key}`);
        patch[key] = clamp(value, 0, 1);
        break;
      case 'position': {
        const record = value as Record<string, unknown>;
        if (typeof value !== 'object' || value === null || typeof record.x !== 'number' || typeof record.y !== 'number') {
          return fail('INVALID_RESPONSE', 'Invalid position');
        }
        patch.position = { x: clamp(record.x, 0, 1), y: clamp(record.y, 0, 1) };
        break;
      }
      default:
        if (typeof value !== 'boolean') return fail('INVALID_RESPONSE', `Invalid ${key}`);
        (patch as Record<string, unknown>)[key] = value;
    }
  }
  return ok(patch);
}

export function applyPatch(current: PublicSettings, patch: Partial<PublicSettings>): PublicSettings {
  return {
    ...current,
    ...patch,
    position: patch.position ? { ...patch.position } : { ...current.position },
    schemaVersion: SETTINGS_SCHEMA_VERSION,
  };
}
