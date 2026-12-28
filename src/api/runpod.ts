import { requestSignal } from "../lib/request-signal";
import { parseJson } from "./json";

export const TERMINAL = new Set([
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "TIMED_OUT",
]);
export interface RunpodJob {
  id: string;
  status: string;
  output?: any;
  error?: unknown;
  delayTime?: number;
  executionTime?: number;
}
/** A local preflight veto before the provider request was started. */
export class SubmissionNotSent extends Error {}
export class RunpodHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

const HTTP_STATUS_MESSAGES: Record<number, string> = {
  401: ": check your API key.",
  403: ": access denied; check your API key and endpoint permissions.",
  404: ": endpoint or job not found; results may have expired.",
  408: ": request timed out; the endpoint may be cold-starting or overloaded.",
  409: ": endpoint conflict; the endpoint may be paused (max_workers=0) or rejecting this request.",
  413: ": request exceeds the 10 MB proxy or RunPod limit; resize or remove reference images.",
  429: ": rate limited; wait and resume polling.",
  502: ": gateway or worker cold-start timeout; wait and retry.",
  503: ": gateway or worker cold-start timeout; wait and retry.",
  504: ": gateway or worker cold-start timeout; wait and retry.",
};

export function parseRetryAfterMs(header: string | null): number | undefined {
  const trimmed = header?.trim();
  if (!trimmed || !/^\d+(?:\.\d+)?$/.test(trimmed)) return undefined;
  const seconds = Number(trimmed);
  if (!Number.isFinite(seconds)) return undefined;
  return Math.min(30_000, Math.max(500, Math.round(seconds * 1000)));
}

