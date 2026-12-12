/**
 * Background message router: validation → sender policy → handler.
 * No privileged operation is reachable from page content.
 */
import { fail, ok, type Result } from '@/src/core/errors';
import type { PublicSettings } from '@/src/core/types';
import {
  isOperationAllowed,
  parseRuntimeRequest,
  type RuntimeRequest,
  type RuntimeRequestType,
  type SenderLike,
  type SettingsChangedNotification,
} from '@/src/core/messages';
import type { SettingsStore } from '@/src/storage/settings-store';

export type OperationHandler = (payload: unknown, sender: SenderLike) => Promise<Result<unknown>>;

export interface RouterDeps {
  settings: SettingsStore;
  extensionId: string;
  extensionOrigin: string;
  handlers?: Partial<Record<RuntimeRequestType, OperationHandler>>;
  notifySettingsChanged?: (notification: SettingsChangedNotification) => void;
}

export interface RouterResponse {
  requestId: string;
  ok: boolean;
  data?: unknown;
  error?: { code: string; message: string };
}

function reply(error: { code: string; message: string } | null, requestId: string, data?: unknown): RouterResponse {
  if (error) return { requestId, ok: false, error };
  return { requestId, ok: true, data: data ?? null };
}

export function createRouter(deps: RouterDeps) {
  async function settingsGet(): Promise<Result<PublicSettings>> {
    try {
      return ok(await deps.settings.getSettings());
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to read settings';
      return fail('QUOTA', message);
    }
  }

  return async function route(message: unknown, sender: SenderLike): Promise<RouterResponse | undefined> {
    if (typeof message !== 'object' || message === null) return undefined;
    const asRecord = message as Record<string, unknown>;
    if (asRecord.type === 'settings.changed') return undefined;
    if (typeof asRecord.type !== 'string') return undefined;

    const parsed = parseRuntimeRequest(message);
    if ('error' in parsed) {
      return reply(parsed.error, parsed.requestId);
    }
    const request: RuntimeRequest = parsed.request;
    const { requestId, type } = request;

    if (!isOperationAllowed(type, sender, deps.extensionId, deps.extensionOrigin)) {
      return reply({ code: 'PERMISSION_DENIED', message: 'Operation not allowed for this sender' }, requestId);
    }

    try {
      if (type === 'settings.get') {
        const result = await settingsGet();
        return result.ok ? reply(null, requestId, result.data) : reply(result.error, requestId);
      }

      if (type === 'settings.setPosition') {
        const next = await deps.settings.patch({ position: request.payload });
        deps.notifySettingsChanged?.({ type: 'settings.changed', payload: next });
        return reply(null, requestId, next);
      }

      if (type === 'settings.patch') {
        const next = await deps.settings.patch(request.payload);
        deps.notifySettingsChanged?.({ type: 'settings.changed', payload: next });
        return reply(null, requestId, next);
      }

      const handler = deps.handlers?.[type];
      if (!handler) {
        return reply({ code: 'NOT_READY', message: 'Operation not implemented yet' }, requestId);
      }
      const result = await handler(request.payload, sender);
      return result.ok ? reply(null, requestId, result.data) : reply(result.error, requestId);
    } catch (error) {
      const code = (error as { code?: string }).code ?? 'INVALID_RESPONSE';
      const message = error instanceof Error ? error.message : 'Request failed';
      return reply({ code, message }, requestId);
    }
  };
}
