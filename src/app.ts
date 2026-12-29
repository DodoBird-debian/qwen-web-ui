import { EditPreparationCache } from "./resources/edit-preparation";
import { GenerationActivity, finishedJob } from "./components/generation-activity";
import { bindMobileNavigation } from "./components/mobile-navigation";
import { WorkspaceEmptyState } from "./components/workspace-empty";
import { bindShortcuts } from "./components/shortcuts";
import { createTabSubmissionGuard, SUBMISSION_CHANNEL } from "./generation/submission-guard";
import { estimatePlan } from "./generation/estimates";
import { bindRegions } from "./components/regions";
import { regionInstructions } from "./editor/prepare-edit";
import {
  expandedPlacement,
  extendToRatio,
  type Expansion,
} from "./editor/outpaint";
import { compilePrompt, referenceUses, roleInstruction } from "./references/prompt-compiler";
import { bindMentions } from "./references/mentions";
import { RunControls } from "./components/run-controls";
import { SeriesRunner, type CellResult } from "./generation/runner";
import { acceptedJob, attemptsFor, refreshSeriesResults } from './generation/series-recovery';
import { savedOriginalMessage, savedOriginalWarnings } from './generation/saved-originals';
import { planSeries, remainingRequests, type GenerationPlan, type PlannedRequest } from "./generation/plan";
import { discardSeries, openSeries, recoveredJob, restoreSeriesJobMetadata, savedSeries, SeriesCheckpoint, unresolvedCells } from "./generation/series-checkpoint";
import { hasKnownRequest } from './api/request-metadata';
import {
  getJob,
  jobSummaries,
  list,
  markJobStorageError,
  put,
  trimHistory,
  setPersistence,
  persistenceEnabled,
} from "./storage/db";
import { describeStorageError } from "./storage/quota";
import { bindHistory } from "./components/history";
import { hasReceivedOutput } from './storage/job-summary';
import { ImageHistory } from "./components/image-history";
import { openReferencePreparation } from "./components/reference-preparation";
import { bindConnection } from "./components/connection";
import { EndpointConnections, MODEL_LABELS, type ModelVariant } from "./api/endpoints";
import { runtimeProfile, selectProfile, profileDescription, type RuntimeProfile } from './estimates/runtime-profile';
import { bindGPUConfig, syncGPUInputs } from "./components/gpu-config";
import { loadProfile, saveProfile } from "./storage/db";
import { bindProjects, type Project, type ReusedInpaint, type WorkspaceProject } from "./components/projects";
import { bindDraftRecovery } from "./components/draft-recovery";
import "./styles.css";
import { layout } from "./components/layout";
import { bindRibbon } from "./components/ribbon";
import { openPromptPresetsDialog } from "./components/prompt-presets";
import { PROMPT_PRESETS } from "./data/prompt-presets";
import { SettingsPanel } from "./components/settings";
import { renderReferences, renderGuides } from "./components/references";
import { renderEstimates, bindEstimatorControls } from "./components/estimates";
import { ResultsPanel } from "./components/results";
import { $, button, node, toast, download, uid } from "./lib/dom";
import {
  DEFAULTS,
  DELIVERY_POLICIES,
  MAX_REQUEST_BYTES,
  normalizeInput,
  prepare,
  randomSeed,
  nextSeed,
  type Input,
} from "./api/contract";
import { exactInteger, json, parseJson, LosslessNumber } from "./api/json";
import { RunpodClient } from "./api/runpod";
import { JobManager, type SavedJob, type ResultImage } from "./api/jobs";
import {
  AUTO_FIT_THRESHOLD_BYTES,
  autoFitReferences,
} from "./references/auto-fit";
import {
  loadReference,
  releaseReference,
  validateReferences,
  fromBase64,
  canvasBlob,
  type Reference,
} from "./references/images";
import {
  insertAtCaret,
  remapTags,
  remapEditInstruction,
  validateTags,
} from "./references/tokens";
import { defaultProfile, type Profile } from "./estimates/memory";
import { MaskEditor, type Tool } from "./editor/mask-editor";
import { composite, type PreparedInpaint } from "./editor/inpaint";

$("#app").innerHTML = layout();
const ribbon = bindRibbon();
bindMobileNavigation();
type Mode = "generate" | "edit" | "inpaint";
interface EditorDraft {
  project: WorkspaceProject;
  run: ReturnType<RunControls["draft"]>;
  negative: string;
}
let drafts: ReturnType<typeof bindDraftRecovery<EditorDraft>> | undefined;
let submittedDraft: string | undefined;
let mode: Mode = "generate",
  references: Reference[] = [],
  profile: Profile = { ...defaultProfile };
let lastEdit = '[data-mode="edit"]';
let workspaceView: "editor" | "results" = "editor";
const connections = new EndpointConnections();
const modelProfiles: Partial<Record<ModelVariant, RuntimeProfile>> = {};
let profileManual = false;
let endpoint = "",
  working = false,
  submitting = false,
  autoFitting = false,
  version = 0,
  refreshTimer: ReturnType<typeof setTimeout>;
function workerOffload() {
  return connections.offload(endpoint);
}
function endpointProfile(ignoreSaved = false): Profile {
  const selected = selectProfile(
    endpoint,
    modelProfiles[connections.model],
    ignoreSaved ? undefined : loadProfile(endpoint),
    workerOffload(),
  );
  profileManual = selected.manual;
  return selected.profile;
}
function bytesLabel(bytes: number): string {
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}
let ready:
  | {
      body: string;
      bytes: number;
      input: Input;
      inpaint?: PreparedInpaint["snapshot"];
      compileVariant: (value: string) => string;
    }
  | undefined;
const preparationCache = new EditPreparationCache();
let reusedInpaint: { edit: ReusedInpaint; guides: Blob[] } | undefined;
const reusedInpaintNotice = node("p", "notice");
reusedInpaintNotice.id = "reused-inpaint";
reusedInpaintNotice.hidden = true;
$("#validation").after(reusedInpaintNotice);
let historyLimit = 12;
const prompt = $<HTMLTextAreaElement>("#prompt"),
  negative = $<HTMLTextAreaElement>("#negative-prompt");
const runControls = new RunControls($(".top-chrome"), scheduleRefresh);
const variants = $<HTMLTextAreaElement>("#prompt-variants");
const settings = new SettingsPanel($(".top-chrome"), scheduleRefresh, runControls);
const editor = new MaskEditor($("#canvas-viewport"), scheduleRefresh);
const results = new ResultsPanel($("#results"));
let runner: SeriesRunner | undefined;
let seriesJournal: SeriesCheckpoint | undefined;
let seriesTransport: RunpodClient | undefined;
let seriesRecords: Awaited<ReturnType<typeof savedSeries>> = [];
let runId = 0;
let runRenderKey = "";
let displayedJob = "";
let viewedJob: SavedJob | undefined;
const imageHistory = new ImageHistory($("#image-history"), viewHistoryJob);
const emptyState = new WorkspaceEmptyState({
  browse: source => $(source ? "#source-upload" : "#reference-upload").click(),
  choose: chooseSource,
});
const renderRegions = bindRegions($("#region-panel"), editor);
const submissionGuard = createTabSubmissionGuard();
const submissionNotice = node("div", "notice submission-notice");
$("#job-status").after(submissionNotice);
const manager = new JobManager(
  {
    update: showJob,
    storageError: (message) => toast(message, true),
  },
  12,
  {
    save: async (record, limit) => {
      await put("jobs", record);
      await trimHistory(limit);
    },
    markStorageError: markJobStorageError,
  },
  composite,
  submissionGuard,
);
const activity = new GenerationActivity($("#generation-activity"), {
  cancel: stopGeneration,
  resume: async () => { if (manager.current) await resume(manager.current); },
  finish: () => runner?.stop(),
  pause: () => manager.pause(),
  openHistory: () => $("#history-open").click(),
});

async function stopGeneration() {
  if (runner?.active) {
    const retry = !!manager.current?.cancelError;
    runner.cancel();
    if (!retry) return;
  }
  if (manager.current) await cancelJob(manager.current);
}

function renderActivity() {
  const active = !!runner?.active;
  activity.update(submitting, active ? runner?.currentJob : manager.current,
    manager.polling, !!submissionGuard.pending, active, runner?.state === "stopping");
  updateGenerateLabel();
}

async function submitJob(...args: Parameters<JobManager["submit"]>) {
  submitting = true;
  renderActivity();
  const stage = document.querySelector<HTMLElement>(".stage-frame");
  if (stage) stage.scrollTop = 0;
  try {
    return await manager.submit(...args);
  } finally {
    submitting = false;
    renderActivity();
  }
}

async function cancelJob(record: SavedJob, transport?: RunpodClient) {
  try {
    await manager.cancel(transport || connections.client(record.endpoint), record);
    toast("Cancellation requested. Waiting for RunPod status confirmation.");
  } finally {
    // A paused/reloaded job must resume status checks after a cancellation,
    // including when the POST response was lost. Never mark it stopped locally.
    if (!manager.polling && !working && !finishedJob(record))
      void resume(record);
  }
}

