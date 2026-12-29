import { DEFAULTS, DELIVERY_POLICIES, type Input } from "../api/contract";
import type { SavedJob } from "../api/jobs";
import type { StudioServices } from "../app/context";
import { bindDraftRecovery } from "../components/draft-recovery";
import { finishedJob } from "../components/generation-activity";
import {
  bindProjects,
  type ReusedInpaint,
  type WorkspaceProject,
} from "../components/projects";
import type { RunControls } from "../components/run-controls";
import type { Expansion } from "../editor/outpaint";
import { restoreSeriesJobMetadata } from "../generation/series-checkpoint";
import { $, toast } from "../lib/dom";
import {
  canvasBlob,
  fromBase64,
  loadReference,
  releaseReference,
  validateReferences,
  type Reference,
} from "../references/images";
import {
  getJob,
  persistenceEnabled,
  saveProfile,
  setPersistence,
} from "../storage/db";

interface EditorDraft {
  project: WorkspaceProject;
  run: ReturnType<RunControls["draft"]>;
  negative: string;
}

export interface WorkspacePersistenceControllerContext {
  studio: StudioServices;
  expansion: () => Expansion | undefined;
  rawInput: () => Input;
  renderMode: () => void;
  renderRefs: () => void;
  scheduleRefresh: () => void;
  refreshSavedSeries: () => Promise<void>;
  refreshProjectsDropdown: () => Promise<void>;
  showJob: (record: SavedJob) => void;
  dialog: (title: string) => HTMLElement;
}

export function bindWorkspacePersistenceController(
  ctx: WorkspacePersistenceControllerContext,
) {
  const {
    studio,
    expansion,
    rawInput,
    renderMode,
    renderRefs,
    scheduleRefresh,
    refreshSavedSeries,
    refreshProjectsDropdown,
    showJob,
    dialog,
  } = ctx;
  const {
    state,
    connections,
    prompt,
    negative,
    runControls,
    settings,
    editor,
    imageHistory,
    submissionGuard,
    manager,
  } = studio;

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

  function setReusedInpaint(edit?: ReusedInpaint) {
    state.reusedInpaint = edit && state.references.length >= 2
      ? { edit, guides: [state.references[0].blob, state.references[1].blob] }
      : undefined;
  }

  function matchingReusedInpaint({ width, height }: Pick<Input, "width" | "height">) {
    if (state.mode !== "edit" || !state.reusedInpaint) return;
    const { edit, guides } = state.reusedInpaint;
    const transform = edit.snapshot.transform;
    if (width === transform.width && height === transform.height &&
        guides.every((blob, index) => state.references[index]?.blob === blob)) return edit;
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
    state.references.forEach(releaseReference);
    state.references = loaded;
    editor.unload();
    $<HTMLInputElement>("#outpaint-enabled").checked = false;
    state.mode = loaded.length ? "edit" : "generate";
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
      state.mode, rawInput(), negative.value, runControls.draft(), editorOptions(), editor.revision,
      state.references.map(({ id, url, name, alias, role }) => [id, url, name, alias, role]),
    ]);
  }

  async function captureProject(): Promise<WorkspaceProject> {
    const input = rawInput();
    const snapshot = {
      schemaVersion: 2 as const,
      mode: state.mode,
      input,
      reusedInpaint: matchingReusedInpaint(input),
      references: state.references.map(({ id, name, blob, alias, role }) => ({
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
    if (!["generate", "edit", "inpaint"].includes(project.mode) || !Array.isArray(project.references) ||
        !project.input || typeof project.input.prompt !== "string" || typeof project.input.seed !== "string" ||
        ["width", "height", "num_images", "num_inference_steps", "quality", "true_cfg_scale", "output_resolution"]
          .some(key => typeof (project.input as any)[key] !== "number") ||
        typeof project.input.transparent !== "boolean" || typeof project.input.use_kv_cache !== "boolean" ||
        !["png", "jpeg", "webp"].includes(project.input.output_format) ||
        (project.input.negative_prompt !== undefined && typeof project.input.negative_prompt !== "string") ||
        (project.input.delivery_policy !== undefined && !DELIVERY_POLICIES.includes(project.input.delivery_policy)) ||
        (project.input.transparent_prompt_wrap !== undefined && typeof project.input.transparent_prompt_wrap !== "boolean") ||
        typeof project.crop !== "boolean" || typeof project.padding !== "string" || typeof project.feather !== "string" ||
        (project.instruction !== undefined && typeof project.instruction !== "string") ||
        (project.expansion && ["left", "right", "top", "bottom", "seam"]
          .some(key => typeof (project.expansion as any)[key] !== "number")))
      throw new Error("Invalid saved project settings.");
    const version = editor.beginSourceLoad(), signature = draftSignature();
    const loaded: Reference[] = [];
    let content: Awaited<ReturnType<typeof editor.prepareContent>> | undefined;
    try {
      for (const ref of project.references) {
        if (typeof ref.id !== "string" || loaded.some(item => item.id === ref.id) || typeof ref.name !== "string" ||
            (ref.alias !== undefined && typeof ref.alias !== "string") || (ref.role !== undefined && typeof ref.role !== "string"))
          throw new Error("Invalid saved reference metadata.");
        loaded.push({
          ...(await loadReference(ref.blob, ref.name, ref.id)),
          alias: ref.alias,
          role: ref.role,
        });
      }
      validateReferences(loaded);
      content = await editor.prepareContent(project.source, project.mask, project.regions);
      if (!editor.sourceLoadIsCurrent(version) || draftSignature() !== signature)
        throw new Error("Project restore was superseded by a newer workspace change.");
      if (!editor.commitContent(content, version))
        throw new Error("Project restore was superseded by a newer source.");
    } catch (error) {
      loaded.forEach(releaseReference);
      if (content) editor.discardContent(content);
      throw error;
    }
    state.references.forEach(releaseReference);
    state.references = loaded;
    state.mode = project.mode;
    state.workspaceView = "editor";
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
    if (state.working || submissionGuard.pending?.id !== pending.id || submissionGuard.pending?.endpoint !== pending.endpoint ||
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

  const forgetProject = bindProjects({
    dialog,
    capture: captureProject,
    restore: restoreProject,
    onChange: () => {
      void refreshProjectsDropdown();
    },
  });

  const drafts = bindDraftRecovery<EditorDraft>($("#draft-recovery"), {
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

  $("#persist-browser").addEventListener("change", async () => {
    const toggle = $<HTMLInputElement>("#persist-browser");
    const enabled = toggle.checked;
    toggle.disabled = true;
    try {
      await setPersistence(enabled);
      if (enabled) {
        if (state.profileManual) saveProfile(state.endpoint, state.profile);
        if (state.endpoint) connections.persist();
      }
      try {
        localStorage.setItem("qwen-storage-enabled", String(enabled));
      } catch {
        /* Optional preference; persistence transition still completes. */
      }
      storageNote();
      if (enabled && !state.working) await restorePendingSubmission();
      await drafts.sync();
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

  return {
    storageNote,
    setReusedInpaint,
    matchingReusedInpaint,
    replaceInput,
    reuse,
    draftSignature,
    restoreProject,
    restorePendingSubmission,
    queueDraft: () => drafts.queue(),
    markDraftSubmitted: (signature: string) => drafts.submitted(signature),
    syncDrafts: (allowPrompt?: boolean) => drafts.sync(allowPrompt),
  };
}
