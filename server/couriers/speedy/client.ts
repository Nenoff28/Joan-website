import type { IntegrationMode } from "../mode";

export type OperationLogEntry = {
  provider: "speedy";
  operation: string;
  isTest: boolean;
  ok: boolean;
  durationMs: number;
  httpStatus?: number;
  errorCode?: string;
  errorMessage?: string;
  orderRequestId?: number;
  actorId?: number;
};
export type OperationLogger = (entry: OperationLogEntry) => Promise<void>;
export type SpeedyClientConfig = { baseUrl: string; username: string; password: string; mode: IntegrationMode };
export type CallOptions = { operation: string; retries?: number; orderRequestId?: number; actorId?: number };

export class SpeedyApiError extends Error {
  constructor(message: string, readonly code: string | null, readonly httpStatus: number | null, readonly retryable: boolean) {
    super(message);
    this.name = "SpeedyApiError";
  }
}

const DEFAULT_TIMEOUT_MS = 15_000;

/** The only place that talks to Speedy. Credentials and request bodies never reach the journal. */
export function createSpeedyClient(cfg: SpeedyClientConfig, deps: { fetch?: typeof fetch; log?: OperationLogger; timeoutMs?: number } = {}) {
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function send(path: string, body: Record<string, unknown>) {
    try {
      return await doFetch(`${cfg.baseUrl}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ userName: cfg.username, password: cfg.password, language: "BG", ...body }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new SpeedyApiError(timedOut ? "Speedy не отговори навреме." : "Няма връзка със Speedy.", timedOut ? "timeout" : "network", null, true);
    }
  }

  function errorFromBody(body: any, httpStatus: number) {
    const e = body?.error;
    return new SpeedyApiError(String(e?.message ?? "Speedy върна грешка.").slice(0, 500), e?.code === undefined || e?.code === null ? null : String(e.code), httpStatus, false);
  }

  async function run<T>(opts: CallOptions, attempt: () => Promise<{ value: T; httpStatus: number }>): Promise<T> {
    const started = Date.now();
    const base = { provider: "speedy" as const, operation: opts.operation, isTest: cfg.mode === "test", orderRequestId: opts.orderRequestId, actorId: opts.actorId };
    const maxAttempts = 1 + Math.max(0, opts.retries ?? 0);
    for (let n = 1; ; n++) {
      try {
        const { value, httpStatus } = await attempt();
        await deps.log?.({ ...base, ok: true, durationMs: Date.now() - started, httpStatus });
        return value;
      } catch (raw) {
        const error = raw instanceof SpeedyApiError ? raw : new SpeedyApiError("Неочаквана грешка при връзка със Speedy.", "unexpected", null, false);
        if (error.retryable && n < maxAttempts) continue;
        await deps.log?.({ ...base, ok: false, durationMs: Date.now() - started, httpStatus: error.httpStatus ?? undefined, errorCode: error.code ?? undefined, errorMessage: error.message });
        throw error;
      }
    }
  }

  return {
    call<T = any>(path: string, body: Record<string, unknown>, opts: CallOptions): Promise<T> {
      return run<T>(opts, async () => {
        const response = await send(path, body);
        if (response.status >= 500) throw new SpeedyApiError(`Speedy е временно недостъпен (${response.status}).`, String(response.status), response.status, true);
        let parsed: any;
        try { parsed = await response.json(); } catch { throw new SpeedyApiError("Невалиден отговор от Speedy.", "invalid_response", response.status, false); }
        if (parsed?.error) throw errorFromBody(parsed, response.status);
        if (!response.ok) throw new SpeedyApiError(`Speedy отговори със статус ${response.status}.`, String(response.status), response.status, false);
        return { value: parsed as T, httpStatus: response.status };
      });
    },
    /** For `print`: PDF bytes on success, a JSON error structure otherwise. Never retried. */
    callBinary(path: string, body: Record<string, unknown>, opts: CallOptions = { operation: "print" }): Promise<Buffer> {
      return run<Buffer>({ ...opts, retries: 0 }, async () => {
        const response = await send(path, body);
        if ((response.headers.get("content-type") ?? "").includes("json")) {
          const parsed = await response.json().catch(() => null);
          throw errorFromBody(parsed, response.status);
        }
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!response.ok || bytes.length === 0) throw new SpeedyApiError("Speedy не върна документ.", String(response.status), response.status, false);
        return { value: bytes, httpStatus: response.status };
      });
    },
  };
}

export type SpeedyClient = ReturnType<typeof createSpeedyClient>;
