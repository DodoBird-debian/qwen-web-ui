import type { Input } from "../api/contract";
import type { ModelVariant } from "../api/endpoints";
import type { JobManager, SavedJob } from "../api/jobs";
import { exactInteger } from "../api/json";
import type { RunpodClient } from "../api/runpod";
import type { StudioServices } from "../app/context";
import { finishedJob } from "../components/generation-activity";
import type { ResultsPanel } from "../components/results";
import type { PreparedInpaint } from "../editor/inpaint";
import {
  planSeries,
  remainingRequests,
  type GenerationPlan,
  type PlannedRequest,
} from "../generation/plan";
import { SeriesRunner, type CellResult } from "../generation/runner";
import {
  savedOriginalMessage,
  savedOriginalWarnings,
} from "../generation/saved-originals";
import {
  discardSeries,
  openSeries,
  recoveredJob,
  savedSeries,
  SeriesCheckpoint,
  unresolvedCells,
} from "../generation/series-checkpoint";
import {
  acceptedJob,
  attemptsFor,
  refreshSeriesResults,
} from "../generation/series-recovery";
import { $, button, node, toast, uid } from "../lib/dom";
import { compilePrompt } from "../references/prompt-compiler";
import { getJob, put } from "../storage/db";

export interface SeriesControllerContext {
  studio: StudioServices;
  referenceBindings: () => Parameters<typeof compilePrompt>[1];
  resultActions: () => Parameters<ResultsPanel["show"]>[1];
  renderMode: () => void;
  renderActivity: () => void;
  scheduleRefresh: () => void;
  refreshProjectsDropdown: () => Promise<void>;
  refreshConnection: (endpoint?: string) => void;
  dialog: (title: string) => HTMLElement;
  submitJob: (...args: Parameters<JobManager["submit"]>) => Promise<SavedJob>;
  cancelJob: (record: SavedJob, transport?: RunpodClient) => Promise<void>;
  resume: (record: SavedJob, refresh?: boolean) => Promise<void>;
}

