import { EditPreparationCache } from "./resources/edit-preparation";
import { GenerationActivity, finishedJob } from "./components/generation-activity";
import { bindMobileNavigation } from "./components/mobile-navigation";
import { WorkspaceEmptyState } from "./components/workspace-empty";
import { createTabSubmissionGuard, SUBMISSION_CHANNEL } from "./generation/submission-guard";
import { estimatePlan } from "./generation/estimates";
import { bindRegions } from "./components/regions";
import { regionInstructions } from "./editor/prepare-edit";
import { compilePrompt } from "./references/prompt-compiler";
import { bindMentions } from "./references/mentions";
import { RunControls } from "./components/run-controls";
import { restoreSeriesJobMetadata } from "./generation/series-checkpoint";
import { hasKnownRequest } from "./api/request-metadata";
import {
  getJob,
  markJobStorageError,
  put,
  trimHistory,
  setPersistence,
  persistenceEnabled,
  loadProfile,
  saveProfile,
} from "./storage/db";
import { describeStorageError } from "./storage/quota";
import { bindHistory } from "./components/history";
import { hasReceivedOutput } from "./storage/job-summary";
import { ImageHistory } from "./components/image-history";
import { bindConnection } from "./components/connection";
import { EndpointConnections, isTurboModel, MODEL_LABELS, type ModelVariant } from "./api/endpoints";
import { runtimeProfile, selectProfile, profileDescription, type RuntimeProfile } from "./estimates/runtime-profile";
import { bindGPUConfig, syncGPUInputs } from "./components/gpu-config";
import type { ReusedInpaint } from "./components/projects";
import "./styles.css";
import { layout } from "./components/layout";
import { bindRibbon } from "./components/ribbon";
import { openPromptPresetsDialog } from "./components/prompt-presets";
import type { Mode, ReadyRequest, StudioServices, StudioState } from "./app/context";
import { bindRequestIOController } from "./controllers/request-io-controller";
import { bindProjectsRibbonController } from "./controllers/projects-ribbon-controller";
import { bindTechnicalsController } from "./controllers/technicals-controller";
import { bindReferencesController } from "./controllers/references-controller";
import { bindEditorController } from "./controllers/editor-controller";
import { bindSeriesController } from "./controllers/series-controller";
import { bindWorkspacePersistenceController } from "./controllers/workspace-persistence-controller";
import { SettingsPanel } from "./components/settings";
import { renderGuides } from "./components/references";
import { renderEstimates, bindEstimatorControls } from "./components/estimates";
import { ResultsPanel } from "./components/results";
import { $, button, node, toast } from "./lib/dom";
import {
  MAX_REQUEST_BYTES,
  normalizeInput,
  prepare,
  type Input,
} from "./api/contract";
import { json, LosslessNumber } from "./api/json";
import { RunpodClient } from "./api/runpod";
import { JobManager, type SavedJob, type ResultImage } from "./api/jobs";
import { AUTO_FIT_THRESHOLD_BYTES } from "./references/auto-fit";
import {
  loadReference,
  releaseReference,
  validateReferences,
  type Reference,
} from "./references/images";
import { insertAtCaret, validateTags } from "./references/tokens";
import { defaultProfile, type Profile } from "./estimates/memory";
import { MaskEditor } from "./editor/mask-editor";
import { composite, type PreparedInpaint } from "./editor/inpaint";

$("#app").innerHTML = layout();
const ribbon = bindRibbon();
bindMobileNavigation();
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
let ready: ReadyRequest | undefined;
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
let displayedJob = "";
let viewedJob: SavedJob | undefined;
const imageHistory = new ImageHistory($("#image-history"), viewHistoryJob);
const emptyState = new WorkspaceEmptyState({
  browse: source => $(source ? "#source-upload" : "#reference-upload").click(),
  choose: () => chooseSource(),
});
bindRegions($("#region-panel"), editor);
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
  finish: () => series.stop(),
  pause: () => manager.pause(),
  openHistory: () => $("#history-open").click(),
});

async function stopGeneration() {
  if (series.isActive()) {
    const retry = !!manager.current?.cancelError;
    series.cancel();
    if (!retry) return;
  }
  if (manager.current) await cancelJob(manager.current);
}