function expansion(): Expansion | undefined {
  if (mode !== "inpaint" || !$<HTMLInputElement>("#outpaint-enabled").checked)
    return;
  const read = (side: string) =>
    Number($<HTMLInputElement>("#extend-" + side).value);
  return {
    left: read("left"),
    right: read("right"),
    top: read("top"),
    bottom: read("bottom"),
    seam: read("seam"),
  };
}
function referenceBindings() {
  const user = references.map((r) => ({
    id: r.id,
    alias: r.alias || r.name,
    role: r.role,
    name: r.name,
    url: r.url,
  }));
  return mode === "inpaint"
    ? [
        {
          id: `source-${editor.sourceId}`,
          alias: "Edit source",
          role: "source",
          name: "Edit source",
          url: "",
        },
        {
          id: `guide-${editor.sourceId}`,
          alias: "Edit guide",
          role: "guide",
          name: "Edit guide",
          url: "",
        },
        ...user,
      ]
    : user;
}
function renderOutpaintPreview() {
  const e = expansion();
  if (!e || !editor.loaded) return;
  const p = expandedPlacement(editor.source.width, editor.source.height, e),
    c = $<HTMLCanvasElement>("#outpaint-preview");
  const scale = Math.min(1, 320 / p.canvasWidth, 180 / p.canvasHeight);
  c.width = Math.max(1, Math.round(p.canvasWidth * scale));
  c.height = Math.max(1, Math.round(p.canvasHeight * scale));
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#646b68";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(
    editor.source,
    p.x * scale,
    p.y * scale,
    p.width * scale,
    p.height * scale,
  );
  ctx.strokeStyle = "#1D4ED8";
  ctx.strokeRect(p.x * scale, p.y * scale, p.width * scale, p.height * scale);
  $("#outpaint-size").textContent =
    `Final canvas ${p.canvasWidth} × ${p.canvasHeight}. Worker ${settings.read().width} × ${settings.read().height}; fitted without stretching. ${p.canvasWidth > settings.read().width || p.canvasHeight > settings.read().height ? "Extension detail will be generated at a smaller working scale." : ""}`;
}
$("#open-outpaint").addEventListener("click", () => {
  $<HTMLInputElement>("#outpaint-enabled").checked = true;
  setMode("inpaint");
  ribbon.selectTab("edit");
  ribbon.closeDropdowns();
});
$("#extend-apply-ratio").addEventListener("click", () => {
  try {
    if (!editor.loaded) throw new Error("Load a source first.");
    const e = extendToRatio(
      editor.source.width,
      editor.source.height,
      Number($<HTMLSelectElement>("#extend-ratio").value),
      $<HTMLSelectElement>("#extend-anchor").value as
        | "center"
        | "start"
        | "end",
    );
    for (const side of ["left", "right", "top", "bottom"] as const)
      $<HTMLInputElement>("#extend-" + side).value = String(e[side]);
    scheduleRefresh();
  } catch (e) {
    toast(String(e), true);
  }
});
function storageNote() {
  $("#storage-mode-note").textContent = persistenceEnabled()
    ? "Saved in this browser · API keys stay in memory"
    : "Session only · reload ends local pending runs";
  const pill = document.querySelector("#workspace-status-label");
  if (pill) {
    pill.textContent = persistenceEnabled()
      ? "Browser storage on"
      : "Independent workspace";
  }
  imageHistory.note();
}
$("#persist-browser").addEventListener("change", async () => {
  const toggle = $<HTMLInputElement>("#persist-browser");
  const enabled = toggle.checked;
  toggle.disabled = true;
  try {
    await setPersistence(enabled);
    if (enabled) {
      if (profileManual) saveProfile(endpoint, profile);
      if (endpoint) connections.persist();
    }
    try {
      localStorage.setItem("qwen-storage-enabled", String(enabled));
    } catch {
      /* Optional preference; persistence transition still completes. */
    }
    storageNote();
    if (enabled && !working) await restorePendingSubmission();
    await drafts?.sync();
    await refreshSavedSeries();
    await imageHistory.restore();
    await refreshProjectsDropdown();
    renderMode();
    toast(
      enabled
        ? "Browser persistence enabled. Existing saved projects/history are available."
        : "Session mode enabled. Previously saved data has not been deleted.",
    );
  } catch (e) {
    toggle.checked = persistenceEnabled();
    storageNote();
    toast(String(e), true);
  } finally {
    toggle.disabled = false;
  }
});
function resultActions() {
  return {
    reference: async (image: ResultImage) => {
      const ref = await loadReference(
        image.composite || image.blob,
        `Result ${image.seed}`,
      );
      try {
        if (references.length + (mode === "inpaint" ? 2 : 0) >= 10)
          throw new Error("Reference slots are full.");
        validateReferences([...references, ref]);
        references.push(ref);
        renderRefs();
        scheduleRefresh();
      } catch (e) {
        releaseReference(ref);
        throw e;
      }
    },
    inpaint: (image: ResultImage, variant: "raw" | "composite") =>
      loadSource(variant === "composite" ? image.composite || image.blob : image.blob, "Result", true),
    reuse,
    recover: working || manager.polling ? undefined : resume,
  };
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
  const unavailable = working || runner.active || (!!submissionGuard.pending && !pendingSave) || !!known || seriesBlocked();
  $("#series-reconcile").hidden = !known || runner.active || !!known.protocolError;
  $("#series-verify").hidden = !uncertain.length || runner.active;
  $("#series-continue").hidden = !cellsNow.some(cell => cell.status === "pending" || cell.status === "omitted");
  $("#series-retry").hidden = !cellsNow.some(cell => cell.status === "failed" || cell.status === "cancelled");
  for (const id of ["#series-continue", "#series-retry"])
    $<HTMLButtonElement>(id).disabled = unavailable;
  for (const id of ["#series-verify", "#series-reconcile"])
    $<HTMLButtonElement>(id).disabled = working;
  renderActivity();
  const batchProgress = document.createDocumentFragment();
  runner.plan.requests.forEach((request, index) => {
    const states = request.cells.map(cell => runner!.cells.get(cell.id)!.status);
    const state = states.every(status => status === "completed") ? "completed"
      : states.includes("running") ? "running"
      : states.includes("unknown") ? "unconfirmed"
      : states.includes("omitted") ? "partial"
      : states.includes("failed") ? "failed"
      : states.includes("cancelled") ? "cancelled"
      : states.includes("unavailable") ? "unavailable" : "pending";
    const item = button(`${index + 1} · ${request.cells.length} · ${state}`, () => {
      viewedJob = undefined;
      runRenderKey = "";
      workspaceView = "results";
      renderRun(identity);
      document.querySelector(`[data-cell-id="${request.cells[0].id}"]`)?.scrollIntoView({ block: "center" });
    }, `request-progress ${state}`);
    item.title = `Request ${index + 1}: ${request.cells.length} images · ${state}`;
    if (state === "running") item.setAttribute("aria-current", "step");
    batchProgress.append(item);
  });
  $("#run-batches").replaceChildren(batchProgress);
  if (viewedJob) return;
  const firstPresentation = !runRenderKey;
  const cells = runner.plan.cells.map((c) => ({
    id: c.id,
    label: c.label,
    seed: c.input.seed,
    ...runner!.cells.get(c.id)!,
  }));
  const key = cells
    .map((c) => `${c.id}:${c.status}:${c.result?.id || ""}:${c.error || ""}:${c.job?.error || ''}:${!!c.result?.composite}`)
    .join("|") + `|recover:${!working && !manager.polling}`;
  if (key !== runRenderKey || cells.some(cell => cell.status === 'recoverable' || cell.status === 'unavailable')) {
    runRenderKey = key;
    results.showCollection(
      `run-${identity}`,
      cells,
      resultActions(),
      runner.plan.kind === "grid" ? runner.plan.columns.length : undefined,
    );
  }
  if (firstPresentation) workspaceView = "results";
  renderMode();
  $("#result-count").textContent =
    `${runner.completed} / ${runner.plan.cells.length} results`;
  if (firstPresentation) $("#results").scrollIntoView({ block: "start" });
}
window.addEventListener("beforeunload", (e) => {
  if (working) {
    e.preventDefault();
    e.returnValue = "";
  }
});

function dialog(title: string): HTMLElement {
  $("#content-title").textContent = title;
  const body = $("#content-body");
  body.className = "";
  body.replaceChildren();
  const el = $<HTMLDialogElement>("#content-dialog");
  if (!el.open) el.showModal();
  return body;
}
document.addEventListener("click", (event) => {
  if ((event.target as HTMLElement).closest("[data-close]"))
    (event.target as HTMLElement).closest("dialog")?.close();
});
function ordered() {
  return mode === "inpaint"
    ? [
        { id: `source-${editor.sourceId}` },
        { id: `guide-${editor.sourceId}` },
        ...references,
      ]
    : references;
}
function rebind(previous: { id: string }[]) {
  const guideInstruction = $<HTMLTextAreaElement>("#inpaint-instruction");
  const previousUsers = previous.filter(
    r => !r.id.startsWith("source-") && !r.id.startsWith("guide-"),
  );
  guideInstruction.value = remapEditInstruction(guideInstruction.value, previousUsers, references);
  prompt.value = remapTags(prompt.value, previous, ordered());
  negative.value = remapTags(negative.value, previous, ordered());
  variants.value = variants.value.replace(
    /^([^\n|]*\|)(.*)$/gm,
    (_, label: string, instruction: string) => label + remapTags(instruction, previous, ordered()),
  );
  for (const region of editor.regions)
    region.instruction = remapEditInstruction(region.instruction, previousUsers, references);
  renderRegions();
}
function setMode(value: Mode) {
  const previous = ordered();
  mode = value;
  workspaceView = "editor";
  rebind(previous);
  renderMode();
  renderRefs();
  scheduleRefresh();
}
function renderMode() {
  if (mode !== "generate")
    lastEdit = mode === "edit" ? '[data-mode="edit"]' : expansion() ? "#open-outpaint" : '[data-mode="inpaint"]';
  emptyState.update(mode, !!expansion(), !!references.length, !!references.length || imageHistory.hasImages);
  document
    .querySelectorAll<HTMLElement>("[data-mode]")
    .forEach((element) =>
      element.classList.toggle(
        "active",
        element.dataset.mode === mode &&
          !(
            mode === "inpaint" &&
            $<HTMLInputElement>("#outpaint-enabled").checked
          ),
      ),
    );
  $("#workspace-title").textContent =
    mode === "inpaint"
      ? $<HTMLInputElement>("#outpaint-enabled").checked
        ? "Make space beyond the frame."
        : "A small change. A new direction."
      : mode === "edit"
        ? "Give your images a new story."
        : "Make room for an idea.";
  $("#inpaint-ref-note").hidden = mode !== "inpaint";
  $<HTMLInputElement>("#crop-mask").disabled = !!expansion();
  $<HTMLInputElement>("#crop-padding").disabled = !!expansion();
  $("#outpaint-controls").hidden =
    !$<HTMLInputElement>("#outpaint-enabled").checked;
  $("#open-outpaint").classList.toggle(
    "active",
    mode === "inpaint" && $<HTMLInputElement>("#outpaint-enabled").checked,
  );
  $("#intent-edit").classList.toggle("active", mode !== "generate");
  const editModeLabel = document.querySelector("#edit-mode-label");
  const editModeKbd = document.querySelector("#edit-mode-kbd");
  if (editModeLabel && editModeKbd) {
    if (mode === "inpaint" && $<HTMLInputElement>("#outpaint-enabled").checked) {
      editModeLabel.textContent = "Edit mode: Extend edges";
      editModeKbd.textContent = "Alt+4";
    } else if (mode === "inpaint") {
      editModeLabel.textContent = "Edit mode: Paint an area";
      editModeKbd.textContent = "Alt+3";
    } else {
      editModeLabel.textContent = "Edit mode: Whole image";
      editModeKbd.textContent = "Alt+2";
    }
  }
  $("#prompt-label").textContent = runControls.kind === "variants" ? "Shared prompt (optional)" : "Your prompt";
  document.querySelectorAll<HTMLElement>(".modes .mode").forEach(element =>
    element.setAttribute("aria-pressed", String(element.classList.contains("active"))));
  const hasResults = hasReceivedOutput(viewedJob) || !!runner || hasReceivedOutput(manager.current);
  const showingResults = hasResults && workspaceView === "results";
  $(".workspace").classList.toggle("workspace-showing-results", showingResults);
  $(".workspace").classList.toggle(
    "workspace-editing",
    mode === "inpaint" && !showingResults,
  );
  $(".workspace").classList.toggle("workspace-extending", !!expansion());
  $("#edit-panels").hidden = mode !== "inpaint" || showingResults || !editor.loaded;
  $("#canvas-viewport").hidden =
    mode !== "inpaint" || !editor.loaded || showingResults;
  $("#empty-state").hidden =
    showingResults || (mode === "inpaint" && editor.loaded);
  $("#results").hidden = !showingResults;
  $("#inpaint-guides").hidden = mode !== "inpaint" || showingResults || !editor.loaded;
  const viewEditorBtn = $<HTMLButtonElement>("#view-editor");
  const viewResultsBtn = $<HTMLButtonElement>("#view-results");
  viewEditorBtn.classList.toggle("active", !showingResults);
  viewEditorBtn.setAttribute("aria-pressed", String(!showingResults));
  viewResultsBtn.classList.toggle("active", showingResults);
  viewResultsBtn.setAttribute("aria-pressed", String(showingResults));
  viewResultsBtn.disabled = !hasResults;
  $("#history-current").hidden = !viewedJob || (!runner && !manager.current);
  updateGenerateLabel();
}
function updateGenerateLabel() {
  let label = expansion() ? "Extend canvas" : mode === "generate" ? "Generate image" : "Apply edit";
  if (runControls.kind === "series") label = "Run series";
  else if (runControls.kind === "grid") label = "Run comparison";
  else if (runControls.kind === "variants") label = "Compare prompts";
  if (working) label = "Working…";
  if (submissionGuard.pending) {
    label = "Job unresolved";
    if (manager.polling)
      label = manager.current?.status === "IN_QUEUE" ? "Queued…" : "Generating…";
    if (manager.current?.cancelRequested) label = "Stopping…";
  }
  if (submitting) label = "Submitting…";
  $("#generate").firstChild!.textContent = label + " ";
}
for (const element of document.querySelectorAll<HTMLElement>("[data-mode]"))
  element.addEventListener("click", () => {
    const nextMode = element.dataset.mode as Mode;
    if (nextMode === "inpaint") {
      $<HTMLInputElement>("#outpaint-enabled").checked = false;
      ribbon.selectTab("edit");
    } else if (nextMode === "generate") {
      ribbon.selectTab("generation");
    }
    ribbon.closeDropdowns();
    setMode(nextMode);
  });
