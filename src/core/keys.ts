/** Pure key derivation shared by storage, content and background. */
import type { SelectionKind } from '@/src/core/types';

/** Dedupe key: language pair + kind + NFC-normalized text (case preserved). */
export function vocabularyKey(input: {
  sourceLanguage: string;
  targetLanguage: string;
  kind: SelectionKind;
  text: string;
}): string {
  const normalized = input.text.normalize('NFC').replace(/\s+/gu, ' ').trim();
  return JSON.stringify([input.sourceLanguage, input.targetLanguage, input.kind, normalized]);
}
