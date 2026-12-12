/**
 * Content-script side of the page bridge: correlation ids, timeouts, aborts.
 * Responses from other requests ids or from a different window are ignored.
 */
import type { BridgeOp, BridgeRequestMap, BridgeResultMap } from '@/src/youtube/bridge';
import { BRIDGE_SOURCE, parseBridgeResponse } from '@/src/youtube/bridge';
import { AppError } from '@/src/core/errors';
import { LIMITS } from '@/src/utils/limits';

export interface BridgeTransport {
  post(message: unknown): void;
  subscribe(listener: (data: unknown) => void): () => void;
}

export function createWindowTransport(win: Window = window): BridgeTransport {
  return {
    post(message) {
      win.postMessage(message, win.location.origin);
    },
    subscribe(listener) {
      const handler = (event: MessageEvent) => {
        if (event.source !== win) return;
        if (event.origin !== win.location.origin) return;
        listener(event.data);
      };
      win.addEventListener('message', handler);
      return () => win.removeEventListener('message', handler);
    },
  };
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup: () => void;
}

let counter = 0;

function nextRequestId(): string {
  counter = (counter + 1) % Number.MAX_SAFE_INTEGER;
  return `lc${Date.now().toString(36)}${counter.toString(36)}`;
}

export class PageBridgeClient {
  private pending = new Map<string, Pending>();
  private unsubscribe: (() => void) | null = null;
  private disposed = false;

  constructor(
    private readonly transport: BridgeTransport,
    private readonly timeoutMs: number = LIMITS.requestTimeoutMs,
  ) {}

  private ensureSubscribed(): void {
    if (this.unsubscribe || this.disposed) return;
    this.unsubscribe = this.transport.subscribe((data) => {
      const asRecord = data as { requestId?: unknown } | null;
      const requestId = asRecord && typeof asRecord.requestId === 'string' ? asRecord.requestId : undefined;
      if (!requestId) return;
      const pending = this.pending.get(requestId);
      if (!pending) return;
      const response = parseBridgeResponse(data, requestId);
      if (!response) return;
      pending.cleanup();
      this.pending.delete(requestId);
      if (response.ok) pending.resolve(response.data);
      else pending.reject(new AppError('NETWORK', response.error.message));
    });
  }

  request<K extends BridgeOp>(
    op: K,
    payload: BridgeRequestMap[K],
    signal?: AbortSignal,
  ): Promise<BridgeResultMap[K]> {
    if (this.disposed) return Promise.reject(new AppError('ABORTED', 'Bridge disposed'));
    if (signal?.aborted) return Promise.reject(new AppError('ABORTED', 'Request aborted'));
    this.ensureSubscribed();

    const requestId = nextRequestId();
    return new Promise<BridgeResultMap[K]>((resolve, reject) => {
      const onAbort = () => {
        const pending = this.pending.get(requestId);
        if (!pending) return;
        pending.cleanup();
        this.pending.delete(requestId);
        reject(new AppError('ABORTED', 'Request aborted'));
      };

      const timer = setTimeout(() => {
        const pending = this.pending.get(requestId);
        if (!pending) return;
        pending.cleanup();
        this.pending.delete(requestId);
        reject(new AppError('NETWORK', 'Caption request timed out'));
      }, this.timeoutMs);

      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };

      this.pending.set(requestId, { resolve: resolve as (value: unknown) => void, reject, timer, cleanup });
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        this.transport.post({ source: BRIDGE_SOURCE, kind: 'request', requestId, op, payload });
      } catch (error) {
        cleanup();
        this.pending.delete(requestId);
        reject(new AppError('NETWORK', `Bridge post failed: ${String(error)}`));
      }
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const [requestId, pending] of this.pending) {
      pending.cleanup();
      this.pending.delete(requestId);
      pending.reject(new AppError('ABORTED', 'Bridge disposed'));
    }
    this.unsubscribe?.();
    this.unsubscribe = null;
  }
}
