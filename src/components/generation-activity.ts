import type { SavedJob } from "../api/jobs";
import { TERMINAL } from "../api/runpod";
import { button, node } from "../lib/dom";

export function finishedJob(record: SavedJob): boolean {
  return TERMINAL.has(record.status) || ["WORKER_ERROR", "EXPIRED"].includes(record.status);
}

export function formatTimingMs(ms: unknown): string | undefined {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return undefined;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatJobTimings(record?: Pick<SavedJob, "delayTime" | "executionTime">): string {
  if (!record) return "";
  const parts: string[] = [];
  const queue = formatTimingMs(record.delayTime);
  if (queue !== undefined) parts.push(`Queue ${queue}`);
  const run = formatTimingMs(record.executionTime);
  if (run !== undefined) parts.push(`Run ${run}`);
  return parts.join(" · ");
}

export class GenerationActivity {
  private heading = node("strong");
  private elapsed = node("span", "generation-elapsed");
  private timings = node("span", "generation-timings");
  private message = node("p");
  private stop: HTMLButtonElement;
  private resume: HTMLButtonElement;
  private history: HTMLButtonElement;
  private finish: HTMLButtonElement;
  private pause: HTMLButtonElement;
  private started = 0;
  private submitStarted?: number;
  private timer?: ReturnType<typeof setInterval>;

  constructor(
    private root: HTMLElement,
    private actions: {
      cancel: () => void | Promise<void>;
      resume: () => void | Promise<void>;
      finish: () => void;
      pause: () => void;
      openHistory?: () => void;
    },
  ) {
    const summary = node("div", "generation-summary");
    const spinner = node("span", "generation-spinner");
    spinner.setAttribute("aria-hidden", "true");
    this.heading.id = "generation-state";
    this.heading.setAttribute("role", "status");
    this.elapsed.setAttribute("aria-live", "off");
    this.timings.setAttribute("aria-live", "off");
    this.timings.hidden = true;
    summary.append(spinner, this.heading, this.elapsed, this.timings);
    this.stop = button("Stop generation", actions.cancel, "button generation-stop");
    this.stop.id = "stop-generation";
    this.resume = button("Check server status", actions.resume);
    this.resume.id = "check-generation";
    this.history = button("Open job history", () => actions.openHistory?.(), "text-button");
    this.history.id = "activity-open-history";
    this.history.hidden = true;
    this.finish = button("Finish current request", actions.finish);
    this.finish.id = "series-stop";
    this.pause = button("Pause status checks", actions.pause, "text-button");
    this.pause.id = "pause-job";
    const controls = node("div", "button-row");
    controls.append(this.resume, this.history, this.pause, this.finish, this.stop);
    root.append(summary, controls, this.message);
  }

  update(submitting: boolean, record: SavedJob | undefined, polling: boolean, pending: boolean,
    seriesActive = false, seriesStopping = false) {
    const terminal = record && finishedJob(record);
    const decodePending = !!record?.pendingResults?.length && !record.protocolError;
    const active = seriesActive || submitting || (!!record && !terminal) || pending;
    this.root.hidden = !active && !record;
    this.root.classList.toggle("active", active);
    this.root.dataset.state = submitting ? "SUBMITTING" : record?.status || "UNKNOWN";
    this.stop.hidden = !record || !!terminal || submitting;
    this.stop.disabled = !!record?.cancelRequested && !record.cancelError;
    this.stop.textContent = record?.cancelError ? "Retry cancellation" : record?.cancelRequested ? "Stopping…" :
      seriesActive ? "Cancel current request" : "Stop generation";
    this.finish.hidden = !seriesActive;
    this.finish.disabled = seriesStopping;
    this.resume.hidden = submitting || !record || (!!terminal && !record.storageError && !decodePending) || polling;
    this.resume.textContent = record?.storageError ? "Retry saving result" : decodePending ? 'Retry decoding received images' : "Check server status";
    const needsSaveRetry = !submitting && !!record?.storageError && !polling;
    this.history.hidden = !this.actions.openHistory || !needsSaveRetry;
    this.pause.hidden = submitting || !record || !!terminal || !polling;
    this.pause.disabled = !!record?.cancelRequested;
    if (submitting) {
      this.submitStarted ??= Date.now();
      this.started = this.submitStarted;
    } else {
      this.submitStarted = undefined;
      this.started = record?.created || Date.now();
    }
    const labels: Record<string, string> = {
      IN_QUEUE: "Queued · waiting for a worker",
      IN_PROGRESS: "Generating image on RunPod",
      COMPLETED: "Generation completed",
      CANCELLED: "RunPod confirmed cancellation",
      FAILED: "Generation failed",
      TIMED_OUT: "RunPod reports a timeout",
      WORKER_ERROR: "Worker returned an error",
      EXPIRED: "Job is no longer available on RunPod",
    };
    let heading = record ? labels[record.status] || record.status : "Submission unconfirmed";
    let message = record?.error || (record ? `Job ${record.runpodId}` : "Check RunPod before submitting another request.");
    if (submitting) {
      heading = "Submitting generation…";
      message = "Sending one request. Waiting for its job ID.";
    } else if (seriesActive && !record && !pending) {
      heading = seriesStopping ? "Finishing current request" : "Preparing the next request";
      message = "";
    } else if (terminal && decodePending) {
      heading = 'Received images need decoding';
      message = `Job ${record!.runpodId} · received bytes are kept locally. Retry decoding or download them from the result cards.`;
    } else if (!terminal && record?.cancelRequested) {
      heading = "Stopping · waiting for RunPod confirmation";
      message = record.cancelError
        ? `Cancellation is unconfirmed: ${record.cancelError}. The job may still be running. Retry cancellation or check server status.`
        : "Cancellation requested. Generation stays blocked until a server status check confirms the outcome.";
    } else if (!terminal && record) {
      message = polling
        ? `Job ${record.runpodId} · checking server status. Step progress is unavailable.`
        : `Job ${record.runpodId} · status checks are paused. The remote job may still be running.`;
    } else if (record?.status === "COMPLETED" && record.cancelRequested) {
      message = "The job completed before cancellation took effect. Its result is available.";
    }
    if (record?.storageError && record.storageErrorMessage && !submitting && !decodePending && !record.error) {
      message = `Job ${record.runpodId} · ${record.storageErrorMessage}`;
    }
    this.heading.textContent = heading;
    this.message.textContent = message;
    const timingText = submitting ? "" : formatJobTimings(record);
    this.timings.textContent = timingText;
    this.timings.hidden = !timingText;
    if (this.timer) clearInterval(this.timer);
    const tick = () => { this.elapsed.textContent = `${Math.max(0, Math.floor((Date.now() - this.started) / 1000))}s elapsed`; };
    tick();
    if (active) this.timer = setInterval(tick, 1000);
  }
}