export function bindSeriesController(ctx: SeriesControllerContext) {
  const {
    studio,
    referenceBindings,
    resultActions,
    renderMode,
    renderActivity,
    scheduleRefresh,
    refreshProjectsDropdown,
    refreshConnection,
    dialog,
    submitJob,
    cancelJob,
    resume,
  } = ctx;
  const {
    state,
    connections,
    negative,
    runControls,
    settings,
    results,
    submissionGuard,
    manager,
  } = studio;

  let runner: SeriesRunner | undefined;
  let seriesJournal: SeriesCheckpoint | undefined;
  let seriesTransport: RunpodClient | undefined;
  let seriesRecords: Awaited<ReturnType<typeof savedSeries>> = [];
  let runId = 0;
  let runRenderKey = "";

  function submissionPlan(input: Input, compileVariant: (value: string) => string) {
    const negativePrompt = runControls.kind === "grid"
      ? compilePrompt(negative.value, referenceBindings())
      : "";
    return runControls.plan(input, negativePrompt, compileVariant) ??
      (settings.separateJobs() && input.num_images > 1
        ? planSeries(input, input.num_images, 1)
        : undefined);
  }

  function unconfirmedSeriesCells(): [string, CellResult][] {
    if (!runner || runner.active) return [];
    return [...runner.cells].filter(([id, cell]) =>
      cell.status === "unknown" && !seriesJournal?.checkedUnknown.has(id));
  }

  function acceptedSeriesJob() {
    return runner && [...runner.cells.values()].find(cell =>
      (cell.status === "running" || cell.status === "unavailable" || cell.status === "recoverable") && cell.job)?.job;
  }

  function seriesBlocked() {
    return !!unconfirmedSeriesCells().length ||
      seriesRecords.some(record => record.value.id !== seriesJournal?.id && unresolvedCells(record.value).length > 0);
  }

  function renderRun(identity: number) {
    if (!runner || identity !== runId) return;
    $("#run-status").hidden = false;
    $("#run-progress").textContent =
      `${runner.state} · ${runner.completed} / ${runner.plan.cells.length} images · ${runner.jobs.length} jobs accepted`;
    const cellsNow = [...runner.cells.values()];
    const known = acceptedSeriesJob();
    $("#run-message").textContent =
      (known?.protocolError || (known && !runner.active ? `Accepted RunPod job ${known.runpodId} · ${known.endpoint}. Check its status before continuing.` : runner.error)) ||
      `${runner.plan.kind === "grid" ? "Comparison" : "Consecutive seeds"} · base seed ${runner.plan.baseSeed} · ${Math.floor((Date.now() - runner.started) / 1000)}s elapsed. ${runner.state === "stopped" ? "Unsent requests were not submitted." : runner.active ? "Browser must remain open." : ""}`;
    const uncertain = unconfirmedSeriesCells();
    const pendingSave = submissionGuard.pending && runner.jobs.some(job => job.storageError &&
      job.endpoint === submissionGuard.pending?.endpoint && job.runpodId === submissionGuard.pending?.id);
    const unavailable = state.working || runner.active || (!!submissionGuard.pending && !pendingSave) || !!known || seriesBlocked();
    $("#series-reconcile").hidden = !known || runner.active || !!known.protocolError;
    $("#series-verify").hidden = !uncertain.length || runner.active;
    $("#series-continue").hidden = !cellsNow.some(cell => cell.status === "pending" || cell.status === "omitted");
    $("#series-retry").hidden = !cellsNow.some(cell => cell.status === "failed" || cell.status === "cancelled");
    for (const id of ["#series-continue", "#series-retry"])
      $<HTMLButtonElement>(id).disabled = unavailable;
    for (const id of ["#series-verify", "#series-reconcile"])
      $<HTMLButtonElement>(id).disabled = state.working;
    renderActivity();
    const batchProgress = document.createDocumentFragment();
    runner.plan.requests.forEach((request, index) => {
      const states = request.cells.map(cell => runner!.cells.get(cell.id)!.status);
      const batchState = states.every(status => status === "completed") ? "completed"
        : states.includes("running") ? "running"
        : states.includes("unknown") ? "unconfirmed"
        : states.includes("omitted") ? "partial"
        : states.includes("failed") ? "failed"
        : states.includes("cancelled") ? "cancelled"
        : states.includes("unavailable") ? "unavailable" : "pending";
      const item = button(`${index + 1} · ${request.cells.length} · ${batchState}`, () => {
        state.viewedJob = undefined;
        runRenderKey = "";
        state.workspaceView = "results";
        renderRun(identity);
        document.querySelector(`[data-cell-id="${request.cells[0].id}"]`)?.scrollIntoView({ block: "center" });
      }, `request-progress ${batchState}`);
      item.title = `Request ${index + 1}: ${request.cells.length} images · ${batchState}`;
      if (batchState === "running") item.setAttribute("aria-current", "step");
      batchProgress.append(item);
    });
    $("#run-batches").replaceChildren(batchProgress);
    if (state.viewedJob) return;
    const firstPresentation = !runRenderKey;
    const cells = runner.plan.cells.map((c) => ({
      id: c.id,
      label: c.label,
      seed: c.input.seed,
      ...runner!.cells.get(c.id)!,
    }));
    const key = cells
      .map((c) => `${c.id}:${c.status}:${c.result?.id || ""}:${c.error || ""}:${c.job?.error || ""}:${!!c.result?.composite}`)
      .join("|") + `|recover:${!state.working && !manager.polling}`;
    if (key !== runRenderKey || cells.some(cell => cell.status === "recoverable" || cell.status === "unavailable")) {
      runRenderKey = key;
      results.showCollection(
        `run-${identity}`,
        cells,
        resultActions(),
        runner.plan.kind === "grid" ? runner.plan.columns.length : undefined,
      );
    }
    if (firstPresentation) state.workspaceView = "results";
    renderMode();
    $("#result-count").textContent =
      `${runner.completed} / ${runner.plan.cells.length} results`;
    if (firstPresentation) $("#results").scrollIntoView({ block: "start" });
  }

  async function refreshSavedSeries() {
    seriesRecords = (await savedSeries()).sort((a, b) => b.value.started - a.value.started);
    const root = $("#saved-series");
    root.hidden = seriesRecords.length === 0;
    const list = $("#saved-series-list");
    list.replaceChildren();
    if (seriesRecords.some(record => unresolvedCells(record.value).length))
      (root as HTMLDetailsElement).open = true;
    for (const record of seriesRecords) {
      const { id, title, count, started, state: seriesState, cells } = record.value;
      const unresolved = unresolvedCells(record.value).length > 0;
      const accepted = Object.values(cells).some(cell => cell.status === "running" && cell.job);
      const row = node("article", "history-item");
      row.append(node("strong", "", title),
        node("span", "subtle", `${count} images · ${new Date(started).toLocaleString()} · ${unresolved ? "submission unconfirmed" : seriesState}`),
        button("Reopen series", () => reopenSeries(id), "text-button"));
      if (!unresolved && !accepted && seriesState !== "running" && seriesState !== "stopping")
        row.append(button("Remove saved series", async () => {
          if (!window.confirm("Remove this series record? Individual jobs and images will stay in history.")) return;
          await discardSeries(id);
          if (seriesJournal?.id === id && !state.working) {
            seriesJournal = undefined;
            runner = undefined;
            $("#run-status").hidden = true;
            renderMode();
          }
          await refreshSavedSeries();
        }, "text-button"));
      list.append(row);
    }
    void refreshProjectsDropdown();
  }

  $("#saved-series > summary").addEventListener("click", () => {
    void refreshSavedSeries().catch(() => toast("Saved series could not be loaded.", true));
  });

  function createSeriesRunner(plan: GenerationPlan, journal: SeriesCheckpoint): SeriesRunner {
    const identity = ++runId;
    runRenderKey = "";
    seriesJournal = journal;
    let storageErrorShown = false;
    const originals = new WeakMap<PlannedRequest, CellResult[]>();
    function checkUnsent(request: PlannedRequest) {
      if (created.state !== "running")
        throw new Error("Series stopped before submission. Unsent images were not submitted.");
      if (request.cells.some(cell => {
        const current = created.cells.get(cell.id)!;
        return current.status !== "running" || !!current.job || !!current.result;
      }) || [...created.cells.values()].some(cell => ["unavailable", "recoverable", "unknown"].includes(cell.status) ||
          (cell.status === "running" && !!cell.job)))
        throw new Error("Saved results changed before submission. Recovered images were kept; unsent images were not submitted.");
    }
    const created: SeriesRunner = new SeriesRunner(
      plan,
      request => submitJob(seriesTransport ?? connections.client(journal.endpoint), journal.endpoint,
        request.prepared, journal.inpaint, journal.model, journal.id, async () => {
          // Acquiring the submission guard can await IndexedDB. Recheck after
          // that final asynchronous gate and before starting the provider POST.
          await refreshSeriesResults(created, journal, { request, original: originals.get(request)! });
          checkUnsent(request);
        }),
      () => {
        renderRun(identity);
        void journal.save(created).catch(error => {
          if (storageErrorShown) return;
          storageErrorShown = true;
          toast(`Series checkpoint: ${error.message}`, true);
        });
      },
      job => cancelJob(job, seriesTransport),
      async (request, original) => {
        originals.set(request, original);
        await journal.save(created);
        await refreshSeriesResults(created, journal, { request, original });
        checkUnsent(request);
      },
    );
    return created;
  }

  function linkUnconfirmed(cells: [string, CellResult][], job: SavedJob) {
    const current = runner!;
    if (!current.jobs.some(item => item.id === job.id)) current.jobs.push(job);
    for (const [id, previous] of cells) {
      const next: CellResult = { ...previous, status: "running", job, accepted: acceptedJob(job), attempts: attemptsFor(previous) };
      current.cells.set(id, { ...next, attempts: attemptsFor(next) });
    }
  }

  async function reopenSeries(id: string) {
    if (state.working) {
      toast("Finish current polling before opening a saved series.");
      return;
    }
    state.working = true;
    if (runner) renderRun(runId);
    scheduleRefresh();
    try {
      const record = (await savedSeries()).find(entry => entry.value.id === id);
      if (!record) throw new Error("This saved series is no longer available.");
      const restored = await openSeries(record);
      const opened = runner = createSeriesRunner(restored.plan, restored.journal);
      opened.started = restored.progress.started;
      opened.error = restored.progress.error;
      opened.jobs.push(...restored.jobs);
      restored.cells.forEach((cell, key) => opened.cells.set(key, cell));
      opened.state = opened.completed === opened.plan.cells.length ? "completed" :
        restored.progress.state === "failed" ? "failed" : "stopped";
      const pending = submissionGuard.pending;
      if (pending?.seriesId === id && pending.endpoint === restored.journal.endpoint && pending.id) {
        const uncertain = unconfirmedSeriesCells();
        if (uncertain.length) {
          const job = await getJob(`${pending.endpoint}:${pending.id}`) ??
            recoveredJob(restored.journal, restored.plan, uncertain, pending.id, pending.created);
          linkUnconfirmed(uncertain, job);
          await restored.journal.save(opened);
        }
      }
      if (unconfirmedSeriesCells().length) opened.state = "submission-uncertain";
      state.viewedJob = undefined;
      state.workspaceView = "results";
      const reconciliation = new Map([...opened.cells.values()]
        .filter(cell => cell.status === "running" && cell.job && finishedJob(cell.job))
        .map(cell => [cell.job!.id, cell.job!]));
      for (const job of reconciliation.values()) {
        submissionGuard.completed(job.endpoint, job.runpodId);
        opened.reconcile(job);
      }
      await restored.journal.save(opened);
    } finally {
      state.working = false;
      if (runner) renderRun(runId);
      scheduleRefresh();
    }
  }

  async function continueSeries(retry: boolean) {
    if (!runner || !seriesJournal || state.working || seriesBlocked() ||
      [...runner.cells.values()].some(cell => cell.status === "running")) return;
    const current = runner;
    const journal = seriesJournal;
    for (const job of current.jobs.filter(item => item.decodeFailures)) {
      await resume(job);
      const checked = await getJob(job.id).catch(() => undefined);
      if (!checked || checked.decodeFailures) {
        toast("A received image could not be decoded. Check the original job before generating it again.", true);
        return;
      }
    }
    for (const job of current.jobs.filter(item => item.storageError)) {
      try {
        job.storageError = false;
        await put("jobs", job);
        await submissionGuard.finishSubmission(job.endpoint, job.runpodId);
      } catch {
        job.storageError = true;
        toast("The image still could not be saved. Download it before continuing.", true);
        return;
      }
    }
    await refreshSeriesResults(current, journal);
    await journal.save(current);
    renderRun(runId);
    if ([...current.cells.values()].some(cell => ["running", "unavailable", "recoverable", "unknown"].includes(cell.status))) return;
    if (submissionGuard.pending) return;
    const requests = remainingRequests(current.plan, cell => {
      const cellState = current.cells.get(cell.id)!.status;
      if (current.cells.get(cell.id)!.result) return false;
      return retry ? cellState === "failed" || cellState === "cancelled" : cellState === "pending" || cellState === "omitted";
    });
    if (!requests.length) return;
    const count = requests.reduce((total, request) => total + request.cells.length, 0);
    const savedOmissions = await savedOriginalWarnings(current, requests, journal);
    if (savedOmissions.length && !window.confirm(savedOriginalMessage(savedOmissions, journal.endpoint))) return;
    const action = retry ? "Retrying failed or cancelled images" : "Continuing missing images";
    try {
      seriesTransport = connections.client(journal.endpoint);
    } catch {
      refreshConnection(journal.endpoint);
      $<HTMLDialogElement>("#connection-dialog").showModal();
      toast("Connect to the saved series endpoint, then continue.");
      return;
    }
    if (!window.confirm(`${action} will create ${requests.length} new RunPod job(s) for ${count} image(s) on ${journal.endpoint}. Continue?`)) {
      seriesTransport = undefined;
      return;
    }
    state.working = true;
    state.viewedJob = undefined;
    scheduleRefresh();
    try {
      await current.start(requests);
      await journal.save(current);
    } finally {
      seriesTransport = undefined;
      state.working = false;
      await refreshSavedSeries().catch(() => toast("Saved series could not be listed.", true));
      renderRun(runId);
      scheduleRefresh();
    }
  }

  function verifyUnknownSeries() {
    const current = runner;
    const journal = seriesJournal;
    const uncertain = unconfirmedSeriesCells();
    if (!current || !journal || !uncertain.length) return;
    const body = dialog("Resolve the unconfirmed request");
    const field = node("label", "field", "RunPod job ID, if you found the submitted request");
    const input = node("input");
    field.append(input);
    body.append(node("p", "notice",
      `Check endpoint ${journal.endpoint} in RunPod. Enter the accepted job ID to reconcile it, or leave these slots marked unconfirmed and skip them.`),
      field,
      button("Check this job ID", async () => settle(input.value.trim())),
      button("I checked RunPod; skip unconfirmed slots", async () => settle(), "text-button"));
    async function settle(id?: string) {
      if (!current || !journal || current !== runner || state.working) return;
      if (id !== undefined && !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Enter a valid RunPod job ID.");
      const pending = submissionGuard.pending;
      if (pending && (pending.seriesId !== journal.id || (pending.id && pending.id !== id)))
        throw new Error("Resolve the active RunPod job before changing this series.");
      state.working = true;
      let job: SavedJob | undefined;
      const { state: previousState, error: previousError } = current;
      try {
        if (id) {
          if (current.jobs.some(item => item.runpodId === id))
            throw new Error("That job ID already belongs to a different request in this series.");
          const candidate = await connections.client(journal.endpoint).status(id);
          if (candidate.id !== id || !["IN_QUEUE", "IN_PROGRESS", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"].includes(candidate.status))
            throw new Error("RunPod did not confirm this job ID. Check the endpoint and try again.");
          if (candidate.status !== "COMPLETED") {
            throw new Error("This job has no completed result to match to the series. Check it again when results are available.");
          }
          const expectedSeeds = new Set(current.plan.cells
            .filter(cell => uncertain.some(([key]) => key === cell.id))
            .map(cell => cell.input.seed));
          const returned = candidate.output?.images;
          const returnedSeeds = Array.isArray(returned) ? returned.map(image => {
            try {
              return exactInteger(image?.seed_str ?? image?.seed, "returned seed");
            } catch {
              return undefined;
            }
          }) : [];
          if (!Array.isArray(returned) || !returned.length || returned.length > expectedSeeds.size ||
            returnedSeeds.some(seed => !seed || !expectedSeeds.has(seed)) ||
            new Set(returnedSeeds).size !== returned.length) {
            throw new Error("This job's returned seeds do not match the unconfirmed series request.");
          }
          job = recoveredJob(journal, current.plan, uncertain, id, Date.now());
          linkUnconfirmed(uncertain, job);
        } else {
          uncertain.forEach(([key]) => journal.checkedUnknown.add(key));
          current.state = "stopped";
          current.error = "Unconfirmed slots will stay skipped. Checked jobs and pending slots can be reviewed below.";
        }
        await journal.save(current);
        if (pending && !pending.id) submissionGuard.acknowledgeUnknown();
        $<HTMLDialogElement>("#content-dialog").close();
      } catch (error) {
        current.state = previousState;
        current.error = previousError;
        uncertain.forEach(([key, cell]) => {
          journal.checkedUnknown.delete(key);
          current.cells.set(key, cell);
        });
        if (job) current.jobs.splice(current.jobs.indexOf(job), 1);
        throw error;
      } finally {
        state.working = false;
        renderRun(runId);
        scheduleRefresh();
      }
      await refreshSavedSeries().catch(() => toast("Saved series could not be listed.", true));
      if (job) await resume(job);
    }
  }

  for (const [id, retry] of [["#series-continue", false], ["#series-retry", true]] as const) {
    $(id).addEventListener("click", () => {
      void continueSeries(retry).catch(error => toast(String(error), true));
    });
  }
  $("#series-reconcile").addEventListener("click", () => {
    const job = acceptedSeriesJob();
    if (!state.working && job) void resume(job);
  });
  $("#series-verify").addEventListener("click", () => {
    if (!state.working) verifyUnknownSeries();
  });

  async function startNewSeries(
    plan: GenerationPlan,
    transport: RunpodClient,
    frozenEndpoint: string,
    model: ModelVariant,
    inpaint: PreparedInpaint["snapshot"] | undefined,
  ) {
    const journal = new SeriesCheckpoint(uid(), frozenEndpoint, model, inpaint);
    seriesTransport = transport;
    try {
      const started = runner = createSeriesRunner(plan, journal);
      await started.start();
      await journal.save(started);
    } finally {
      seriesTransport = undefined;
    }
  }

  function clearActiveSeries() {
    runner = undefined;
    seriesJournal = undefined;
    $("#run-status").hidden = true;
  }

  function renderCurrentRun() {
    if (runner) renderRun(runId);
  }

  return {
    submissionPlan,
    unconfirmedSeriesCells,
    acceptedSeriesJob,
    seriesBlocked,
    refreshSavedSeries,
    reopenSeries,
    startNewSeries,
    clearActiveSeries,
    renderCurrentRun,
    resetRenderKey: () => {
      runRenderKey = "";
    },
    getSeriesRecords: () => seriesRecords,
    hasRunner: () => !!runner,
    isActive: () => !!runner?.active,
    isStopping: () => runner?.state === "stopping",
    currentJob: () => runner?.currentJob,
    stop: () => runner?.stop(),
    cancel: () => runner?.cancel(),
    onJobUpdate: (record: SavedJob) => {
      if (runner?.active) runner.known(record);
      else runner?.reconcile(record);
    },
    reconcileIfOwned: (record: SavedJob) => {
      if (runner?.jobs.some(job => job.id === record.id)) {
        runner.reconcile(record);
        return true;
      }
      return false;
    },
    matchesPending: (pendingSeriesId: string, jobId: string) =>
      pendingSeriesId === seriesJournal?.id && !!runner?.jobs.some(job => job.id === jobId),
    clearIfUnowned: (jobId: string) => {
      if (runner && !runner.jobs.some(job => job.id === jobId)) {
        clearActiveSeries();
      }
    },
  };
}
