import { inspectImage } from "../references/images";
import { RunpodHttpError } from "./runpod";
import { SubmissionGuard } from "../generation/submission-guard";
import type { Input } from "./contract";
import { RunpodClient, poll, workerOutput } from "./runpod";
import { exactInteger } from "./json";
import { type InpaintSnapshot } from "../editor/inpaint";
import type { ModelVariant } from "./endpoints";

export interface ResultImage {
  id?: string;
  blob: Blob;
  composite?: Blob;
  seed: string;
  width: number;
  height: number;
  mime: string;
  recoveryHash?: string;
}
export interface SavedJob {
  id: string;
  runpodId: string;
  endpoint: string;
  model?: ModelVariant;
  created: number;
  status: string;
  input: Input;
  results?: ResultImage[];
  outputMeta?: any;
  error?: string;
  warning?: string;
  inpaint?: InpaintSnapshot;
  delayTime?: number;
  executionTime?: number;
  cancelRequested?: boolean;
  cancelError?: string;
  storageError?: boolean;
  decodeFailures?: boolean;
  pendingResults?: ResultImage[];
}
interface WorkerImage {
  width: number;
  height: number;
  image_base64: string;
  mime_type: string;
  seed: unknown;
}

async function readResultImage(image: WorkerImage | null, id: string): Promise<ResultImage> {
  if (!image || !Number.isInteger(image.width) || !Number.isInteger(image.height) ||
      image.width < 1 || image.height < 1 || image.width > 4096 || image.height > 4096 ||
      image.width * image.height > 4_500_000 ||
      typeof image.image_base64 !== "string" || image.image_base64.length > 10_000_000)
    throw new Error("Result image exceeds the worker limits.");
  if (!["image/png", "image/jpeg", "image/webp"].includes(image.mime_type))
    throw new Error("Unexpected worker image data.");
  const seed = exactInteger(image.seed, "returned seed");
  const binary = atob(image.image_base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const header = inspectImage(bytes.buffer);
  if (header.width !== image.width || header.height !== image.height || header.mime !== image.mime_type)
    throw new Error("Result image header does not match its metadata.");
  const blob = new Blob([bytes], { type: image.mime_type });
  const entry: ResultImage = { id, blob, seed, width: image.width, height: image.height, mime: image.mime_type };
  try {
    await validateResultImage(entry);
  } catch (error) {
    if (globalThis.crypto?.subtle) {
      const hash = await crypto.subtle.digest("SHA-256", bytes).catch(() => undefined);
      if (hash) entry.recoveryHash = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
    }
    throw new ResultDecodeError(entry, error);
  }
  return entry;
}

class ResultDecodeError extends Error {
  constructor(readonly image: ResultImage, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

async function validateResultImage(entry: ResultImage) {
  const decoded = await createImageBitmap(entry.blob);
  try {
    if (decoded.width !== entry.width || decoded.height !== entry.height)
      throw new Error("Result image dimensions do not match its metadata.");
  } finally {
    decoded.close();
  }
}

export interface JobHooks {
  update: (job: SavedJob) => void;
  storageError: (message: string) => void;
}
export class JobManager {
  private abort?: AbortController;
  private cancelling = new Set<string>();
  private hooks: JobHooks;
  private limit: number;
  current?: SavedJob;
  polling = false;
  constructor(
    hooks: JobHooks,
    limit = 12,
    private repository?: {
      save: (record: SavedJob, limit: number) => Promise<void>;
    },
    private process?: (snapshot: InpaintSnapshot, blob: Blob) => Promise<Blob>,
    readonly guard = new SubmissionGuard(),
  ) {
    this.hooks = hooks;
    this.limit = limit;
  }
  setHistoryLimit(limit: number) {
    this.limit = limit;
  }
  private async persist(record: SavedJob) {
    try {
      record.storageError = false;
      await this.repository?.save(record, this.limit);
      return true;
    } catch {
      record.storageError = true;
      this.hooks.storageError(
        "Browser history could not be saved (storage full or unavailable). Download your result.",
      );
      return false;
    }
  }
  async submit(
    client: RunpodClient,
    endpoint: string,
    prepared: { body: string; input: Input },
    inpaint?: InpaintSnapshot,
    model?: ModelVariant,
    seriesId?: string,
  ): Promise<SavedJob> {
    await this.guard.beginSubmission(endpoint, seriesId);
    this.current = undefined;
    let response;
    try {
      response = await client.submit(prepared.body);
    } catch (error) {
      await this.guard.rejectSubmission(error);
      throw error;
    }
    try { await this.guard.acceptSubmission(endpoint, response.id); }
    catch { this.hooks.storageError("Could not save the accepted job ID. Keep this tab open and collect the result."); }
    const record: SavedJob = {
      id: `${endpoint}:${response.id}`,
      runpodId: response.id,
      endpoint,
      model,
      status: response.status || "IN_QUEUE",
      created: Date.now(),
      input: prepared.input,
      inpaint,
    };
    this.current = record;
    // Publish the accepted ID before any slow or failing persistence work.
    this.hooks.update(record);
    await this.persist(record);
    await this.follow(client, record);
    return record;
  }
  async follow(client: RunpodClient, record: SavedJob): Promise<void> {
    if (this.polling) throw new Error("A job is already being followed.");
    const pending = this.guard.pending;
    if (pending && (pending.endpoint !== record.endpoint || (pending.id && pending.id !== record.runpodId)))
      throw new Error("Resume the unresolved RunPod job first.");
    if (record.status === "COMPLETED" && !record.decodeFailures && record.results?.length && record.results.length >= record.input.num_images) {
      this.current = record;
      this.hooks.update(record);
      return;
    }
    try { await this.guard.acceptSubmission(record.endpoint, record.runpodId); }
    catch { this.hooks.storageError("Could not save the accepted job ID. Keep this tab open and collect the result."); }
    const abort = new AbortController();
    this.abort = abort;
    this.current = record;
    this.polling = true;
    this.hooks.update(record);
    try {
      if (record.pendingResults?.length) {
        const remaining: ResultImage[] = [];
        const results = record.results ?? [];
        for (const image of record.pendingResults) {
          try {
            await validateResultImage(image);
            if (record.inpaint && this.process) {
              try { image.composite = await this.process(record.inpaint, image.blob); }
              catch { record.error = "Local composite failed. Raw output is available."; }
            }
            if (!results.some(result => result.seed === image.seed)) results.push(image);
          } catch {
            remaining.push(image);
          }
        }
        record.results = results;
        record.pendingResults = remaining;
        record.decodeFailures = remaining.length > 0;
        if (!remaining.length && results.length >= record.input.num_images) {
          record.status = "COMPLETED";
          record.error = undefined;
          record.warning = undefined;
          if (await this.persist(record)) await this.guard.finishSubmission(record.endpoint, record.runpodId);
          this.hooks.update(record);
          return;
        }
        await this.persist(record);
      }
      const result = await poll(
        client,
        record.runpodId,
        async (response) => {
          record.status = response.status;
          record.delayTime = response.delayTime;
          record.executionTime = response.executionTime;
          this.hooks.update(record);
        },
        abort.signal,
      );
      if (result.status === "COMPLETED") {
        try {
          const output = workerOutput(result);
          const previousResults = record.results || [];
          record.results = [...previousResults];
          if (
            output.images.length > record.input.num_images &&
            record.input.prompt
          )
            throw new Error("Worker returned an unexpected image count.");
          if (output.images.length > 4)
            throw new Error("Worker returned too many images.");
          const warnings: string[] = [];
          const invalid: string[] = [];
          const pendingResults = new Map((record.pendingResults || []).map(image => [image.seed, image]));
          if (Array.isArray(output.delivery?.warnings))
            warnings.push(...output.delivery.warnings.filter((text: unknown) => typeof text === "string").slice(0, 8));
          for (const [index, image] of output.images.entries()) {
            let entry: ResultImage;
            try {
              entry = await readResultImage(image, `${record.id}:${index}`);
            } catch (error) {
              if (error instanceof ResultDecodeError) pendingResults.set(error.image.seed, error.image);
              invalid.push(`Image ${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
              continue;
            }
            pendingResults.delete(entry.seed);
            // Preserve raw results even if local compositing fails.
            const prior = previousResults.findIndex(result => result.seed === entry.seed);
            if (prior >= 0) record.results[prior] = entry;
            else record.results.push(entry);
            if (record.inpaint && this.process) {
              try {
                entry.composite = await this.process(record.inpaint, entry.blob);
              } catch (error) {
                record.error = `Local composite failed: ${error instanceof Error ? error.message : String(error)}. Raw output is available.`;
              }
            }
          }
          record.pendingResults = [...pendingResults.values()];
          record.decodeFailures = invalid.length > 0 || record.pendingResults.length > 0;
          if (!record.results.length) throw new Error(invalid.join(" "));
          if (invalid.length) warnings.unshift(...invalid);
          const count = `Returned ${record.results.length} of ${record.input.num_images}`;
          if (record.input.prompt && record.results.length < record.input.num_images &&
              !warnings.some((warning) => warning.startsWith(count + " ")))
            warnings.unshift(`${count} requested images. Missing images were not automatically retried.`);
          record.warning = warnings.map((text) => text.slice(0, 1000)).join(" ") || undefined;
          record.outputMeta = Object.fromEntries(
            Object.entries(output).filter(([name]) => name !== "images"),
          );
        } catch (error) {
          record.status = "WORKER_ERROR";
          record.error = error instanceof Error ? error.message : String(error);
        }
      } else
        record.error =
          typeof result.error === "string"
            ? result.error
            : `Job ${result.status.toLowerCase()}.`;
      if (await this.persist(record)) await this.guard.finishSubmission(record.endpoint, record.runpodId);
      this.hooks.update(record);
    } catch (error) {
      if (error instanceof RunpodHttpError && error.status === 404) {
        record.status = "EXPIRED";
        record.error =
          "RunPod no longer has this job. Its results may have expired.";
        if (await this.persist(record)) await this.guard.finishSubmission(record.endpoint, record.runpodId);
      }
      throw error;
    } finally {
      if (this.abort === abort) {
        this.polling = false;
        this.hooks.update(record);
      }
    }
  }
  pause() {
    this.abort?.abort(new DOMException("Polling paused", "AbortError"));
  }
  async cancel(client: RunpodClient, record: SavedJob): Promise<void> {
    if (
      ["COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT", "WORKER_ERROR", "EXPIRED"].includes(record.status) ||
      this.cancelling.has(record.id) ||
      (record.cancelRequested && !record.cancelError)
    ) return;
    this.cancelling.add(record.id);
    record.cancelRequested = true;
    record.cancelError = undefined;
    this.hooks.update(record);
    try {
      const response = await client.cancel(record.runpodId);
      if (response?.id !== record.runpodId)
        throw new Error("RunPod did not acknowledge cancellation for this job.");
      // A POST acknowledgement is not a terminal status check. Keep the guard
      // and the current status until follow() observes the server's outcome.
    } catch (error) {
      record.cancelError = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      this.cancelling.delete(record.id);
      await this.persist(record);
      this.hooks.update(record);
    }
  }
}