function renderActivity() {
  const active = series.isActive();
  activity.update(submitting, active ? series.currentJob() : manager.current,
    manager.polling, !!submissionGuard.pending, active, series.isStopping());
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

const studioState: StudioState = {
  get mode() { return mode; },
  set mode(value) { mode = value; },
  get lastEdit() { return lastEdit; },
  set lastEdit(value) { lastEdit = value; },
  get workspaceView() { return workspaceView; },
  set workspaceView(value) { workspaceView = value; },
  get references() { return references; },
  set references(value) { references = value; },
  get profile() { return profile; },
  set profile(value) { profile = value; },
  get profileManual() { return profileManual; },
  set profileManual(value) { profileManual = value; },
  get endpoint() { return endpoint; },
  set endpoint(value) { endpoint = value; },
  get working() { return working; },
  set working(value) { working = value; },
  get submitting() { return submitting; },
  set submitting(value) { submitting = value; },
  get autoFitting() { return autoFitting; },
  set autoFitting(value) { autoFitting = value; },
  get ready() { return ready; },
  set ready(value) { ready = value; },
  get reusedInpaint() { return reusedInpaint; },
  set reusedInpaint(value) { reusedInpaint = value; },
  get historyLimit() { return historyLimit; },
  set historyLimit(value) { historyLimit = value; },
  get displayedJob() { return displayedJob; },
  set displayedJob(value) { displayedJob = value; },
  get viewedJob() { return viewedJob; },
  set viewedJob(value) { viewedJob = value; },
  get submittedDraft() { return submittedDraft; },
  set submittedDraft(value) { submittedDraft = value; },
};

const studio: StudioServices = {
  state: studioState,
  ribbon,
  connections,
  modelProfiles,
  preparationCache,
  prompt,
  negative,
  variants,
  runControls,
  settings,
  editor,
  results,
  imageHistory,
  submissionGuard,
  manager,
  activity,
};

const {
  expansion,
  renderOutpaintPreview,
  loadSource,
  chooseSource,
} = bindEditorController({
  studio,
  ordered: () => ordered(),
  rebind: (previous) => rebind(previous),
  setMode,
  renderMode,
  scheduleRefresh,
  refreshNow: async () => {
    clearTimeout(refreshTimer);
    await refresh();
  },
  dialog,
  canGenerateShortcut: () =>
    !(working || submitting || submissionGuard.pending || series.seriesBlocked() || series.acceptedSeriesJob()),
});

const {
  ordered,
  rebind,
  referenceBindings,
  promptUses,
  renderRefs,
} = bindReferencesController({
  studio,
  expansion,
  rawInput,
  setMode,
  scheduleRefresh,
  dialog,
  loadSource,
  bytesLabel,
});

const series = bindSeriesController({
  studio,
  referenceBindings,
  resultActions,
  renderMode,
  renderActivity,
  scheduleRefresh,
  refreshProjectsDropdown: () => refreshProjectsDropdown(),
  refreshConnection: (ep) => refreshConnection(ep),
  dialog,
  submitJob,
  cancelJob,
  resume,
});

const persistence = bindWorkspacePersistenceController({
  studio,
  expansion,
  rawInput,
  renderMode,
  renderRefs,
  scheduleRefresh,
  refreshSavedSeries: () => series.refreshSavedSeries(),
  refreshProjectsDropdown: () => refreshProjectsDropdown(),
  showJob,
  dialog,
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
    reuse: persistence.reuse,
    recover: working || manager.polling ? undefined : resume,
  };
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
  const hasResults = hasReceivedOutput(viewedJob) || series.hasRunner() || hasReceivedOutput(manager.current);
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
  $("#history-current").hidden = !viewedJob || (!series.hasRunner() && !manager.current);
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
  series.resetRenderKey();
  if (series.hasRunner()) series.renderCurrentRun();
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

function rawInput(): Input {
  const input: Input = { ...settings.read(), prompt: prompt.value, images: [] };
  if (input.true_cfg_scale > 1) input.negative_prompt = negative.value;
  return input;
}
function renderSubmissionGuard() {
  renderActivity();
  submissionNotice.replaceChildren();
  const pending = submissionGuard.pending;
  const needsSeries = series.seriesBlocked();
  submissionNotice.hidden = (!pending && !needsSeries && !series.acceptedSeriesJob()) || working;
  if (working) return;
  if (needsSeries && (series.unconfirmedSeriesCells().length || !pending?.id)) {
    submissionNotice.append(node("span", "",
      "Resolve the unconfirmed request in Saved series or the current series before generating again."));
    return;
  }
  if (!pending && series.acceptedSeriesJob()) {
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
  persistence.queueDraft();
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
  const savedEdit = persistence.matchingReusedInpaint(raw);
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
      working || !!submissionGuard.pending || series.seriesBlocked() || !!series.acceptedSeriesJob();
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
    settings.setTurbo(isTurboModel(model));
    runControls.setTurbo(isTurboModel(model));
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

$("#generate").addEventListener("click", async () => {
  if (!ready || working || submissionGuard.pending || series.seriesBlocked() || series.acceptedSeriesJob()) return;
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
  submittedDraft = persistence.draftSignature();
  $<HTMLButtonElement>("#generate").disabled = true;
  try {
    const plan = series.submissionPlan(frozen.input, frozen.compileVariant);
    if (plan) {
      await series.startNewSeries(plan, transport, frozenEndpoint, model, frozen.inpaint);
    } else {
      series.clearActiveSeries();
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
    working = false;
    void series.refreshSavedSeries().then(scheduleRefresh).catch(() => toast("Saved series could not be listed.", true));
    scheduleRefresh();
    if (manager.current) showJob(manager.current);
    series.renderCurrentRun();
  }
});
function showJob(record: SavedJob) {
  imageHistory.remember(record);
  if (submitting && submittedDraft) {
    const signature = submittedDraft;
    submittedDraft = undefined;
    void persistence.markDraftSubmitted(signature).catch(() => toast("The submitted draft could not be cleared from browser storage.", true));
  }
  submitting = false;
  series.onJobUpdate(record);
  const messages: Record<string, string> = {
    IN_QUEUE: "Queued — waiting for a worker",
    IN_PROGRESS: "Generating on RunPod",
    COMPLETED: "Completed",
    WORKER_ERROR: "Worker returned an error",
  };
  $("#job-status").textContent =
    `${record.pendingResults?.length && !record.protocolError ? 'Received images need decoding' : messages[record.status] || record.status} · ${record.runpodId}${record.error ? ` · ${record.error}` : ""}${record.warning ? ` · ${record.warning}` : ""}`;
  renderActivity();
  if (hasReceivedOutput(record) && !viewedJob && !series.hasRunner()) {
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
      !series.matchesPending(pending.seriesId, record.id))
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
      if (!series.reconcileIfOwned(saved)) viewHistoryJob(saved);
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
    series.clearIfUnowned(record.id);
    await manager.follow(transport, record, refresh ? 'remote' : record.pendingResults?.length ? 'local' : 'resume');
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError"))
      toast(String(error), true);
  } finally {
    working = false;
    if (series.hasRunner()) series.renderCurrentRun();
    else if (manager.current) showJob(manager.current);
    await series.refreshSavedSeries().catch(() => toast("Saved series could not be listed.", true));
    scheduleRefresh();
  }
}

bindRequestIOController({
  refresh,
  getReady: () => ready,
  submissionPlan: series.submissionPlan,
  replaceInput: persistence.replaceInput,
  dialog,
});

bindHistory({
  dialog,
  endpoint: () => endpoint,
  pending: () => submissionGuard.pending,
  resume,
  reuse: persistence.reuse,
  view: viewHistoryJob,
  removed: (id) => {
    imageHistory.forget(id);
    void refreshProjectsDropdown();
  },
});

const { syncTechnicalsBar } = bindTechnicalsController({
  connections,
  settings,
  runControls,
  getEndpoint: () => endpoint,
  setEndpoint: (value) => {
    endpoint = value;
  },
  getProfile: () => profile,
  setProfile: (value) => {
    profile = value;
  },
  isProfileManual: () => profileManual,
  endpointProfile,
  hasConnection,
  client,
  refreshConnection,
  scheduleRefresh,
  dialog,
  resume,
});

const { populatePresetsDropdown, refreshProjectsDropdown } =
  bindProjectsRibbonController({
    prompt,
    settings,
    ribbon,
    imageHistory,
    getSeriesRecords: series.getSeriesRecords,
    restoreProject: persistence.restoreProject,
    reopenSeries: series.reopenSeries,
    scheduleRefresh,
    dialog,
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
    const hereticProfile = runtimeProfile(config.models?.heretic);
    if (hereticProfile) modelProfiles.heretic = hereticProfile;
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
      persistence.storageNote();
    }
    if (persistenceEnabled()) connections.restore();
  } catch {
    /* Storage optional. */
  }
  endpoint = connections.current.endpoint;
  profile = endpointProfile();
  settings.setTurbo(isTurboModel(connections.model));
  runControls.setTurbo(isTurboModel(connections.model));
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
  try { await persistence.restorePendingSubmission(); } catch { toast("The saved RunPod receipt could not be loaded.", true); }
  try { await imageHistory.restore(); } catch { toast("Saved image history could not be loaded.", true); }
  try {
    await persistence.syncDrafts(!prompt.value.trim() && !negative.value && !references.length && !editor.loaded);
  } catch { toast("The saved draft could not be loaded.", true); }
  try { await series.refreshSavedSeries(); } catch { toast("Saved series could not be loaded.", true); }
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
      await persistence.restorePendingSubmission();
      scheduleRefresh();
    }).catch(() => toast("The saved RunPod receipt could not be loaded.", true));
  };
}
renderSubmissionGuard();
