import { RunpodHttpError } from "../api/runpod";
import { persistenceEnabled } from "../storage/db";
import { readCheckpoint, replaceCheckpoint } from "../storage/indexeddb";
import { uid } from "../lib/dom";
export interface PendingSubmission {
  endpoint: string;
  id?: string;
  created: number;
  seriesId?: string;
  receipt?: string;
}
const KEY = "qwen-pending-submission";
const CHECKPOINT = "single-submission";
export const SUBMISSION_CHANNEL = "qwen-submission-receipts";

function notifyTabs() {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(SUBMISSION_CHANNEL);
  channel.postMessage(null);
  channel.close();
}
/** One unresolved remote submission per tab. Contains no prompt, pixels or credentials. */
export class SubmissionGuard {
  pending?: PendingSubmission;
  constructor(
    private storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">,
    private durable = false,
  ) {
    try {
      const saved = JSON.parse(storage?.getItem(KEY) || "null");
      if (
        saved &&
        /^[A-Za-z0-9_-]+$/.test(saved.endpoint) &&
        (saved.id === undefined || /^[A-Za-z0-9_-]+$/.test(saved.id)) &&
        (saved.seriesId === undefined || /^[A-Za-z0-9_-]+$/.test(saved.seriesId)) &&
        (saved.receipt === undefined || /^[A-Za-z0-9_-]+$/.test(saved.receipt)) &&
        Number.isFinite(saved.created)
      )
        this.pending = saved;
    } catch {
      /* Storage may be unavailable; keep the in-memory guard. */
    }
  }
  private save() {
    try {
      if (this.pending)
        this.storage?.setItem(KEY, JSON.stringify(this.pending));
      else this.storage?.removeItem(KEY);
    } catch {
      /* The guard still protects this page. */
    }
  }
  begin(endpoint: string, seriesId?: string) {
    if (this.pending)
      throw new Error(
        "Resolve the previous RunPod submission before generating again.",
      );
    this.pending = { endpoint, created: Date.now(), seriesId };
    this.save();
  }
  accepted(endpoint: string, id: string) {
    if (
      this.pending &&
      (this.pending.endpoint !== endpoint ||
        (this.pending.id && this.pending.id !== id))
    )
      throw new Error("Resume the unresolved RunPod job first.");
    this.pending = {
      endpoint,
      id,
      created: this.pending?.created || Date.now(),
      seriesId: this.pending?.seriesId,
      receipt: this.pending?.receipt,
    };
    this.save();
  }
  rejected(error: unknown) {
    // Gateway timeouts, 5xx and broken connections may have accepted the POST.
    if (
      error instanceof RunpodHttpError &&
      error.status >= 400 &&
      error.status < 500 &&
      ![408, 429].includes(error.status)
    )
      this.clear();
  }
  completed(endpoint: string, id: string) {
    if (this.pending?.endpoint === endpoint && this.pending.id === id)
      this.clear();
  }
  acknowledgeUnknown() {
    if (this.pending?.id)
      throw new Error("Resume or cancel the known job first.");
    this.clear();
  }
  async restoreDurable() {
    if (!this.durable || (!persistenceEnabled() && !this.pending?.receipt) || this.pending?.seriesId) return;
    const saved = await readCheckpoint<PendingSubmission>(CHECKPOINT);
    if (saved) {
      // Keep an ID learned in this tab if updating the checkpoint failed.
      const id = saved.value.id || (this.pending?.receipt === saved.revision ? this.pending.id : undefined);
      this.pending = { ...saved.value, id, receipt: saved.revision };
      this.save();
    } else if (this.pending?.receipt) this.clear();
  }
  async beginSubmission(endpoint: string, seriesId?: string) {
    await this.restoreDurable();
    if (this.pending || !this.durable || !persistenceEnabled() || seriesId) {
      this.begin(endpoint, seriesId);
      return;
    }
    const value = { endpoint, created: Date.now() };
    const revision = uid();
    if (!await replaceCheckpoint(CHECKPOINT, undefined, { revision, value })) {
      await this.restoreDurable();
      throw new Error("Another tab has an unresolved RunPod submission.");
    }
    this.pending = { ...value, receipt: revision };
    this.save();
    notifyTabs();
  }
  async acceptSubmission(endpoint: string, id: string) {
    this.accepted(endpoint, id);
    const pending = this.pending!;
    if (!pending.receipt) return;
    const { receipt, ...value } = pending;
    const saved = await readCheckpoint<PendingSubmission>(CHECKPOINT);
    if (saved?.revision !== receipt)
      throw new Error("Another tab updated this RunPod submission.");
    if (saved.value.id === id) return;
    const revision = uid();
    if (!await replaceCheckpoint(CHECKPOINT, receipt, { revision, value }))
      throw new Error("Another tab updated this RunPod submission.");
    pending.receipt = revision;
    this.save();
    notifyTabs();
  }
  async rejectSubmission(error: unknown) {
    if (error instanceof RunpodHttpError && error.status >= 400 && error.status < 500 &&
        ![408, 429].includes(error.status)) await this.acknowledgeSubmission();
  }
  async finishSubmission(endpoint: string, id: string) {
    if (this.pending?.endpoint === endpoint && this.pending.id === id) await this.clearSubmission();
  }
  async acknowledgeSubmission() {
    if (this.pending?.id) throw new Error("Resume or cancel the known job first.");
    await this.clearSubmission();
  }
  private async clearSubmission() {
    const receipt = this.pending?.receipt;
    if (receipt) {
      if (!await replaceCheckpoint<PendingSubmission>(CHECKPOINT, receipt, undefined)) {
        await this.restoreDurable();
        return;
      }
      notifyTabs();
    }
    this.clear();
  }
  private clear() {
    this.pending = undefined;
    this.save();
  }
}

/** Storage access itself can throw in browsers with storage disabled. */
export function createTabSubmissionGuard() {
  try {
    return new SubmissionGuard(sessionStorage, true);
  } catch {
    return new SubmissionGuard(undefined, true);
  }
}