$("#intent-edit").addEventListener("click", () => $(lastEdit).click());
$("#technical-request-preview").addEventListener("click", () => $("#request-preview").click());
$("#view-editor").addEventListener("click", () => {
  workspaceView = "editor";
  renderMode();
});
$("#view-results").addEventListener("click", () => {
  workspaceView = "results";
  renderMode();
});
$("#history-browse").addEventListener("click", () => $("#history-open").click());
$("#history-current").addEventListener("click", () => {
  viewedJob = undefined;
  runRenderKey = "";
  if (runner) renderRun(runId);
  else if (manager.current && hasReceivedOutput(manager.current)) showJob(manager.current);
  renderMode();
});
function viewHistoryJob(record: SavedJob) {
  viewedJob = record;
  results.show(record, resultActions());
  workspaceView = "results";
  $("#result-count").textContent = `${record.results?.length || 0} saved results`;
  renderMode();
  $("#results").scrollIntoView({ block: "start" });
}

function promptUses(index: number) {
  const bindings = referenceBindings();
  return referenceUses(prompt.value, bindings, index).length +
    referenceUses(negative.value, bindings, index).length +
    (runControls.kind === "variants" ? referenceUses(variants.value, bindings, index).length : 0);
}
function renderRefs() {
  const offset = mode === "inpaint" ? 2 : 0;
  const totalLoaded = references.length + offset;
  $("#reference-count").textContent = `${totalLoaded} / 10`;
  const slots = 10 - totalLoaded;
  $("#reference-slots").textContent = `${slots} reference slot${slots === 1 ? "" : "s"} available`;
  const stageSub = document.querySelector("#stage-sub");
  if (stageSub) {
    stageSub.textContent = references.length
      ? `Make room for an idea — start with a prompt, reference one of your ${references.length} loaded image${references.length === 1 ? "" : "s"} below, or choose a direction.`
      : "Make room for an idea — start with a prompt, bring a reference below, or choose a direction.";
  }
  const tagHint = document.querySelector("#prompt-tag-hint");
  if (tagHint) {
    const startIdx = offset + 1;
    const endIdx = offset + Math.max(1, references.length);
    tagHint.innerHTML =
      references.length > 1
        ? `Insert an image tag (<code>&lt;image${startIdx}&gt;</code>–<code>&lt;image${endIdx}&gt;</code>) to reference it. Order is preserved in the API request.`
        : `Insert an image tag (<code>&lt;image${startIdx}&gt;</code>) to reference it. Order is preserved in the API request.`;
  }
  const source = references[0];
  $("#whole-source").hidden = mode !== "edit" || !source;
  if (source) {
    const { width, height } = sourceDimensions(source);
    $("#match-source").textContent = `Match source · ${width} × ${height}` +
      (width !== source.width || height !== source.height ? " (adjusted)" : "");
  }
  renderReferences($("#references"), references, offset, {
    insert: (index) => insertAtCaret(prompt, `<image${index + offset + 1}>`),
    move: (index, delta) => {
      const target = index + delta;
      if (
        index < 0 || index >= references.length ||
        target < 0 || target >= references.length ||
        target === index
      ) return;
      const previous = [...ordered()];
      const [moved] = references.splice(index, 1);
      references.splice(target, 0, moved);
      rebind(previous);
      renderRefs();
      scheduleRefresh();
    },
    remove: (index) => {
      const previous = [...ordered()];
      releaseReference(references.splice(index, 1)[0]);
      rebind(previous);
      renderRefs();
      scheduleRefresh();
    },
    source: (index) => loadSource(references[index].blob, references[index].name),
    compress: (index) => compressionDialog(index),
    update: (index, patch) => {
      Object.assign(references[index], patch);
      renderRefs();
      scheduleRefresh();
    },
    helper: (index) =>
      insertAtCaret(
        prompt,
        "\n" +
          roleInstruction(
            references[index].role || "",
            `<image${index + offset + 1}>`,
          ) +
          "\n",
      ),
    uses: index => promptUses(index + offset),
    find: index => {
      const bindings = referenceBindings();
      const areas = runControls.kind === "variants" ? [prompt, negative, variants] : [prompt, negative];
      for (const area of areas) {
        const [range] = referenceUses(area.value, bindings, index + offset);
        if (range) {
          if (area === variants) {
            const dlg = $<HTMLDialogElement>("#variants-dialog");
            if (!dlg.open) dlg.showModal();
          }
          area.focus();
          area.setSelectionRange(range.start, range.end);
          return;
        }
      }
      toast("This reference is not mentioned in the prompts.");
    },
  });
}
async function addFiles(files: File[], useAsSource = false) {
  const loaded: Reference[] = [];
  const checkSlots = (count: number) => {
    const reserved = !useAsSource && mode === "inpaint" ? 2 : 0;
    if (references.length + count + reserved > 10)
      throw new Error(
        "At most ten references, including inpaint source and guide.",
      );
  };
  try {
    checkSlots(files.length);
    for (const file of files) loaded.push(await loadReference(file, file.name));
    checkSlots(loaded.length);
    validateReferences([...references, ...loaded]);
    if (useAsSource) {
      const previous = ordered().slice();
      references.unshift(...loaded);
      rebind(previous);
      setMode("edit");
    } else {
      references.push(...loaded);
      renderRefs();
      scheduleRefresh();
    }
  } catch (error) {
    loaded.forEach(releaseReference);
    throw error;
  }
}
$<HTMLInputElement>("#reference-upload").addEventListener(
  "change",
  async (event) => {
    const input = event.target as HTMLInputElement;
    try {
      await addFiles(Array.from(input.files || []));
    } catch (error) {
      toast(String(error), true);
    } finally {
      input.value = "";
    }
  },
);
const dropZone = $("#drop-zone");
for (const name of ["dragenter", "dragover"])
  dropZone.addEventListener(name, (event) => {
    event.preventDefault();
    dropZone.classList.add("dragging");
  });
for (const name of ["dragleave", "drop"])
  dropZone.addEventListener(name, (event) => {
    event.preventDefault();
    dropZone.classList.remove("dragging");
  });
dropZone.addEventListener("drop", (event) => {
  addFiles(Array.from((event as DragEvent).dataTransfer?.files || [])).catch(
    (error) => toast(String(error), true),
  );
});
document.addEventListener("paste", (event) => {
  if (document.querySelector("dialog[open]")) return;
  const files = Array.from(event.clipboardData?.files || []);
  if (files.length) {
    event.preventDefault();
    receiveWorkspaceFiles(files).catch((error) => toast(String(error), true));
  }
});
async function receiveWorkspaceFiles(files: File[]) {
  if (mode === "inpaint" && !editor.loaded && files.length) {
    const [source, ...additional] = files;
    await loadSource(source, source.name);
    if (additional.length) await addFiles(additional);
  } else await addFiles(files);
}
for (const name of ["dragenter", "dragover"])
  $("#empty-state").addEventListener(name, event => {
    event.preventDefault();
    $("#empty-state").classList.add("dragging");
  });
for (const name of ["dragleave", "drop"])
  $("#empty-state").addEventListener(name, event => {
    event.preventDefault();
    $("#empty-state").classList.remove("dragging");
    if (name !== "drop") return;
    const files = Array.from((event as DragEvent).dataTransfer?.files || []);
    if (mode !== "generate" || !files.length) {
      void receiveWorkspaceFiles(files).catch(error => toast(String(error), true));
      return;
    }
    const body = dialog(files.length === 1 ? files[0].name : `Use ${files.length} dropped images`);
    const choose = (label: string, asSource: boolean) => button(label, async () => {
      await addFiles(files, asSource);
      $<HTMLDialogElement>("#content-dialog").close();
    });
    body.append(choose("Use as reference", false), choose("Edit this image", true));
  });

function compressionDialog(index: number) {
  openReferencePreparation(
    references[index],
    (prepared) => {
      const current = references.findIndex(
        (reference) => reference.id === prepared.id,
      );
      if (current < 0) throw new Error("Reference was removed.");
      releaseReference(references[current]);
      references[current] = {
        ...prepared,
        alias: references[current].alias,
        role: references[current].role,
      };
      renderRefs();
      scheduleRefresh();
    },
    dialog,
  );
}

async function runAutoFitReferences() {
  if (autoFitting || !references.length) return;
  const snapshotRefs = [...references];
  const helper = $("#reference-budget-helper");
  const buttons = [
    $<HTMLButtonElement>("#auto-fit-references"),
    $<HTMLButtonElement>("#validation-auto-fit"),
  ];
  const originalLabels = buttons.map((btn) => btn.textContent || "Auto-fit 10 MB");
  autoFitting = true;
  for (const btn of buttons) {
    btn.disabled = true;
    btn.textContent = "Auto-fitting references…";
  }
  helper.setAttribute("aria-busy", "true");
  try {
    const rawBase = rawInput();
    let guideRefs: Reference[] = [];
    let instructionPrefix = "";
    if (mode === "inpaint" && editor.loaded) {
      try {
        const padding = Number($<HTMLInputElement>("#crop-padding").value),
          feather = Number($<HTMLInputElement>("#mask-feather").value);
        const crop = $<HTMLInputElement>("#crop-mask").checked && !expansion();
        const value = await preparationCache.get(editor, {
          width: rawBase.width,
          height: rawBase.height,
          crop,
          padding,
          feather,
          expansion: expansion(),
        });
        guideRefs = value.references;
        instructionPrefix = `${$<HTMLTextAreaElement>("#inpaint-instruction").value}\n${regionInstructions(editor, !!expansion())}\nRequested edit: `;
      } catch {
        /* Fall back to user references if inpaint guides cannot be prepared. */
      }
    }
    const bindings = referenceBindings();
    const shared = rawBase.prompt.trim();
    const comparingPrompts = runControls.kind === "variants";
    let compiledNegative = rawBase.negative_prompt;
    if (compiledNegative !== undefined) {
      try {
        compiledNegative = compilePrompt(compiledNegative, bindings);
      } catch {
        /* Keep raw negative prompt when measuring payload size. */
      }
    }
    const variantPrompts: string[] = [];
    if (comparingPrompts) {
      for (const line of variants.value
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)) {
        const divider = line.indexOf("|");
        if (divider < 0) continue;
        const instruction = line.slice(divider + 1).trim();
        if (!instruction) continue;
        const combined =
          instructionPrefix + (shared ? shared + "\n\n" : "") + instruction;
        try {
          variantPrompts.push(compilePrompt(combined, bindings));
        } catch {
          variantPrompts.push(combined);
        }
      }
    }
    let basePrompt: string;
    if (comparingPrompts) {
      basePrompt = "Prompt comparison";
    } else {
      try {
        basePrompt = compilePrompt(instructionPrefix + rawBase.prompt, bindings);
      } catch {
        basePrompt = rawBase.prompt;
      }
    }
    const encoder = new TextEncoder();
    const serializeBytes = (input: Input) =>
      encoder.encode(
        json({
          input: {
            ...input,
            seed: /^-?\d+$/.test(input.seed)
              ? new LosslessNumber(BigInt(input.seed).toString())
              : input.seed,
          },
        }),
      ).length;
    const measureBytes = (candidateUserRefs: Reference[]) => {
      const allImages = [...guideRefs, ...candidateUserRefs].map(
        (r) => r.base64,
      );
      if (comparingPrompts && variantPrompts.length) {
        const seed = rawBase.seed === "-1" ? "0" : rawBase.seed;
        return Math.max(
          ...variantPrompts.map((variantPrompt) =>
            serializeBytes({
              ...rawBase,
              prompt: variantPrompt,
              negative_prompt: compiledNegative,
              seed,
              num_images: 1,
              images: allImages,
            }),
          ),
        );
      }
      return serializeBytes({
        ...rawBase,
        prompt: basePrompt,
        negative_prompt: compiledNegative,
        images: allImages,
      });
    };
    const result = await autoFitReferences(snapshotRefs, {
      outputResolution: settings.read().output_resolution,
      targetBytes: MAX_REQUEST_BYTES,
      measureBytes,
    });
    const mutated =
      references.length !== snapshotRefs.length ||
      references.some((r, i) => r !== snapshotRefs[i]);
    if (mutated) {
      result.references.forEach((candidate, i) => {
        if (candidate !== snapshotRefs[i]) releaseReference(candidate);
      });
      toast("References changed while auto-fitting; no changes were applied.");
      return;
    }
    for (let i = 0; i < references.length; i++) {
      if (result.references[i] !== references[i]) {
        const live = references[i];
        const next = {
          ...result.references[i],
          alias: live.alias,
          role: live.role,
        };
        releaseReference(live);
        references[i] = next;
      }
    }
    renderRefs();
    scheduleRefresh();
    if (result.fitted && result.changedCount > 0) {
      toast(
        `Auto-fit complete: ${bytesLabel(result.beforeBytes)} → ${bytesLabel(result.afterBytes)} (${result.changedCount} of ${references.length} references updated).`,
      );
    } else if (!result.fitted && result.changedCount > 0) {
      toast(
        `Reduced payload from ${bytesLabel(result.beforeBytes)} to ${bytesLabel(result.afterBytes)} (${result.changedCount} updated), but request still exceeds 10 MB.`,
        true,
      );
    } else {
      toast(
        result.fitted
          ? "Request is already within 10 MB."
          : "Could not reduce references further; remove a reference or shorten the prompt.",
        !result.fitted,
      );
    }
  } catch (error) {
    toast(error instanceof Error ? error.message : String(error), true);
  } finally {
    autoFitting = false;
    buttons.forEach((btn, i) => {
      btn.disabled = false;
      btn.textContent = originalLabels[i];
    });
    helper.removeAttribute("aria-busy");
    scheduleRefresh();
  }
}
$("#auto-fit-references").addEventListener("click", () => {
  void runAutoFitReferences();
});
$("#validation-auto-fit").addEventListener("click", () => {
  void runAutoFitReferences();
});

