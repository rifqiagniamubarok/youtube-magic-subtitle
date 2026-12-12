/**
 * Language options for the searchable selects.
 * Tags are ISO 639-1 plus the regional/script variants YouTube actually ships
 * (pt-BR, zh-Hans, ...). Names come from Intl.DisplayNames, so no hand-written
 * translation table and no extra dependency.
 */

const ISO_639_1 = `
af am ar as az be bg bn bo bs ca cs cy da de el en eo es et eu fa fi fo fr fy ga gd gl gu ha he hi hr hu hy id is it ja ka kk km kn ko ku ky la lb lo lt lv mg mi mk ml mn mr ms mt my nb ne nl nn no oc or pa pl ps pt ro ru rw sd se si sk sl sn so sq sr sv sw ta te tg th tk tl tr tt ug uk ur uz vi xh yi yo zh
`.trim().split(/\s+/u);

const VARIANTS = [
  'pt-BR',
  'pt-PT',
  'es-419',
  'es-ES',
  'zh-Hans',
  'zh-Hant',
  'en-US',
  'en-GB',
  'fr-CA',
  'de-AT',
  'de-CH',
  'ar-EG',
  'ar-SA',
  'sr-Latn',
];

export interface LanguageOption {
  value: string;
  label: string;
}

function displayName(tag: string): string {
  try {
    const names = new Intl.DisplayNames(['en'], { type: 'language' });
    const name = names.of(tag);
    if (name && name !== tag) return name;
  } catch {
    // Older engines without Intl.DisplayNames fall through to the raw tag.
  }
  return tag;
}

let cached: LanguageOption[] | null = null;

/** Alphabetical language options, names in English, tags as values. */
export function languageOptions(): LanguageOption[] {
  if (cached) return cached;
  const seen = new Set<string>();
  const options: LanguageOption[] = [];
  for (const tag of [...ISO_639_1, ...VARIANTS]) {
    if (seen.has(tag)) continue;
    seen.add(tag);
    options.push({ value: tag, label: `${displayName(tag)} (${tag})` });
  }
  options.sort((a, b) => a.label.localeCompare(b.label, 'en'));
  cached = options;
  return options;
}

/** Source language options: "Auto" pinned at the top, then the language list. */
export function sourceLanguageOptions(): LanguageOption[] {
  return [{ value: 'auto', label: 'Auto (from the video)' }, ...languageOptions()];
}

export function targetLanguageOptions(): LanguageOption[] {
  return languageOptions();
}

export function languageLabel(tag: string): string {
  const found = [...languageOptions(), ...sourceLanguageOptions()].find((option) => option.value === tag);
  return found?.label ?? tag;
}
