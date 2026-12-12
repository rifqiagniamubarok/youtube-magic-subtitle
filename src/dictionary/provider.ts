/**
 * Dictionary provider seam. The manual/no-provider mode is always
 * available; the AI adapter is optional and never required for subtitles.
 */
import type { Definition, LookupInput } from '@/src/core/types';
import { AppError } from '@/src/core/errors';

export interface DictionaryProvider {
  readonly kind: 'manual' | 'ai';
  readonly configured: boolean;
  lookup(input: LookupInput, signal: AbortSignal): Promise<Definition>;
}

/** No provider: the user types the meaning themselves. */
export const manualProvider: DictionaryProvider = {
  kind: 'manual',
  configured: false,
  lookup() {
    return Promise.reject(new AppError('NO_PROVIDER', 'No dictionary provider is configured'));
  },
};
