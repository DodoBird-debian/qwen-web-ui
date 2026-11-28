import type { SavedJob, ResultImage } from "../api/jobs";
import { RunpodHttpError, TERMINAL } from "../api/runpod";
import { nextSeed } from "../api/contract";
import type { GenerationPlan, PlannedRequest } from "./plan";
export type RunState =
  | "ready"
  | "running"
  | "stopping"
  | "stopped"
  | "failed"
  | "submission-uncertain"
  | "completed";
export interface CellResult {
  status:
    | "pending"
    | "running"
    | "completed"
    | "failed"
    | "omitted"
    | "unknown"
    | "unavailable"
    | "cancelled";
  job?: SavedJob;
  result?: ResultImage;
  error?: string;
}
export class SeriesRunner {
  state: RunState = "ready";
  readonly cells = new Map<string, CellResult>();
  readonly jobs: SavedJob[] = [];
  currentJob?: SavedJob;
  error = "";
  started = 0;
  private terminalFailure = false;
  private stopRequested = false;
  private cancelRequested = false;
  private cancelSent = "";
  private currentRequest?: PlannedRequest;
  constructor(
    readonly plan: GenerationPlan,
    private execute: (request: PlannedRequest) => Promise<SavedJob>,
    private changed: () => void,
    private cancelJob?: (job: SavedJob) => Promise<unknown>,
    private beforeRequest?: () => Promise<void>,
  ) {
    for (const c of plan.cells) this.cells.set(c.id, { status: "pending" });
  }
  get active() {
    return this.state === "running" || this.state === "stopping";
  }
  get completed() {
    return [...this.cells.values()].filter((c) => c.status === "completed")
      .length;
  }
  known(job: SavedJob) {
    if (!this.active || !this.currentRequest) return;
    this.currentJob = job;
    const fresh = !this.jobs.some((j) => j.id === job.id);
    if (fresh) this.jobs.push(job);
    for (const c of this.currentRequest.cells)
      this.cells.set(c.id, { ...this.cells.get(c.id)!, job });
    this.changed();
    if (this.cancelRequested && this.cancelSent !== job.id) {
      this.cancelSent = job.id;
      void this.cancelJob?.(job).catch((e) => {
        this.error = `Cancellation failed: ${e.message}. Stop after current remains active.`;
        this.changed();
      });
    }
  }
  /** Reconcile a manually resumed known job; never dispatch remaining requests. */
  reconcile(job: SavedJob) {
    if (
      this.active ||
      ![
        "COMPLETED",
        "FAILED",
        "CANCELLED",
        "TIMED_OUT",
        "WORKER_ERROR", "EXPIRED",
      ].includes(job.status)
    )
      return;
    if (this.terminalFailure) return;
    const matching = this.plan.cells.filter(cell => this.cells.get(cell.id)?.job?.id === job.id);
    if (!matching.length) return;
    const expected = new Set(Array.from({ length: job.input.num_images }, (_, i) => nextSeed(job.input.seed, i)));
    const returned = job.results?.map(image => image.seed) ?? [];
    const invalidSeeds = job.status === "COMPLETED" &&
      (new Set(returned).size !== returned.length || returned.some(seed => !expected.has(seed)));
    for (const cell of matching) {
      const matches = job.results?.filter((r) => r.seed === cell.input.seed) ?? [];
      const result = matches.length === 1 ? matches[0] : undefined;
      this.cells.set(cell.id, {
        status:
          job.status === "COMPLETED" && result
            ? "completed"
            : invalidSeeds ? "failed"
            : job.status === "COMPLETED"
              ? "omitted"
            : job.status === "CANCELLED"
              ? "cancelled"
              : "failed",
        job,
        result,
        error: invalidSeeds ? "RunPod returned duplicate or unexpected seeds." : job.error,
      });
    }
    this.state = invalidSeeds ? "failed" : this.completed === this.plan.cells.length ? "completed" : "stopped";
    this.error = invalidSeeds ? "RunPod returned duplicate or unexpected seeds." : job.error || "";
    this.changed();
  }
  stop() {
    if (!this.active) return;
    this.stopRequested = true;
    this.state = "stopping";
    this.changed();
  }
  cancel() {
    this.stop();
    this.cancelRequested = true;
    if (this.currentJob) this.known(this.currentJob);
  }
  async start(requests = this.plan.requests) {
    if (this.active || (this.state !== "ready" && requests === this.plan.requests))
      throw new Error(
        "This run has already started. Create a new plan to generate again.",
      );
    this.stopRequested = this.cancelRequested = this.terminalFailure = false;
    this.currentJob = this.currentRequest = undefined;
    this.error = this.cancelSent = "";
    this.state = "running";
    if (!this.started) this.started = Date.now();
    this.changed();
    for (const request of requests) {
      if (this.stopRequested) break;
      this.currentRequest = request;
      this.currentJob = undefined;
      const original = request.cells.map(cell => this.cells.get(cell.id)!);
      for (const c of request.cells)
        this.cells.set(c.id, { status: "running" });
      try {
        if (this.beforeRequest) await this.beforeRequest();
      } catch (error) {
        request.cells.forEach((cell, index) => this.cells.set(cell.id, original[index]));
        this.error = error instanceof Error ? error.message : String(error);
        this.stopRequested = true;
      }
      if (this.stopRequested) {
        request.cells.forEach((cell, index) => this.cells.set(cell.id, original[index]));
        break;
      }
      this.changed();
      try {
        const job = await this.execute(request);
        this.known(job);
        if (
          job.status !== "COMPLETED" ||
          !job.results?.length || job.results.length > request.cells.length
        )
          throw new Error(
            job.error ||
              `Job ${job.status}; expected ${request.cells.length} images.`,
          );
        const returned = new Map(job.results!.map((result) => [result.seed, result]));
        const anomalous = returned.size !== job.results!.length || job.results!.some(result =>
          !request.cells.some(cell => cell.input.seed === result.seed));
        const duplicates = new Set(job.results!.filter((result, index, all) =>
          all.findIndex(other => other.seed === result.seed) !== index).map(result => result.seed));
        if (anomalous && !request.cells.some(cell => returned.has(cell.input.seed) && !duplicates.has(cell.input.seed)))
          throw new Error(`Worker returned unexpected seeds; expected ${request.cells.map(cell => cell.input.seed).join(", ")}.`);
        request.cells.forEach((cell) => {
          const result = duplicates.has(cell.input.seed) ? undefined : returned.get(cell.input.seed);
          this.cells.set(cell.id, { status: result ? "completed" : "omitted", job, result,
            error: result ? undefined : "Image unavailable in the received result. This image was not retried." });
        });
        if (anomalous || request.cells.some(cell => this.cells.get(cell.id)?.status !== "completed")) {
          this.stopRequested = true;
          this.terminalFailure = anomalous;
          this.error = (anomalous ? `Worker returned duplicate or unexpected seeds; expected ${request.cells.map(cell => cell.input.seed).join(", ")}.` : job.warning || `Returned ${job.results!.length} of ${request.cells.length} images.`) + " Remaining requests were not submitted.";
        }
        if (job.storageError) {
          this.stopRequested = true;
          this.error = "The result could not be saved in browser storage. Download it or retry saving before continuing.";
        }
      } catch (e) {
        this.error = e instanceof Error ? e.message : String(e);
        const known = this.currentJob as SavedJob | undefined;
        const cancelled = this.cancelRequested && known?.status === "CANCELLED";
        const rejected = e instanceof RunpodHttpError && e.status >= 400 && e.status < 500 &&
          ![408, 429].includes(e.status);
        const stillRunning = known && !TERMINAL.has(known.status) && !["WORKER_ERROR", "EXPIRED"].includes(known.status);
        this.state = cancelled ? "stopped" : known || rejected ? "failed" : "submission-uncertain";
        if (cancelled)
          this.error = "RunPod confirmed cancellation. Remaining requests were not submitted.";
        this.terminalFailure =
          !!known && !known.decodeFailures &&
          [
            "COMPLETED",
            "WORKER_ERROR",
            "FAILED",
            "CANCELLED",
            "TIMED_OUT",
          ].includes(known.status);
        if (!known && !rejected)
          this.error +=
            " Submission may have reached RunPod. Check the endpoint before starting another run.";
        for (const c of request.cells) {
          const previous = this.cells.get(c.id)!;
          if (previous.status !== "completed")
            this.cells.set(c.id, {
              ...previous,
              result: known?.results?.find((r) => r.seed === c.input.seed),
              status: stillRunning ? "running" : known
                ? known.status === "CANCELLED"
                  ? "cancelled"
                  : "failed"
                : rejected ? "failed" : "unknown",
              error: this.error,
            });
        }
        this.changed();
        return;
      }
      this.changed();
    }
    this.state = this.terminalFailure ? "failed" :
      this.completed === this.plan.cells.length ? "completed" : "stopped";
    this.currentJob = this.currentRequest = undefined;
    this.changed();
  }
}
