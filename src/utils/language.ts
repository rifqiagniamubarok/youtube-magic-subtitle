/** BCP-47 helpers. No third-party data; formatting only. */

const LANGUAGE_ALIASES: Record<string, string> = {
  in: 'id', // legacy Indonesian
  iw: 'he',
  ji: 'yi',
};

/** Lowercases the primary subtag, title-cases script, upper-cases region. */
export function canonicalizeLanguage(tag: string): string {
  const parts = tag.trim().replace(/_/gu, '-').split('-').filter(Boolean);
  if (parts.length === 0) return '';
  const primary = (parts[0] ?? '').toLowerCase();
  const normalized = (LANGUAGE_ALIASES[primary] ?? primary) as string;
  const rest = parts.slice(1).map((part) => {
    if (part.length === 4) return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
    if (part.length === 2 || part.length === 3) return part.toUpperCase();
    return part.toLowerCase();
  });
  return [normalized, ...rest].join('-');
}

export function primaryLanguage(tag: string): string {
  return canonicalizeLanguage(tag).split('-')[0] ?? '';
}

/** Script subtag (e.g. `Hans`) or '' when absent. */
export function scriptSubtag(tag: string): string {
  const part = canonicalizeLanguage(tag)
    .split('-')
    .slice(1)
    .find((subtag) => subtag.length === 4);
  return part ?? '';
}

export type LanguageMatch = 'exact' | 'primary' | 'none';

/**
 * Exact match wins. Primary-only match is allowed unless scripts conflict
 * (zh-Hans vs zh-Hant are never merged).
 */
export function matchLanguage(candidate: string, wanted: string): LanguageMatch {
  const a = canonicalizeLanguage(candidate);
  const b = canonicalizeLanguage(wanted);
  if (!a || !b) return 'none';
  if (a === b) return 'exact';
  if (primaryLanguage(a) !== primaryLanguage(b)) return 'none';
  const scriptA = scriptSubtag(a);
  const scriptB = scriptSubtag(b);
  if (scriptA && scriptB && scriptA !== scriptB) return 'none';
  return 'primary';
}

export function sameLanguage(a: string, b: string): boolean {
  return a === b ? true : matchLanguage(a, b) !== 'none';
}

/** True when a tag is a plausible language tag (no HTML/whitespace injection). */
export function isPlausibleLanguageTag(tag: string): boolean {
  return /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/u.test(tag.trim());
}