export function extractErrorDetail(
  rawText: string,
  contentType: string | null,
  secret?: string,
): string | undefined {
  const scanLimit = Math.max(4096, 512 + (secret?.length ?? 0) * 4);
  const boundedRaw = rawText.length > scanLimit ? rawText.slice(0, scanLimit) : rawText;
  const trimmed = boundedRaw.trim();
  if (!trimmed) return undefined;
  let candidate: string | undefined;
  if (rawText.length <= 4096) {
    try {
      const parsed = JSON.parse(rawText) as Record<string, unknown> | null;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const errorField =
          typeof parsed.error === "string"
            ? parsed.error
            : parsed.error &&
                typeof parsed.error === "object" &&
                typeof (parsed.error as Record<string, unknown>).message === "string"
              ? ((parsed.error as Record<string, unknown>).message as string)
              : undefined;
        const fields = [
          errorField,
          typeof parsed.message === "string" ? parsed.message : undefined,
          typeof parsed.detail === "string" ? parsed.detail : undefined,
        ];
        candidate = fields.find(
          (value): value is string => typeof value === "string" && value.trim().length > 0,
        );
      }
    } catch {
      // Fall through to plain-text extraction.
    }
  }
  if (candidate === undefined) {
    if (
      (contentType && contentType.toLowerCase().includes("text/html")) ||
      /^<(?:!doctype|html|head|body)\b/i.test(trimmed)
    ) {
      return undefined;
    }
    candidate = trimmed;
  }
  if (candidate.length > scanLimit) {
    candidate = candidate.slice(0, scanLimit);
  }
  let sanitized = candidate
    .replace(/\s+/g, " ")
    .trim()
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/Basic\s+[A-Za-z0-9._~+/=-]+/gi, "Basic [redacted]")
    .replace(/\brpa_[A-Za-z0-9_-]+/g, "[redacted]")
    .replace(
      /["']?\b(?:api[_-]?key|token|authorization|secret)\b["']?\s*[:=]\s*(?:"[^"]{8,}"|'[^']{8,}'|[^"',}\s]{8,})/gi,
      "[redacted]",
    );
  if (secret) {
    sanitized = sanitized.split(secret).join("[redacted]");
    const encodedSecret = encodeURIComponent(secret);
    if (encodedSecret !== secret) {
      sanitized = sanitized.split(encodedSecret).join("[redacted]");
    }
  }
  if (!sanitized) return undefined;
  return sanitized.length > 512 ? `${sanitized.slice(0, 511)}…` : sanitized;
}

export function formatHttpError(status: number, detail?: string): string {
  const base = HTTP_STATUS_MESSAGES[status];
  if (status === 401 || status === 403) {
    return `RunPod HTTP ${status}${base}`;
  }
  if (base) {
    return detail ? `RunPod HTTP ${status}${base} ${detail}` : `RunPod HTTP ${status}${base}`;
  }
  return detail ? `RunPod HTTP ${status}: ${detail}` : `RunPod HTTP ${status}.`;
}
export class WorkerError extends Error {
  constructor(
    message: string,
    readonly code?: string,
    readonly retryable?: boolean,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
export class RunpodClient {
  private endpoint: string;
  private key: string;
  private fetcher: typeof fetch;
  constructor(
    endpoint: string,
    key: string,
    fetcher: typeof fetch = globalThis.fetch.bind(globalThis),
    serverEndpoint = "",
  ) {
    if (!/^[A-Za-z0-9_-]+$/.test(endpoint))
      throw new Error("Enter a valid RunPod endpoint ID.");
    if (
      /[\r\n]/.test(key) ||
      (!key.trim() && endpoint !== serverEndpoint)
    )
      throw new Error("Enter your RunPod API key.");
    this.endpoint = endpoint;
    this.key = key.trim();
    this.fetcher = fetcher;
  }
  private async request(
    operation: string,
    body?: string,
    signal?: AbortSignal,
  ): Promise<any> {
    const timeout = requestSignal(signal);
    try {
      const response = await this.fetcher(
        `/api/runpod/${this.endpoint}/${operation}`,
        {
          method: body === undefined ? "GET" : "POST",
          headers: {
            "Content-Type": "application/json",
            ...(this.key ? { "X-RunPod-Api-Key": this.key } : {}),
          },
          ...(body === undefined ? {} : { body }),
          signal: timeout.signal,
          cache: "no-store",
          credentials: "same-origin",
          redirect: "error",
        },
      );
      if (!response.ok) {
        let detail: string | undefined;
        if (response.status !== 401 && response.status !== 403) {
          let rawText = "";
          try {
            rawText = await response.text();
          } catch {
            rawText = "";
          }
          detail = extractErrorDetail(
            rawText,
            response.headers?.get?.("content-type") ?? null,
            this.key,
          );
        }
        const retryAfterMs =
          response.status === 429
            ? parseRetryAfterMs(response.headers?.get?.("retry-after") ?? null)
            : undefined;
        throw new RunpodHttpError(
          response.status,
          formatHttpError(response.status, detail),
          retryAfterMs,
        );
      }
      const bodyText = await response.text();
      try {
        return parseJson(bodyText);
      } catch {
        if (timeout.signal.aborted) throw timeout.signal.reason;
        throw new Error("RunPod returned an invalid JSON response.");
      }
    } finally {
      timeout.dispose();
    }
  }
  async submit(body: string): Promise<RunpodJob> {
    const result = await this.request("run", body);
    if (!result || !/^[A-Za-z0-9_-]+$/.test(result.id || ""))
      throw new Error(
        "RunPod did not return a valid job ID. Submission may have been accepted; do not automatically submit again.",
      );
    return result;
  }
  status(id: string, signal?: AbortSignal): Promise<RunpodJob> {
    return this.request(`status/${this.jobId(id)}`, undefined, signal);
  }
  cancel(id: string): Promise<RunpodJob> {
    return this.request(`cancel/${this.jobId(id)}`, "{}");
  }
  health(): Promise<any> {
    return this.request("health");
  }
  private jobId(id: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Invalid job ID.");
    return id;
  }
}
export function workerOutput(job: RunpodJob): any {
  if (job.error)
    throw new Error(
      typeof job.error === "string" ? job.error : "RunPod job failed.",
    );
  if (job.status !== "COMPLETED")
    throw new Error(`Job ${job.status || "has no status"}.`);
  if (job.output?.error)
    throw new WorkerError(
      String(job.output.error),
      typeof job.output.error_code === "string" ? job.output.error_code : undefined,
      typeof job.output.retryable === "boolean" ? job.output.retryable : undefined,
      job.output.details && typeof job.output.details === "object" ? job.output.details : undefined,
    );
  if (!Array.isArray(job.output?.images) || !job.output.images.length)
    throw new Error("Completed job contains no images.");
  return job.output;
}
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const abort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, ms);
    signal.addEventListener("abort", abort, { once: true });
  });
}
export async function poll(
  client: RunpodClient,
  id: string,
  update: (job: RunpodJob) => void | Promise<void>,
  signal: AbortSignal,
): Promise<RunpodJob> {
  let delay = 1500,
    failures = 0;
  while (!signal.aborted) {
    let job: RunpodJob;
    try {
      job = await client.status(id, signal);
      failures = 0;
    } catch (error) {
      const retryable =
        error instanceof TypeError ||
        (error instanceof DOMException && error.name === "TimeoutError") ||
        (error instanceof RunpodHttpError &&
          (error.status === 408 || error.status === 429 || error.status >= 500));
      if (signal.aborted || !retryable || ++failures > 4) throw error;
      const backoffMs =
        error instanceof RunpodHttpError &&
        error.status === 429 &&
        error.retryAfterMs !== undefined
          ? error.retryAfterMs
          : Math.min(15000, 1500 * 2 ** (failures - 1));
      await wait(backoffMs, signal);
      continue;
    }
    if (
      job.id !== id ||
      ![...TERMINAL, "IN_QUEUE", "IN_PROGRESS"].includes(job.status)
    )
      throw new Error(
        "RunPod returned an invalid job status. Resume the known job to check again.",
      );
    await update(job);
    if (TERMINAL.has(job.status)) return job;
    await wait(delay + Math.random() * 500, signal);
    delay = Math.min(8000, delay * 1.25);
  }
  throw signal.reason;
}
