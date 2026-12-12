/**
 * Provider key masking (settings UI contract).
 * A stored key is shown as this literal mask so the field never looks empty and
 * never contains the secret. Sending the mask back means "keep the stored key",
 * never "store the mask".
 */
export const MASKED_KEY = '********';

/** What `provider.configure` should send for the key field. */
export function apiKeyForSave(inputValue: string): string {
  const trimmed = inputValue.trim();
  return trimmed === MASKED_KEY ? '' : trimmed;
}

/** Value shown in the key field for the current configuration state. */
export function apiKeyFieldValue(configured: boolean): string {
  return configured ? MASKED_KEY : '';
}
