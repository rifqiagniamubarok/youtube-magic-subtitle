/** Typed error codes and Result helpers. */

export const ERROR_CODES = [
  'NO_CAPTIONS',
  'NO_TRANSLATION',
  'NOT_READY',
  'UNSUPPORTED',
  'NETWORK',
  'EMPTY_RESPONSE',
  'PARSE_ERROR',
  'ACCESS_DENIED',
  'ABORTED',
  'STALE_SESSION',
  'QUOTA',
  'PERMISSION_DENIED',
  'NO_PROVIDER',
  'RATE_LIMIT',
  'INVALID_RESPONSE',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface SerializedError {
  code: ErrorCode;
  message: string;
}

export type Result<T> = { ok: true; data: T } | { ok: false; error: SerializedError };

export class AppError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'AppError';
    this.code = code;
  }
}

/** Quiet codes are never surfaced to the user as toasts. */
const QUIET: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['ABORTED', 'STALE_SESSION']);

export function isQuietCode(code: ErrorCode): boolean {
  return QUIET.has(code);
}

export function ok<T>(data: T): Result<T> {
  return { ok: true, data };
}

export function fail<T = never>(code: ErrorCode, message: string): Result<T> {
  return { ok: false, error: { code, message } };
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (ERROR_CODES as readonly string[]).includes(value);
}

/** Normalizes unknown thrown values into a SerializedError with a known code. */
export function serializeError(error: unknown, fallback: ErrorCode = 'INVALID_RESPONSE'): SerializedError {
  if (error instanceof AppError) return { code: error.code, message: error.message };
  if (error instanceof DOMException && error.name === 'AbortError') {
    return { code: 'ABORTED', message: 'Request aborted' };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { code: fallback, message };
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : error instanceof AppError
      ? error.code === 'ABORTED'
      : error instanceof Error && error.name === 'AbortError';
}