function rawInput(): Input {
  const input: Input = { ...settings.read(), prompt: prompt.value, images: [] };
  if (input.true_cfg_scale > 1) input.negative_prompt = negative.value;
  return input;
}
function sourceDimensions(source: Reference) {
  const scale = Math.min(1, 4096 / source.width, 4096 / source.height,
    Math.sqrt(4_500_000 / (source.width * source.height)));
  const snap = (size: number) => Math.max(256, Math.round(size * scale / 32) * 32);
  let width = snap(source.width), height = snap(source.height);
  if (width * height > 4_500_000) {
    if (width >= height) width = Math.floor(4_500_000 / height / 32) * 32;
    else height = Math.floor(4_500_000 / width / 32) * 32;
  }
  return { width, height };
}
$("#match-source").addEventListener("click", () => {
  const source = references[0];
  if (mode !== "edit" || !source) return;
  settings.write({ ...rawInput(), ...sourceDimensions(source) });
  scheduleRefresh();
});
function setReusedInpaint(edit?: ReusedInpaint) {
  reusedInpaint = edit && references.length >= 2
    ? { edit, guides: [references[0].blob, references[1].blob] }
    : undefined;
}
function matchingReusedInpaint({ width, height }: Pick<Input, "width" | "height">) {
  if (mode !== "edit" || !reusedInpaint) return;
  const { edit, guides } = reusedInpaint;
  const transform = edit.snapshot.transform;
  if (width === transform.width && height === transform.height &&
      guides.every((blob, index) => references[index]?.blob === blob)) return edit;
}
function renderSubmissionGuard() {
  renderActivity();
  submissionNotice.replaceChildren();
  const pending = submissionGuard.pending;
  const needsSeries = seriesBlocked();
  submissionNotice.hidden = (!pending && !needsSeries && !acceptedSeriesJob()) || working;
  if (working) return;
  if (needsSeries && (unconfirmedSeriesCells().length || !pending?.id)) {
    submissionNotice.append(node("span", "",
      "Resolve the unconfirmed request in Saved series or the current series before generating again."));
    return;
  }
  if (!pending && acceptedSeriesJob()) {
    submissionNotice.append(node("span", "", "Check the accepted series job before generating again."));
    return;
  }
  if (!pending) return;
  if (pending.id)
    submissionNotice.append(
      node(
        "span",
        "",
        "A remote job is unresolved. Resume its status or cancel it before generating again.",
      ),
    );
  else
    submissionNotice.append(
      node(
        "span",
        "",
        "The submission response was lost. Check your RunPod endpoint for a running job before starting another request.",
      ),
      button(
        "I checked RunPod; allow a new request",
        () => {
          return submissionGuard.acknowledgeSubmission().then(scheduleRefresh);
        },
        "text-button",
      ),
    );
}
function scheduleRefresh() {
  version++;
  ready = undefined;
  $<HTMLButtonElement>("#generate").disabled = true;
  drafts?.queue();
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refresh().catch((error) => toast(String(error), true));
  }, 250);
}
async function refresh() {
  renderMode();
  renderSubmissionGuard();
  syncGPUInputs(profile, workerOffload(), profileManual);
  const configured = modelProfiles[connections.model];
  $("#gpu-profile-note").textContent = profileDescription(profile, profileManual,
    configured?.endpointId === endpoint ? configured : undefined);
  for (const item of document.querySelectorAll<HTMLElement>(
    "[data-reference-uses]",
  )) {
    const index = ordered().findIndex(r => r.id === item.dataset.referenceUses);
    const uses = promptUses(index);
    item.textContent = `${uses} prompt uses`;
    const dims = item.closest(".ref-meta")?.querySelector<HTMLElement>(".ref-dims");
    if (dims?.dataset.refBaseTitle) {
      dims.title = `${dims.dataset.refBaseTitle} · ${uses} prompt uses`;
    }
  }
  const requestVersion = version,
    raw = rawInput();
  $("#prompt-length").textContent =
    `${[...raw.prompt].length.toLocaleString()} / 20,000`;
  let actualRefs = [...references],
    inpaint: PreparedInpaint["snapshot"] | undefined;
  let failure = "";
  let instructionPrefix = "";
  const comparingPrompts = runControls.kind === "variants";
  const savedEdit = matchingReusedInpaint(raw);
  reusedInpaintNotice.hidden = !reusedInpaint || mode !== "edit";
  if (!reusedInpaintNotice.hidden) {
    reusedInpaintNotice.textContent = savedEdit
      ? "Generation will apply the saved mask and placement." +
        (endpoint && savedEdit.endpoint !== endpoint
          ? ` This request uses ${endpoint}. The saved edit used ${savedEdit.endpoint}.` : "")
      : "The saved mask needs the original first two references and canvas dimensions. Generation will return a raw image.";
  }
  inpaint = savedEdit?.snapshot;
  if (mode === "inpaint") {
    try {
      if (!editor.loaded)
        throw new Error("Load a source and paint the area to edit.");
      const padding = Number($<HTMLInputElement>("#crop-padding").value),
        feather = Number($<HTMLInputElement>("#mask-feather").value);
      if (
        !Number.isFinite(padding) ||
        padding < 0 ||
        padding > 2048 ||
        !Number.isFinite(feather) ||
        feather < 0 ||
        feather > 100
      )
        throw new Error("Context must be 0–2048 px; feather must be 0–100 px.");
      if (
        raw.width < 256 ||
        raw.height < 256 ||
        raw.width > 4096 ||
        raw.height > 4096 ||
        raw.width * raw.height > 4_500_000
      )
        throw new Error("Set legal output dimensions before preparing guides.");
      const crop = $<HTMLInputElement>("#crop-mask").checked && !expansion();
      renderOutpaintPreview();
      const value = await preparationCache.get(editor, {
        width: raw.width,
        height: raw.height,
        crop,
        padding,
        feather,
        expansion: expansion(),
      });
      actualRefs = [...value.references, ...references];
      inpaint = value.snapshot;
      instructionPrefix = `${$<HTMLTextAreaElement>("#inpaint-instruction").value}\n${regionInstructions(editor, !!expansion())}\nRequested edit: `;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
  }
  if (requestVersion !== version) return;
  renderGuides(
    $("#inpaint-guides"),
    mode === "inpaint" && inpaint ? actualRefs.slice(0, 2) : [],
    (index) => insertAtCaret(prompt, `<image${index + 1}>`),
    index => {
      const reference = actualRefs[index];
      const body = dialog(index ? "Edit-area guide" : "Prepared source image");
      const image = node("img", "guide-inspector");
      const url = URL.createObjectURL(reference.blob);
      image.src = url;
      image.alt = reference.name;
      body.append(image);
      $("#content-dialog").addEventListener("close", () => URL.revokeObjectURL(url), { once: true });
    },
  );
  raw.images = actualRefs.map((reference) => reference.base64);
  const bindings = referenceBindings();
  const shared = raw.prompt.trim();
  const compileVariant = (instruction: string) => {
    const compiled = compilePrompt(instructionPrefix + (shared ? shared + "\n\n" : "") + instruction, bindings);
    validateTags(compiled, actualRefs.length);
    return compiled;
  };
  try {
    raw.prompt = comparingPrompts ? "Prompt comparison" : compilePrompt(instructionPrefix + raw.prompt, bindings);
    if (raw.negative_prompt !== undefined)
      raw.negative_prompt = compilePrompt(
        raw.negative_prompt,
        bindings,
      );
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
  }
  const body = json({
    input: {
      ...raw,
      seed: /^-?\d+$/.test(raw.seed) ? new LosslessNumber(BigInt(raw.seed).toString()) : raw.seed,
    },
  });
  const showPayload = (bytes: number) => {
    $<HTMLMeterElement>("#payload-meter").value = bytes;
    const mbText = `${(bytes / 1_000_000).toFixed(2)} / 10 MB`;
    $("#payload-value").textContent = mbText;
    const tier = Math.max(raw.width, raw.height) <= 512 ? "Draft" : Math.max(raw.width, raw.height) <= 1024 ? "1K" : "2K";
    $("#inline-payload").textContent = `${mbText} · ${raw.output_format.toUpperCase()} ${tier}`;
    $("#inline-payload").title = `${bytes.toLocaleString()} serialized request bytes`;
    const vramPayload = document.querySelector(".vram-payload-chip");
    if (vramPayload) vramPayload.textContent = `Payload: ${mbText}`;
    $("#payload-message").textContent =
      `${bytes.toLocaleString()} bytes · ${Math.max(0, MAX_REQUEST_BYTES - bytes).toLocaleString()} remaining. Includes guides and base64.`;
    const showAutoFit =
      references.length > 0 && (bytes > AUTO_FIT_THRESHOLD_BYTES || autoFitting);
    $("#reference-budget-helper").hidden = !showAutoFit;
    $("#validation-actions").hidden = !showAutoFit;
    if (bytes > MAX_REQUEST_BYTES) {
      $("#reference-budget-status").textContent =
        `Request is ${bytesLabel(bytes)} (exceeds 10.00 MB cap).`;
    } else if (bytes > AUTO_FIT_THRESHOLD_BYTES) {
      $("#reference-budget-status").textContent =
        `Request is ${bytesLabel(bytes)} / 10.00 MB (approaching cap).`;
    }
  };
  showPayload(new TextEncoder().encode(body).length);
  try {
    const preview = normalizeInput({
      ...raw,
      prompt: raw.prompt.trim() ? raw.prompt : "Preview",
    });
    renderEstimates(preview, actualRefs, profile, settings.separateJobs());
    runControls.describe(preview, raw.negative_prompt || "", settings.separateJobs(), compileVariant);
  } catch {
    $("#memory-estimate").textContent =
      "Complete valid generation settings to estimate memory.";
    const vramBadge = document.querySelector("#vram-tab-badge");
    if (vramBadge) vramBadge.textContent = `— / ${profile.gpuGiB} GiB`;
  }
  try {
    if (failure) throw new Error(failure);
    if (mode === "edit" && !references.length)
      throw new Error("Add at least one reference for image editing.");
    if (
      !comparingPrompts && !prompt.value.trim() &&
      !(
        mode === "inpaint" &&
        (expansion() ||
          editor.regions.some((r) => r.enabled && r.instruction.trim()))
      )
    )
      throw new Error(
        mode === "inpaint"
          ? "Describe the change to make."
          : "Add a prompt to get started.",
      );
    validateReferences(actualRefs);
    validateTags(raw.prompt, actualRefs.length);
    if (raw.true_cfg_scale > 1) validateTags(negative.value, actualRefs.length);
    ready = { ...prepare(raw), inpaint, compileVariant };
    const runPlan = runControls.describe(
      ready.input,
      runControls.kind === "grid" || raw.true_cfg_scale > 1
        ? compilePrompt(negative.value, referenceBindings())
        : "",
      settings.separateJobs(),
      compileVariant,
    );
    if (runPlan) {
      if (comparingPrompts) showPayload(Math.max(...runPlan.requests.map(request => request.bytes)));
      const summary = estimatePlan(runPlan, actualRefs, profile);
      renderEstimates(summary.worst.input, actualRefs, profile, false);
      $("#memory-estimate").prepend(
        node(
          "p",
          "notice",
          "Most demanding planned request · worker decides the actual route",
        ),
      );
      $("#run-summary").textContent +=
        ` Maximum predicted buffered peak ${(summary.worst.peak / 1024 ** 3).toFixed(2)} GiB. Within each request: ${summary.routes.join("; ")}.`;
    }
    $("#validation").textContent = "";
    $<HTMLButtonElement>("#generate").disabled =
      working || !!submissionGuard.pending || seriesBlocked() || !!acceptedSeriesJob();
  } catch (error) {
    ready = undefined;
    $("#validation").textContent =
      error instanceof Error ? error.message : String(error);
  }
}
prompt.addEventListener("input", scheduleRefresh);
negative.addEventListener("input", scheduleRefresh);
$("#negative-enable").addEventListener("click", () => {
  settings.enableNegative();
  negative.focus();
});
const mentions = bindMentions(
  [prompt, negative],
  $("#tag-suggestions"),
  referenceBindings,
);
$("#insert-tag").addEventListener("click", () => mentions.open());
$("#prompt-presets-open").addEventListener("click", () =>
  openPromptPresetsDialog({
    openDialog: dialog,
    closeDialog: () => $<HTMLDialogElement>("#content-dialog").close(),
    prompt,
    onApplied: scheduleRefresh,
    onEnableTransparent: () => settings.setTransparent(true),
  }),
);
for (const id of [
  "crop-mask",
  "crop-padding",
  "mask-feather",
  "inpaint-instruction",
  "outpaint-enabled",
  "extend-left",
  "extend-right",
  "extend-top",
  "extend-bottom",
  "extend-seam",
])
  $("#" + id).addEventListener("input", () => {
    if (
      id === "outpaint-enabled" &&
      $<HTMLInputElement>("#outpaint-enabled").checked &&
      mode !== "inpaint"
    ) {
      ribbon.selectTab("edit");
      setMode("inpaint");
      return;
    }
    renderMode();
    scheduleRefresh();
  });
for (const element of document.querySelectorAll<HTMLElement>("[data-example]"))
  element.addEventListener("click", () => {
    prompt.value = element.dataset.example!;
    if (element.dataset.exampleTransparent === "true") {
      settings.setTransparent(true);
    }
    scheduleRefresh();
    prompt.focus();
  });
$("#reset-settings").addEventListener("click", () => settings.reset());

function selectTool(tool: Tool) {
  if (editor.drawing) return;
  editor.tool = tool;
  document
    .querySelectorAll<HTMLElement>("[data-tool]")
    .forEach((item) => {
      const active = item.dataset.tool === tool;
      item.classList.toggle("active", active);
      item.setAttribute("aria-pressed", String(active));
    });
  editor.updateCursor();
}
for (const element of document.querySelectorAll<HTMLElement>("[data-tool]"))
  element.addEventListener("click", () => selectTool(element.dataset.tool as Tool));
$<HTMLInputElement>("#brush-size").addEventListener("input", (event) => {
  editor.brushSize = Number((event.target as HTMLInputElement).value);
  $("#brush-output").textContent = String(editor.brushSize);
  editor.updateCursor();
});
$("#canvas-viewport").addEventListener("editorzoom", event => {
  const select = $<HTMLSelectElement>("#canvas-zoom");
  select.querySelector("[data-custom-zoom]")?.remove();
  const value = String((event as CustomEvent<number>).detail);
  if (![...select.options].some(option => option.value === value)) {
    const option = node("option", "", `${Math.round(Number(value) * 100)}%`);
    option.value = value;
    option.dataset.customZoom = "true";
    select.append(option);
  }
  select.value = value;
});
$<HTMLSelectElement>("#canvas-zoom").addEventListener("change", (event) =>
  editor.setZoom(Number((event.target as HTMLSelectElement).value)),
);
for (const action of ["undo", "redo", "clear", "invert"] as const)
  $(`#mask-${action}`).addEventListener("click", () => editor[action]());
bindShortcuts({
  editor,
  selectTool,
  selectMode: index => {
    const selectors = ['[data-mode="generate"]', '[data-mode="edit"]', '[data-mode="inpaint"]', '#open-outpaint'];
    $(selectors[index]).click();
  },
  resizeBrush: delta => {
    const size = $<HTMLInputElement>("#brush-size");
    size.value = String(Math.max(2, Math.min(500, editor.brushSize + delta)));
    size.dispatchEvent(new Event("input", { bubbles: true }));
  },
  generate: async () => {
    if (working || submitting || submissionGuard.pending || seriesBlocked() || acceptedSeriesJob()) return;
    // Commit region instruction change handlers before compiling the request.
    (document.activeElement as HTMLElement | null)?.blur();
    clearTimeout(refreshTimer);
    await refresh();
    $<HTMLButtonElement>("#generate").click();
  },
});
async function loadSource(blob: Blob, name = "Source", paintOnly = false) {
  const selection = editor.beginSourceLoad();
  const reference = await loadReference(blob, name);
  try {
    const previous = ordered();
    if (!await editor.load(reference.blob, undefined, selection)) return;
    if (paintOnly) $<HTMLInputElement>("#outpaint-enabled").checked = false;
    $<HTMLSelectElement>("#canvas-zoom").value = "1";
    rebind(previous);
    setMode("inpaint");
  } finally {
    releaseReference(reference);
  }
}
async function chooseSource() {
  const body = dialog("Choose an edit source");
  const grid = node("div", "source-picker");
  body.append(grid);
  const urls: string[] = [];
  const entries = [
    ...references.map(ref => ({ blob: ref.blob, name: ref.alias || ref.name })),
    ...await imageHistory.sources(),
  ];
  if (!grid.isConnected || !$("#content-dialog").hasAttribute("open")) return;
  for (const entry of entries) {
    const pick = button(entry.name, async () => {
      await loadSource(entry.blob, entry.name);
      $<HTMLDialogElement>("#content-dialog").close();
    });
    const image = node("img");
    image.alt = "";
    image.loading = "lazy";
    image.src = URL.createObjectURL(entry.blob);
    urls.push(image.src);
    pick.prepend(image);
    grid.append(pick);
  }
  grid.before(node("p", "subtle", "References and recent results"));
  $<HTMLDialogElement>("#content-dialog").addEventListener("close", () => {
    urls.forEach(url => URL.revokeObjectURL(url));
  }, { once: true });
}
$<HTMLInputElement>("#source-upload").addEventListener(
  "change",
  async (event) => {
    const input = event.target as HTMLInputElement;
    try {
      if (input.files?.[0]) await loadSource(input.files[0]);
    } catch (error) {
      toast(String(error), true);
    } finally {
      input.value = "";
    }
  },
);
$<HTMLInputElement>("#mask-upload").addEventListener(
  "change",
  async (event) => {
    const input = event.target as HTMLInputElement;
    try {
      if (input.files?.[0]) await editor.importMask(input.files[0]);
    } catch (error) {
      toast(String(error), true);
    } finally {
      input.value = "";
    }
  },
);
$("#mask-export").addEventListener("click", () => {
  if (editor.loaded)
    editor
      .exportMask()
      .then((blob) => download(blob, "edit-mask.png"))
      .catch((error) => toast(String(error), true));
});

function client() {
  return connections.client();
}
function hasConnection() {
  return connections.connected;
}
const refreshConnection = bindConnection({
  connections,
  connect: (model, id, key) => {
    if (endpoint && profileManual) saveProfile(endpoint, profile);
    connections.connect(model, id, key);
    endpoint = connections.current.endpoint;
    profile = endpointProfile();
    settings.setTurbo(model === "turbo");
    runControls.setTurbo(model === "turbo");
  },
  change: () => {
    syncTechnicalsBar();
    scheduleRefresh();
  },
});

bindGPUConfig({
  endpoint: () => endpoint,
  profile: () => profile,
  workerOffload,
  setProfile: (value) => {
    profile = value;
    profileManual = true;
  },
  resetProfile: () => {
    profile = endpointProfile(true);
    return profile;
  },
  change: () => {
    syncTechnicalsBar();
    scheduleRefresh();
  },
});
bindEstimatorControls(scheduleRefresh);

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
    (cell.status === "running" || cell.status === "unavailable" || cell.status === 'recoverable') && cell.job)?.job;
}
function seriesBlocked() {
  return !!unconfirmedSeriesCells().length ||
    seriesRecords.some(record => record.value.id !== seriesJournal?.id && unresolvedCells(record.value).length > 0);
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
    const { id, title, count, started, state, cells } = record.value;
    const unresolved = unresolvedCells(record.value).length > 0;
    const accepted = Object.values(cells).some(cell => cell.status === "running" && cell.job);
    const row = node("article", "history-item");
    row.append(node("strong", "", title),
      node("span", "subtle", `${count} images · ${new Date(started).toLocaleString()} · ${unresolved ? "submission unconfirmed" : state}`),
      button("Reopen series", () => reopenSeries(id), "text-button"));
    if (!unresolved && !accepted && state !== "running" && state !== "stopping")
      row.append(button("Remove saved series", async () => {
        if (!window.confirm("Remove this series record? Individual jobs and images will stay in history.")) return;
        await discardSeries(id);
        if (seriesJournal?.id === id && !working) {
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
    if (created.state !== 'running')
      throw new Error('Series stopped before submission. Unsent images were not submitted.');
    if (request.cells.some(cell => {
      const current = created.cells.get(cell.id)!;
      return current.status !== 'running' || !!current.job || !!current.result;
    }) || [...created.cells.values()].some(cell => ['unavailable', 'recoverable', 'unknown'].includes(cell.status) ||
        (cell.status === 'running' && !!cell.job)))
      throw new Error('Saved results changed before submission. Recovered images were kept; unsent images were not submitted.');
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
async function reopenSeries(id: string) {
  if (working) {
    toast("Finish current polling before opening a saved series.");
    return;
  }
  working = true;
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
    viewedJob = undefined;
    workspaceView = "results";
    const reconciliation = new Map([...opened.cells.values()]
      .filter(cell => cell.status === "running" && cell.job && finishedJob(cell.job))
      .map(cell => [cell.job!.id, cell.job!]));
    for (const job of reconciliation.values()) {
      submissionGuard.completed(job.endpoint, job.runpodId);
      opened.reconcile(job);
    }
    await restored.journal.save(opened);
  } finally {
    working = false;
    if (runner) renderRun(runId);
    scheduleRefresh();
  }
}
function linkUnconfirmed(cells: [string, CellResult][], job: SavedJob) {
  const current = runner!;
  if (!current.jobs.some(item => item.id === job.id)) current.jobs.push(job);
  for (const [id, previous] of cells) {
    const next: CellResult = { ...previous, status: 'running', job, accepted: acceptedJob(job), attempts: attemptsFor(previous) };
    current.cells.set(id, { ...next, attempts: attemptsFor(next) });
  }
}
async function continueSeries(retry: boolean) {
  if (!runner || !seriesJournal || working || seriesBlocked() ||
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
  if ([...current.cells.values()].some(cell => ['running', 'unavailable', 'recoverable', 'unknown'].includes(cell.status))) return;
  if (submissionGuard.pending) return;
  const requests = remainingRequests(current.plan, cell => {
    const state = current.cells.get(cell.id)!.status;
    if (current.cells.get(cell.id)!.result) return false;
    return retry ? state === "failed" || state === "cancelled" : state === "pending" || state === "omitted";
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
  working = true;
  viewedJob = undefined;
  scheduleRefresh();
  try {
    await current.start(requests);
    await journal.save(current);
  } finally {
    seriesTransport = undefined;
    working = false;
    await refreshSavedSeries().catch(() => toast("Saved series could not be listed.", true));
    renderRun(runId);
    scheduleRefresh();
  }
}
for (const [id, retry] of [["#series-continue", false], ["#series-retry", true]] as const) {
  $(id).addEventListener("click", () => {
    void continueSeries(retry).catch(error => toast(String(error), true));
  });
}
$("#series-reconcile").addEventListener("click", () => {
  const job = acceptedSeriesJob();
  if (!working && job) void resume(job);
});
$("#series-verify").addEventListener("click", () => {
  if (!working) verifyUnknownSeries();
});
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
    if (!current || !journal || current !== runner || working) return;
    if (id !== undefined && !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Enter a valid RunPod job ID.");
    const pending = submissionGuard.pending;
    if (pending && (pending.seriesId !== journal.id || (pending.id && pending.id !== id)))
      throw new Error("Resolve the active RunPod job before changing this series.");
    working = true;
    let job: SavedJob | undefined;
    const { state, error: previousError } = current;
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
      current.state = state;
      current.error = previousError;
      uncertain.forEach(([key, cell]) => {
        journal.checkedUnknown.delete(key);
        current.cells.set(key, cell);
      });
      if (job) current.jobs.splice(current.jobs.indexOf(job), 1);
      throw error;
    } finally {
      working = false;
      renderRun(runId);
      scheduleRefresh();
    }
    await refreshSavedSeries().catch(() => toast("Saved series could not be listed.", true));
    if (job) await resume(job);
  }
}

$("#generate").addEventListener("click", async () => {
  if (!ready || working || submissionGuard.pending || seriesBlocked() || acceptedSeriesJob()) return;
  if (!hasConnection()) {
    refreshConnection();
    $<HTMLDialogElement>("#connection-dialog").showModal();
    return;
  }
  const frozen = ready,
    transport = client(),
    frozenEndpoint = endpoint,
    model = connections.model;
  viewedJob = undefined;
  working = true;
  submittedDraft = draftSignature();
  $<HTMLButtonElement>("#generate").disabled = true;
  try {
    const plan = submissionPlan(frozen.input, frozen.compileVariant);
    if (plan) {
      const journal = new SeriesCheckpoint(uid(), frozenEndpoint, model, frozen.inpaint);
      seriesTransport = transport;
      const started = runner = createSeriesRunner(plan, journal);
      await started.start();
      await journal.save(started);
    } else {
      runner = undefined;
      seriesJournal = undefined;
      $("#run-status").hidden = true;
      $("#job-status").textContent = "Submitting to RunPod…";
      await submitJob(transport, frozenEndpoint, frozen, frozen.inpaint, model);
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError")
      toast("Polling stopped. The remote job may still be running.");
    else
      toast(
        `${error instanceof Error ? error.message : String(error)}${manager.current ? " You can resume by job ID." : " Submission may have reached RunPod. Check your endpoint before submitting again."}`,
        true,
      );
  } finally {
    submittedDraft = undefined;
    seriesTransport = undefined;
    working = false;
    void refreshSavedSeries().then(scheduleRefresh).catch(() => toast("Saved series could not be listed.", true));
    scheduleRefresh();
    if (manager.current) showJob(manager.current);
    if (runner) renderRun(runId);
  }
});
function showJob(record: SavedJob) {
  imageHistory.remember(record);
  if (submitting && submittedDraft) {
    const signature = submittedDraft;
    submittedDraft = undefined;
    void drafts?.submitted(signature).catch(() => toast("The submitted draft could not be cleared from browser storage.", true));
  }
  submitting = false;
  if (runner?.active) runner.known(record);
  else runner?.reconcile(record);
  const messages: Record<string, string> = {
    IN_QUEUE: "Queued — waiting for a worker",
    IN_PROGRESS: "Generating on RunPod",
    COMPLETED: "Completed",
    WORKER_ERROR: "Worker returned an error",
  };
  $("#job-status").textContent =
    `${record.pendingResults?.length && !record.protocolError ? 'Received images need decoding' : messages[record.status] || record.status} · ${record.runpodId}${record.error ? ` · ${record.error}` : ""}${record.warning ? ` · ${record.warning}` : ""}`;
  renderActivity();
  if (hasReceivedOutput(record) && !viewedJob && !runner) {
    const firstPresentation = displayedJob !== record.id;
    displayedJob = record.id;
    results.show(record, resultActions());
    $("#result-count").textContent =
      `${record.results?.length || 0} result${record.results?.length === 1 ? "" : "s"}`;
    workspaceView = "results";
    renderMode();
    if (firstPresentation) $("#results").scrollIntoView({ block: "start" });
    void refreshProjectsDropdown();
  }
}
async function resume(record: SavedJob, refresh = false) {
  const pending = submissionGuard.pending;
  if (
    pending?.id &&
    (pending.id !== record.runpodId || pending.endpoint !== record.endpoint)
    || (pending?.seriesId && !pending.id &&
      (pending.seriesId !== seriesJournal?.id || !runner?.jobs.some(job => job.id === record.id)))
  ) {
    toast(
      "Resolve the current RunPod job before resuming a different one.",
      true,
    );
    return;
  }
  if (working) {
    toast("Stop current polling before resuming another job.");
    return;
  }
  working = true;
  scheduleRefresh();
  try {
    await initialized;
    let saved: SavedJob | undefined;
    try { saved = await getJob(record.id); }
    catch { toast("Browser history could not be read. Checking the remote job.", true); }
    saved = await restoreSeriesJobMetadata(record.endpoint, record.runpodId, saved ?? record, pending?.seriesId);
    if (!refresh && saved?.results?.length && !saved.protocolError && !saved.decodeFailures && saved.results.length >= saved.input.num_images &&
        !(saved.inpaint && saved.results.some(image => !image.composite))) {
      if (saved.storageError || record.storageError) {
        saved.storageError = false;
        saved.storageQuotaExceeded = false;
        saved.storageErrorMessage = undefined;
        try { await put("jobs", saved); }
        catch (error) {
          const info = await describeStorageError(
            error,
            "job",
            "Browser history could not be saved (storage full or unavailable). Download your result.",
          );
          saved.storageError = true;
          saved.storageQuotaExceeded = info.quotaExceeded;
          saved.storageErrorMessage = info.message;
          await markJobStorageError(saved).catch(() => {});
          if (manager.current?.id === saved.id) {
            manager.current = saved;
            showJob(saved);
          } else if (record.id === saved.id) {
            record.storageError = true;
            record.storageQuotaExceeded = info.quotaExceeded;
            record.storageErrorMessage = info.message;
          }
          toast(info.message, true);
          return;
        }
      }
      await submissionGuard.finishSubmission(saved.endpoint, saved.runpodId);
      if (manager.current?.id === saved.id) {
        manager.current = saved;
        showJob(saved);
      }
      if (runner?.jobs.some(job => job.id === saved.id)) runner.reconcile(saved);
      else viewHistoryJob(saved);
      return;
    }
    // An in-memory job can have newer status or cancellation state.
    const current = manager.current?.id === record.id ? manager.current : undefined;
    record = current && hasKnownRequest(current) ? current : saved ?? current ?? record;
    let transport: RunpodClient;
    try {
      transport = connections.client(record.endpoint);
    } catch {
      refreshConnection(record.endpoint);
      $<HTMLDialogElement>("#connection-dialog").showModal();
      toast("Connect to this job’s endpoint, then resume.");
      return;
    }
    if (pending && !pending.id && !pending.seriesId) {
      const candidate = await transport.status(record.runpodId);
      if (candidate.id !== record.runpodId || !["IN_QUEUE", "IN_PROGRESS", "COMPLETED", "FAILED", "CANCELLED", "TIMED_OUT"].includes(candidate.status))
        throw new Error("RunPod did not confirm this job ID. Check the endpoint and try again.");
    }
    viewedJob = undefined;
    if (runner && !runner.jobs.some(job => job.id === record.id)) {
      runner = undefined;
      seriesJournal = undefined;
      $("#run-status").hidden = true;
    }
    await manager.follow(transport, record, refresh ? 'remote' : record.pendingResults?.length ? 'local' : 'resume');
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError"))
      toast(String(error), true);
  } finally {
    working = false;
    if (runner) renderRun(runId);
    else if (manager.current) showJob(manager.current);
    await refreshSavedSeries().catch(() => toast("Saved series could not be listed.", true));
    scheduleRefresh();
  }
}

async function replaceInput(input: Input, savedEdit?: ReusedInpaint) {
  const loaded: Reference[] = [];
  try {
    for (const [index, image] of input.images.entries())
      loaded.push(await fromBase64(image, `Reference ${index + 1}`));
    validateReferences(loaded);
  } catch (error) {
    loaded.forEach(releaseReference);
    throw error;
  }
  references.forEach(releaseReference);
  references = loaded;
  editor.unload();
  $<HTMLInputElement>("#outpaint-enabled").checked = false;
  mode = loaded.length ? "edit" : "generate";
  setReusedInpaint(savedEdit);
  runControls.normal();
  settings.write(input);
  prompt.value = input.prompt;
  negative.value = input.negative_prompt || "";
  renderMode();
  renderRefs();
  scheduleRefresh();
}
async function reuse(record: SavedJob, seed?: string) {
  await replaceInput(
    { ...record.input, ...(seed ? { seed, num_images: 1 } : {}) },
    record.inpaint ? { snapshot: record.inpaint, endpoint: record.endpoint } : undefined,
  );
  toast("Request settings and references restored.");
}
$("#import-request").addEventListener("click", () =>
  $<HTMLInputElement>("#json-upload").click(),
);
$<HTMLInputElement>("#json-upload").addEventListener(
  "change",
  async (event) => {
    const fileInput = event.target as HTMLInputElement;
    try {
      const file = fileInput.files?.[0];
      if (!file) return;
      if (file.size > MAX_REQUEST_BYTES)
        throw new Error("Imported JSON exceeds 10 MB.");
      const parsed = parseJson(await file.text());
      await replaceInput(normalizeInput(parsed.input ?? parsed));
      toast("Request imported.");
    } catch (error) {
      toast(String(error), true);
    } finally {
      fileInput.value = "";
    }
  },
);
$("#export-request").addEventListener("click", async () => {
  await refresh();
  if (!ready) {
    toast("Complete a valid request before exporting.", true);
    return;
  }
  const plan = submissionPlan(ready.input, ready.compileVariant);
  const save = (body: string, filename: string) =>
    download(new Blob([body], { type: "application/json" }), filename);
  if (!plan || plan.requests.length === 1) {
    save(plan ? plan.requests[0].prepared.body : ready.body, "qwen-request.json");
    return;
  }
  const body = dialog("Export a planned request");
  if (ready.input.seed === "-1") body.append(node("p", "notice",
    `Starting seed for this export: ${plan.baseSeed}. Generate will choose a new random starting seed.`));
  for (const [index, request] of plan.requests.entries()) {
    body.append(button(`Download request ${index + 1} · ${request.cells.length} images`,
      () => save(request.prepared.body, `qwen-request-${index + 1}.json`)));
  }
});
$("#request-preview").addEventListener("click", async () => {
  await refresh();
  if (!ready) {
    toast("Complete a valid request to preview it.", true);
    return;
  }
  const request = ready;
  const random = request.input.seed === "-1";
  const plan = submissionPlan(random ? { ...request.input, seed: "0" } : request.input, request.compileVariant);
  const body = dialog("API request preview");
  const notice = node("p", "notice");
  const text = node("pre", "json-preview");
  const render = (index: number) => {
    const planned = plan?.requests[index];
    const input = planned
      ? { ...planned.cells[0].input, num_images: planned.cells.length }
      : request.input;
    const bytes = planned?.bytes ?? request.bytes;
    notice.textContent = plan && random
      ? "Example body. Random starting seeds resolve at submission."
      : `Submitted body: ${bytes.toLocaleString()} bytes. Base64 is abbreviated here.`;
    text.textContent = json({
      input: {
        ...input,
        seed: new LosslessNumber(input.seed),
        images: input.images.map((value, i) =>
          `[image${i + 1}: ${value.length.toLocaleString()} base64 characters]`),
      },
    }, true);
  };
  if (plan) {
    const label = node("label", "field", `${plan.cells.length} images across ${plan.requests.length} requests`);
    const select = node("select");
    plan.requests.forEach(({ cells }, index) => {
      const option = node("option", "", `Request ${index + 1} · ${cells.length} image${cells.length === 1 ? "" : "s"}`);
      option.value = String(index);
      select.append(option);
    });
    select.addEventListener("change", () => render(Number(select.value)));
    label.append(select);
    body.append(label);
  }
  render(0);
  body.append(notice, text);
});

function editorOptions() {
  return {
    expansion: expansion(),
    crop: $<HTMLInputElement>("#crop-mask").checked,
    padding: $<HTMLInputElement>("#crop-padding").value,
    feather: $<HTMLInputElement>("#mask-feather").value,
    instruction: $<HTMLTextAreaElement>("#inpaint-instruction").value,
  };
}
function draftSignature() {
  return JSON.stringify([
    mode, rawInput(), negative.value, runControls.draft(), editorOptions(), editor.revision,
    references.map(({ id, url, name, alias, role }) => [id, url, name, alias, role]),
  ]);
}
async function captureProject(): Promise<WorkspaceProject> {
  const input = rawInput();
  const snapshot = {
    schemaVersion: 2 as const,
    mode,
    input,
    reusedInpaint: matchingReusedInpaint(input),
    references: references.map(({ id, name, blob, alias, role }) => ({
      id, name, blob, alias, role,
    })),
    ...editorOptions(),
  };
  if (!editor.loaded) return snapshot;
  const [source, mask, regions] = await Promise.all([
    canvasBlob(editor.source),
    canvasBlob(editor.combinedMask()),
    editor.saveRegions(),
  ]);
  return { ...snapshot, source, mask, regions };
}
async function restoreProject(project: WorkspaceProject) {
  project = structuredClone(project);
  if (!['generate', 'edit', 'inpaint'].includes(project.mode) || !Array.isArray(project.references) ||
      !project.input || typeof project.input.prompt !== 'string' || typeof project.input.seed !== 'string' ||
      ['width', 'height', 'num_images', 'num_inference_steps', 'quality', 'true_cfg_scale', 'output_resolution']
        .some(key => typeof (project.input as any)[key] !== 'number') ||
      typeof project.input.transparent !== 'boolean' || typeof project.input.use_kv_cache !== 'boolean' ||
      !['png', 'jpeg', 'webp'].includes(project.input.output_format) ||
      (project.input.negative_prompt !== undefined && typeof project.input.negative_prompt !== 'string') ||
      (project.input.delivery_policy !== undefined && !DELIVERY_POLICIES.includes(project.input.delivery_policy)) ||
      (project.input.transparent_prompt_wrap !== undefined && typeof project.input.transparent_prompt_wrap !== 'boolean') ||
      typeof project.crop !== 'boolean' || typeof project.padding !== 'string' || typeof project.feather !== 'string' ||
      (project.instruction !== undefined && typeof project.instruction !== 'string') ||
      (project.expansion && ['left', 'right', 'top', 'bottom', 'seam']
        .some(key => typeof (project.expansion as any)[key] !== 'number')))
    throw new Error('Invalid saved project settings.');
  const version = editor.beginSourceLoad(), signature = draftSignature();
  const loaded: Reference[] = [];
  let content: Awaited<ReturnType<MaskEditor['prepareContent']>> | undefined;
  try {
    for (const ref of project.references) {
      if (typeof ref.id !== 'string' || loaded.some(item => item.id === ref.id) || typeof ref.name !== 'string' ||
          (ref.alias !== undefined && typeof ref.alias !== 'string') || (ref.role !== undefined && typeof ref.role !== 'string'))
        throw new Error('Invalid saved reference metadata.');
      loaded.push({
        ...(await loadReference(ref.blob, ref.name, ref.id)),
        alias: ref.alias,
        role: ref.role,
      });
    }
    validateReferences(loaded);
    content = await editor.prepareContent(project.source, project.mask, project.regions);
    if (!editor.sourceLoadIsCurrent(version) || draftSignature() !== signature)
      throw new Error('Project restore was superseded by a newer workspace change.');
    if (!editor.commitContent(content, version))
      throw new Error('Project restore was superseded by a newer source.');
  } catch (error) {
    loaded.forEach(releaseReference);
    if (content) editor.discardContent(content);
    throw error;
  }
  references.forEach(releaseReference);
  references = loaded;
  mode = project.mode;
  workspaceView = "editor";
  setReusedInpaint(project.reusedInpaint);
  runControls.normal();
  settings.write(project.input);
  prompt.value = project.input.prompt;
  negative.value = project.input.negative_prompt || "";
  $<HTMLSelectElement>("#canvas-zoom").value = "1";
  $<HTMLInputElement>("#outpaint-enabled").checked = !!project.expansion;
  if (project.expansion)
    for (const side of ["left", "right", "top", "bottom", "seam"] as const)
      $<HTMLInputElement>("#extend-" + side).value = String(
        project.expansion[side],
      );
  $<HTMLInputElement>("#crop-mask").checked = project.crop;
  $<HTMLInputElement>("#crop-padding").value = project.padding;
  $<HTMLInputElement>("#mask-feather").value = project.feather;
  const instruction = $<HTMLTextAreaElement>("#inpaint-instruction");
  instruction.value = project.instruction ?? instruction.defaultValue;
  renderMode();
  renderRefs();
  scheduleRefresh();
}
const forgetProject = bindProjects({
  dialog,
  capture: captureProject,
  restore: restoreProject,
  onChange: () => {
    void refreshProjectsDropdown();
  },
});
drafts = bindDraftRecovery<EditorDraft>($("#draft-recovery"), {
  signature: draftSignature,
  capture: async () => {
    const run = runControls.draft();
    const inactiveNegative = negative.value;
    return { project: await captureProject(), run, negative: inactiveNegative };
  },
  restore: async draft => {
    await restoreProject(draft.project);
    forgetProject();
    runControls.restoreDraft(draft.run);
    negative.value = draft.negative;
    scheduleRefresh();
  },
  openHistory: () => $("#history-open").click(),
});

bindHistory({
  dialog,
  endpoint: () => endpoint,
  pending: () => submissionGuard.pending,
  resume,
  reuse,
  view: viewHistoryJob,
  removed: (id) => {
    imageHistory.forget(id);
    void refreshProjectsDropdown();
  },
});

async function restorePendingSubmission() {
  await submissionGuard.restoreDurable();
  const pending = submissionGuard.pending;
  if (!pending?.id) return;
  const id = `${pending.endpoint}:${pending.id}`;
  if (manager.current?.id === id) return;
  let saved: SavedJob | undefined;
  try {
    saved = await getJob(id);
    saved = await restoreSeriesJobMetadata(pending.endpoint, pending.id, saved, pending.seriesId);
  } catch {
    toast("The saved job could not be loaded.", true);
  }
  if (working || submissionGuard.pending?.id !== pending.id || submissionGuard.pending?.endpoint !== pending.endpoint ||
      submissionGuard.pending?.seriesId !== pending.seriesId) return;
  manager.current = saved ?? {
    id,
    runpodId: pending.id,
    endpoint: pending.endpoint,
    created: pending.created,
    status: "IN_QUEUE",
    input: { ...DEFAULTS },
    metadataKnown: false,
  };
  if (saved && finishedJob(saved) && !saved.storageError &&
      (saved.status !== "COMPLETED" || !!saved.results?.length))
    await submissionGuard.finishSubmission(pending.endpoint, pending.id);
  showJob(manager.current);
}

function syncTechnicalsBar() {
  const turboId = connections.saved.turbo.endpoint || connections.presets.turbo.endpointId;
  const baseId = connections.saved.base.endpoint || connections.presets.base.endpointId;
  const turboBtn = document.querySelector<HTMLButtonElement>('[data-model-switch="turbo"]');
  const baseBtn = document.querySelector<HTMLButtonElement>('[data-model-switch="base"]');
  if (turboBtn) {
    turboBtn.textContent = turboId ? `Turbo (${turboId})` : "Turbo";
    turboBtn.classList.toggle("active", connections.model === "turbo");
    turboBtn.setAttribute("aria-pressed", String(connections.model === "turbo"));
  }
  if (baseBtn) {
    baseBtn.textContent = baseId ? `Base (${baseId})` : "Base";
    baseBtn.classList.toggle("active", connections.model === "base");
    baseBtn.setAttribute("aria-pressed", String(connections.model === "base"));
  }
  const modelName = document.querySelector("#connection-model-name");
  if (modelName) modelName.textContent = MODEL_LABELS[connections.model];
  const connLabel = document.querySelector<HTMLElement>("#connection-label");
  if (connLabel) {
    connLabel.textContent = hasConnection() ? endpoint : "Connect RunPod";
    connLabel.title = MODEL_LABELS[connections.model];
  }
  const dot = document.querySelector("#connection-dot");
  if (dot) dot.classList.toggle("connected", hasConnection());
}

function populatePresetsDropdown() {
  const menu = document.querySelector<HTMLElement>("#presets-dropdown-menu");
  if (!menu) return;
  menu.replaceChildren();
  const featured = PROMPT_PRESETS.slice(0, 5);
  for (const preset of featured) {
    const item = node("button", "dropdown-item");
    item.type = "button";
    item.setAttribute("role", "menuitem");
    const title = node("span", "", preset.title);
    const badge = node("span", "kbd", preset.transparent ? "RGBA" : preset.category);
    item.append(title, badge);
    item.addEventListener("click", () => {
      prompt.value = preset.prompt;
      if (preset.transparent) settings.setTransparent(true);
      ribbon.closeDropdowns();
      scheduleRefresh();
      prompt.focus();
    });
    menu.append(item);
  }
  menu.append(node("div", "dropdown-divider"));
  const browseAll = node("button", "dropdown-item");
  browseAll.type = "button";
  browseAll.setAttribute("role", "menuitem");
  browseAll.append(node("span", "", "Browse all 24 presets…"), node("span", "kbd", "↗"));
  browseAll.addEventListener("click", () => {
    ribbon.closeDropdowns();
    $("#prompt-presets-open").click();
  });
  menu.append(browseAll);
}

async function refreshProjectsDropdown() {
  const menu = document.querySelector<HTMLElement>("#projects-dropdown-menu");
  const label = document.querySelector<HTMLElement>("#projects-dropdown-label");
  const badge = document.querySelector<HTMLElement>("#projects-tab-badge");
  if (!menu) return;
  try {
    const [projects, jobs] = await Promise.all([
      list<Project>("projects"),
      jobSummaries(),
    ]);
    const totalSaved = projects.length + seriesRecords.length;
    if (label) label.textContent = `Saved projects / series (${totalSaved})`;
    if (badge) badge.textContent = String(totalSaved);
    const historyBtn = document.querySelector<HTMLButtonElement>("#history-open");
    if (historyBtn) historyBtn.textContent = jobs.length ? `↶ Job history (${jobs.length})` : "↶ Job history";

    menu.replaceChildren();
    if (projects.length) {
      menu.append(node("div", "dropdown-section-label", "Projects"));
      for (const project of projects.slice(0, 6)) {
        const item = node("button", "dropdown-item");
        item.type = "button";
        item.setAttribute("role", "menuitem");
        item.append(
          node("span", "", project.title || "Untitled project"),
          node("span", "kbd", project.mode),
        );
        item.addEventListener("click", () => {
          ribbon.closeDropdowns();
          void restoreProject(project).catch((error) =>
            toast(error instanceof Error ? error.message : String(error), true),
          );
        });
        menu.append(item);
      }
    }
    if (seriesRecords.length) {
      menu.append(node("div", "dropdown-section-label", "Saved series"));
      for (const s of seriesRecords.slice(0, 4)) {
        const item = node("button", "dropdown-item");
        item.type = "button";
        item.setAttribute("role", "menuitem");
        const done = Object.values(s.value.cells).filter((c) => c.status === "completed").length;
        const total = Object.keys(s.value.cells).length;
        item.append(
          node("span", "", s.value.title || s.value.id),
          node("span", "kbd", `${done}/${total}`),
        );
        item.addEventListener("click", () => {
          ribbon.closeDropdowns();
          void reopenSeries(s.value.id);
        });
        menu.append(item);
      }
    }
    if (!projects.length && !seriesRecords.length) {
      menu.append(node("div", "dropdown-section-label", "No saved projects yet"));
    }
    menu.append(node("div", "dropdown-divider"));
    const manage = node("button", "dropdown-item");
    manage.type = "button";
    manage.setAttribute("role", "menuitem");
    manage.append(node("span", "", "Manage saved projects…"), node("span", "kbd", "▤"));
    manage.addEventListener("click", () => {
      ribbon.closeDropdowns();
      $("#project-open").click();
    });
    menu.append(manage);
  } catch {
    /* Optional storage listing. */
  }
}

document.querySelector("#projects-dropdown-trigger")?.addEventListener("click", () => {
  void refreshProjectsDropdown();
});

document.querySelector("#ribbon-image-history")?.addEventListener("click", () => {
  const historySection = $("#image-history");
  if (imageHistory.hasImages) {
    historySection.hidden = !historySection.hidden;
  } else {
    $("#history-open").click();
  }
});

document.querySelector("#browse-images-btn")?.addEventListener("click", () => {
  const viewResultsBtn = $<HTMLButtonElement>("#view-results");
  if (!viewResultsBtn.disabled) {
    viewResultsBtn.click();
  } else {
    $("#history-open").click();
  }
});

document.querySelector("#shortcuts-open")?.addEventListener("click", () => {
  const body = dialog("Keyboard shortcuts");
  const listEl = node("div", "ribbon-col");
  listEl.style.gap = "8px";
  const shortcuts: [string, string][] = [
    ["Ctrl / Cmd + Enter", "Generate image / run current plan"],
    ["Alt + 1", "Create mode (Image Generation tab)"],
    ["Alt + 2", "Edit: Whole image"],
    ["Alt + 3", "Edit: Paint an area (Inpaint, Edit & Mask tab)"],
    ["Alt + 4", "Edit: Extend edges (Outpaint, Edit & Mask tab)"],
    ["B / E / R / O / H", "Brush, Erase, Rectangle, Ellipse, Pan (canvas focused)"],
    ["[ / ]", "Decrease / increase brush size"],
    ["Hold Space + drag", "Temporary pan on canvas"],
    ["Ctrl / Cmd + Z", "Undo mask stroke"],
    ["Ctrl / Cmd + Shift + Z", "Redo mask stroke"],
    ["Ctrl / Cmd + Wheel", "Zoom canvas around pointer"],
  ];
  for (const [key, desc] of shortcuts) {
    const row = node("div", "history-item");
    row.append(node("strong", "mono", key), node("span", "subtle", desc));
    listEl.append(row);
  }
  body.append(listEl);
});

function openConnectionDialogFor(targetEndpoint?: string, targetModel?: ModelVariant) {
  refreshConnection(targetEndpoint, targetModel);
  const connDialog = $<HTMLDialogElement>("#connection-dialog");
  if (!connDialog.open) connDialog.showModal();
}

function connectTechnicalsEndpoint(
  model: ModelVariant,
  targetEndpoint: string,
  key: string,
  options?: {
    openDialogOnError?: boolean;
    fallbackToast?: string;
    silentOnError?: boolean;
  },
): boolean {
  try {
    if (endpoint && profileManual) saveProfile(endpoint, profile);
    connections.connect(model, targetEndpoint, key);
    endpoint = connections.current.endpoint;
    profile = endpointProfile();
    settings.setTurbo(model === "turbo");
    runControls.setTurbo(model === "turbo");
    $<HTMLInputElement>("#tech-api-key").value = "";
    try {
      if (persistenceEnabled()) connections.persist();
    } catch {
      /* Optional persistence. */
    }
    refreshConnection();
    syncTechnicalsBar();
    scheduleRefresh();
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options?.openDialogOnError) {
      openConnectionDialogFor(targetEndpoint, model);
      toast(options.fallbackToast || message);
    } else if (!options?.silentOnError) {
      toast(message, true);
    }
    return false;
  }
}

for (const switchBtn of document.querySelectorAll<HTMLButtonElement>("[data-model-switch]")) {
  switchBtn.addEventListener("click", () => {
    const model = switchBtn.dataset.modelSwitch as ModelVariant;
    const saved = connections.saved[model];
    const targetEndpoint = saved.endpoint || connections.presets[model].endpointId;
    if (!targetEndpoint) {
      openConnectionDialogFor(undefined, model);
      return;
    }
    if (
      connectTechnicalsEndpoint(model, targetEndpoint, saved.key, {
        openDialogOnError: true,
        fallbackToast: `Enter a RunPod API key to connect to ${MODEL_LABELS[model]}.`,
      })
    ) {
      toast(`Switched to ${MODEL_LABELS[model]}.`);
    }
  });
}

document.querySelector("#tech-health-btn")?.addEventListener("click", async () => {
  if (!hasConnection()) {
    $("#connection-open").click();
    return;
  }
  try {
    const health = await client().health();
    const body = dialog("Endpoint health");
    body.append(node("pre", "health-result", json(health, true)));
  } catch (error) {
    toast(String(error), true);
  }
});

document.querySelector("#tech-connect-btn")?.addEventListener("click", () => {
  const keyInput = $<HTMLInputElement>("#tech-api-key");
  const enteredKey = keyInput.value.trim();
  if (!enteredKey) {
    $("#connection-open").click();
    return;
  }
  const model = connections.model;
  const targetEndpoint = endpoint || connections.presets[model].endpointId;
  if (!targetEndpoint) {
    openConnectionDialogFor(undefined, model);
    return;
  }
  if (connectTechnicalsEndpoint(model, targetEndpoint, enteredKey)) {
    toast("API key saved in this tab's memory.");
  }
});

document.querySelector("#tech-endpoint-default")?.addEventListener("click", () => {
  const model = connections.model;
  const defaultEp = connections.presets[model].endpointId;
  if (!defaultEp) {
    toast("No server default endpoint configured for this model.", true);
    return;
  }
  if (
    connectTechnicalsEndpoint(model, defaultEp, "", {
      openDialogOnError: true,
      fallbackToast: "Enter a RunPod API key to connect to the default endpoint.",
    })
  ) {
    toast("Restored endpoint default.");
  }
});

document.querySelector("#tech-model-defaults")?.addEventListener("click", () => {
  const model = connections.model;
  const defaultEp = connections.presets[model].endpointId;
  settings.reset();
  if (defaultEp) {
    const ok = connectTechnicalsEndpoint(model, defaultEp, "", {
      silentOnError: true,
    });
    if (ok) {
      toast("Restored model defaults.");
    } else {
      toast("Restored model settings. Enter a RunPod API key to connect to the default endpoint.");
    }
  } else {
    toast("Restored model defaults.");
  }
});

document.querySelector("#tech-check-job")?.addEventListener("click", async () => {
  const idInput = $<HTMLInputElement>("#tech-resume-id");
  const jobId = idInput.value.trim();
  if (!jobId) {
    const reconcile = document.querySelector<HTMLButtonElement>("#series-reconcile");
    if (reconcile && !reconcile.hidden && !reconcile.disabled) reconcile.click();
    else toast("Enter a RunPod job ID to check.", true);
    return;
  }
  if (!/^[A-Za-z0-9_-]+$/.test(jobId)) {
    toast("Enter a valid RunPod job ID (letters, numbers, hyphens, and underscores only).", true);
    return;
  }
  if (!hasConnection()) {
    $("#connection-open").click();
    return;
  }
  const recordId = `${endpoint}:${jobId}`;
  const record: SavedJob = {
    id: recordId,
    runpodId: jobId,
    endpoint,
    created: Date.now(),
    status: "IN_QUEUE",
    input: { ...DEFAULTS },
    metadataKnown: false,
  };
  await resume(record);
});

document.querySelector("#tech-retry-failed")?.addEventListener("click", () => {
  const retryBtn = document.querySelector<HTMLButtonElement>("#series-retry");
  if (retryBtn && !retryBtn.hidden && !retryBtn.disabled) retryBtn.click();
  else toast("No failed series images to retry.");
});

document.querySelector("#tech-continue-missing")?.addEventListener("click", () => {
  const contBtn = document.querySelector<HTMLButtonElement>("#series-continue");
  if (contBtn && !contBtn.hidden && !contBtn.disabled) contBtn.click();
  else toast("No missing series images to continue.");
});

async function initialize() {
  try {
    const response = await fetch("/config.json", { cache: "no-store" });
    const config = await response.json();
    connections.configure(config);
    const configuredProfile = runtimeProfile(config.models?.base) ?? runtimeProfile(config);
    if (configuredProfile) modelProfiles.base = configuredProfile;
    const turboProfile = runtimeProfile(config.models?.turbo);
    if (turboProfile) modelProfiles.turbo = turboProfile;
    if (
      Number.isInteger(config.historyLimit) &&
      config.historyLimit >= 1 &&
      config.historyLimit <= 100
    )
      historyLimit = config.historyLimit;
  } catch {
    /* Defaults work without runtime configuration. */
  }
  try {
    if (localStorage.getItem("qwen-storage-enabled") === "true") {
      await setPersistence(true);
      $<HTMLInputElement>("#persist-browser").checked = true;
      storageNote();
    }
    if (persistenceEnabled()) connections.restore();
  } catch {
    /* Storage optional. */
  }
  endpoint = connections.current.endpoint;
  profile = endpointProfile();
  settings.setTurbo(connections.model === "turbo");
  runControls.setTurbo(connections.model === "turbo");
  if (hasConnection()) {
    $("#connection-label").textContent = endpoint;
    $("#connection-label").title = MODEL_LABELS[connections.model];
    const modelName = document.querySelector("#connection-model-name");
    if (modelName) modelName.textContent = MODEL_LABELS[connections.model];
    $("#connection-dot").classList.add("connected");
  }
  syncTechnicalsBar();
  populatePresetsDropdown();
  manager.setHistoryLimit(historyLimit);
  try { await restorePendingSubmission(); } catch { toast("The saved RunPod receipt could not be loaded.", true); }
  try { await imageHistory.restore(); } catch { toast("Saved image history could not be loaded.", true); }
  try {
    await drafts?.sync(!prompt.value.trim() && !negative.value && !references.length && !editor.loaded);
  } catch { toast("The saved draft could not be loaded.", true); }
  try { await refreshSavedSeries(); } catch { toast("Saved series could not be loaded.", true); }
  await refreshProjectsDropdown();
  refreshConnection();
  renderRefs();
  renderMode();
  scheduleRefresh();
}
const initialized = initialize();
if (typeof BroadcastChannel !== "undefined") {
  const receipts = new BroadcastChannel(SUBMISSION_CHANNEL);
  receipts.onmessage = () => {
    void initialized.then(async () => {
      if (working || !persistenceEnabled()) return;
      await restorePendingSubmission();
      scheduleRefresh();
    }).catch(() => toast("The saved RunPod receipt could not be loaded.", true));
  };
}
renderSubmissionGuard();
