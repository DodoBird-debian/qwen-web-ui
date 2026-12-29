import { MAX_REQUEST_BYTES, type Input } from "../api/contract";
import { json, LosslessNumber } from "../api/json";
import type { StudioServices } from "../app/context";
import { openReferencePreparation } from "../components/reference-preparation";
import { renderReferences } from "../components/references";
import type { Expansion } from "../editor/outpaint";
import { regionInstructions } from "../editor/prepare-edit";
import { $, button, node, toast } from "../lib/dom";
import { autoFitReferences } from "../references/auto-fit";
import {
  loadReference,
  releaseReference,
  validateReferences,
  type Reference,
} from "../references/images";
import {
  compilePrompt,
  referenceUses,
  roleInstruction,
} from "../references/prompt-compiler";
import {
  insertAtCaret,
  remapEditInstruction,
  remapTags,
} from "../references/tokens";

export interface ReferencesControllerContext {
  studio: StudioServices;
  expansion: () => Expansion | undefined;
  rawInput: () => Input;
  setMode: (mode: "generate" | "edit" | "inpaint") => void;
  scheduleRefresh: () => void;
  dialog: (title: string) => HTMLElement;
  loadSource: (blob: Blob, name?: string, paintOnly?: boolean) => Promise<void>;
  bytesLabel: (bytes: number) => string;
}

export function sourceDimensions(source: Reference) {
  const scale = Math.min(
    1,
    4096 / source.width,
    4096 / source.height,
    Math.sqrt(4_500_000 / (source.width * source.height)),
  );
  const snap = (size: number) =>
    Math.max(256, Math.round((size * scale) / 32) * 32);
  let width = snap(source.width),
    height = snap(source.height);
  if (width * height > 4_500_000) {
    if (width >= height) width = Math.floor(4_500_000 / height / 32) * 32;
    else height = Math.floor(4_500_000 / width / 32) * 32;
  }
  return { width, height };
}

export function bindReferencesController(ctx: ReferencesControllerContext) {
  const { studio } = ctx;
  const { state, prompt, negative, variants, runControls, settings, editor, preparationCache } =
    studio;

  function ordered() {
    return state.mode === "inpaint"
      ? [
          { id: "$edit-source" },
          { id: "$edit-guide" },
          ...state.references,
        ]
      : state.references;
  }

  function rebind(previous: { id: string }[]) {
    const next = ordered();
    prompt.value = remapTags(prompt.value, previous, next);
    negative.value = remapTags(negative.value, previous, next);
    variants.value = remapTags(variants.value, previous, next);
    const prevUsers = previous.filter((r) => !r.id.startsWith("$edit-"));
    const instruction = $<HTMLTextAreaElement>("#inpaint-instruction");
    instruction.value = remapEditInstruction(
      instruction.value,
      prevUsers,
      state.references,
    );
    for (const region of editor.regions)
      region.instruction = remapEditInstruction(
        region.instruction,
        prevUsers,
        state.references,
      );
  }

  function referenceBindings() {
    const user = state.references.map((r) => ({
      id: r.id,
      alias: r.alias || r.name,
      role: r.role,
      name: r.name,
      url: r.url,
    }));
    return state.mode === "inpaint"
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

  function promptUses(index: number) {
    const bindings = referenceBindings();
    return (
      referenceUses(prompt.value, bindings, index).length +
      referenceUses(negative.value, bindings, index).length +
      (runControls.kind === "variants"
        ? referenceUses(variants.value, bindings, index).length
        : 0)
    );
  }

  function compressionDialog(index: number) {
    openReferencePreparation(
      state.references[index],
      (prepared) => {
        const current = state.references.findIndex(
          (reference) => reference.id === prepared.id,
        );
        if (current < 0) throw new Error("Reference was removed.");
        releaseReference(state.references[current]);
        state.references[current] = {
          ...prepared,
          alias: state.references[current].alias,
          role: state.references[current].role,
        };
        renderRefs();
        ctx.scheduleRefresh();
      },
      ctx.dialog,
    );
  }

  function renderRefs() {
    const offset = state.mode === "inpaint" ? 2 : 0;
    const totalLoaded = state.references.length + offset;
    $("#reference-count").textContent = `${totalLoaded} / 10`;
    const slots = 10 - totalLoaded;
    $("#reference-slots").textContent =
      `${slots} reference slot${slots === 1 ? "" : "s"} available`;
    const stageSub = document.querySelector("#stage-sub");
    if (stageSub) {
      stageSub.textContent = state.references.length
        ? `Make room for an idea — start with a prompt, reference one of your ${state.references.length} loaded image${state.references.length === 1 ? "" : "s"} below, or choose a direction.`
        : "Make room for an idea — start with a prompt, bring a reference below, or choose a direction.";
    }
    const tagHint = document.querySelector("#prompt-tag-hint");
    if (tagHint) {
      const startIdx = offset + 1;
      const endIdx = offset + Math.max(1, state.references.length);
      tagHint.innerHTML =
        state.references.length > 1
          ? `Insert an image tag (<code>&lt;image${startIdx}&gt;</code>–<code>&lt;image${endIdx}&gt;</code>) to reference it. Order is preserved in the API request.`
          : `Insert an image tag (<code>&lt;image${startIdx}&gt;</code>) to reference it. Order is preserved in the API request.`;
    }
    const source = state.references[0];
    $("#whole-source").hidden = state.mode !== "edit" || !source;
    if (source) {
      const { width, height } = sourceDimensions(source);
      $("#match-source").textContent =
        `Match source · ${width} × ${height}` +
        (width !== source.width || height !== source.height
          ? " (adjusted)"
          : "");
    }
    renderReferences($("#references"), state.references, offset, {
      insert: (index) => insertAtCaret(prompt, `<image${index + offset + 1}>`),
      move: (index, delta) => {
        const target = index + delta;
        if (
          index < 0 ||
          index >= state.references.length ||
          target < 0 ||
          target >= state.references.length ||
          target === index
        )
          return;
        const previous = [...ordered()];
        const [moved] = state.references.splice(index, 1);
        state.references.splice(target, 0, moved);
        rebind(previous);
        renderRefs();
        ctx.scheduleRefresh();
      },
      remove: (index) => {
        const previous = [...ordered()];
        releaseReference(state.references.splice(index, 1)[0]);
        rebind(previous);
        renderRefs();
        ctx.scheduleRefresh();
      },
      source: (index) =>
        ctx.loadSource(
          state.references[index].blob,
          state.references[index].name,
        ),
      compress: (index) => compressionDialog(index),
      update: (index, patch) => {
        Object.assign(state.references[index], patch);
        renderRefs();
        ctx.scheduleRefresh();
      },
      helper: (index) =>
        insertAtCaret(
          prompt,
          "\n" +
            roleInstruction(
              state.references[index].role || "",
              `<image${index + offset + 1}>`,
            ) +
            "\n",
        ),
      uses: (index) => promptUses(index + offset),
      find: (index) => {
        const bindings = referenceBindings();
        const areas =
          runControls.kind === "variants"
            ? [prompt, negative, variants]
            : [prompt, negative];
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
      const reserved = !useAsSource && state.mode === "inpaint" ? 2 : 0;
      if (state.references.length + count + reserved > 10)
        throw new Error(
          "At most ten references, including inpaint source and guide.",
        );
    };
    try {
      checkSlots(files.length);
      for (const file of files)
        loaded.push(await loadReference(file, file.name));
      checkSlots(loaded.length);
      validateReferences([...state.references, ...loaded]);
      if (useAsSource) {
        const previous = ordered().slice();
        state.references.unshift(...loaded);
        rebind(previous);
        ctx.setMode("edit");
      } else {
        state.references.push(...loaded);
        renderRefs();
        ctx.scheduleRefresh();
      }
    } catch (error) {
      loaded.forEach(releaseReference);
      throw error;
    }
  }

  async function receiveWorkspaceFiles(files: File[]) {
    if (state.mode === "inpaint" && !editor.loaded && files.length) {
      const [source, ...additional] = files;
      await ctx.loadSource(source, source.name);
      if (additional.length) await addFiles(additional);
    } else await addFiles(files);
  }

  async function runAutoFitReferences() {
    if (state.autoFitting || !state.references.length) return;
    const snapshotRefs = [...state.references];
    const helper = $("#reference-budget-helper");
    const buttons = [
      $<HTMLButtonElement>("#auto-fit-references"),
      $<HTMLButtonElement>("#validation-auto-fit"),
    ];
    const originalLabels = buttons.map(
      (btn) => btn.textContent || "Auto-fit 10 MB",
    );
    state.autoFitting = true;
    for (const btn of buttons) {
      btn.disabled = true;
      btn.textContent = "Auto-fitting references…";
    }
    helper.setAttribute("aria-busy", "true");
    try {
      const rawBase = ctx.rawInput();
      let guideRefs: Reference[] = [];
      let instructionPrefix = "";
      if (state.mode === "inpaint" && editor.loaded) {
        try {
          const padding = Number($<HTMLInputElement>("#crop-padding").value),
            feather = Number($<HTMLInputElement>("#mask-feather").value);
          const crop =
            $<HTMLInputElement>("#crop-mask").checked && !ctx.expansion();
          const value = await preparationCache.get(editor, {
            width: rawBase.width,
            height: rawBase.height,
            crop,
            padding,
            feather,
            expansion: ctx.expansion(),
          });
          guideRefs = value.references;
          instructionPrefix = `${$<HTMLTextAreaElement>("#inpaint-instruction").value}\n${regionInstructions(editor, !!ctx.expansion())}\nRequested edit: `;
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
          basePrompt = compilePrompt(
            instructionPrefix + rawBase.prompt,
            bindings,
          );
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
        state.references.length !== snapshotRefs.length ||
        state.references.some((r, i) => r !== snapshotRefs[i]);
      if (mutated) {
        result.references.forEach((candidate, i) => {
          if (candidate !== snapshotRefs[i]) releaseReference(candidate);
        });
        toast(
          "References changed while auto-fitting; no changes were applied.",
        );
        return;
      }
      for (let i = 0; i < state.references.length; i++) {
        if (result.references[i] !== state.references[i]) {
          const live = state.references[i];
          const next = {
            ...result.references[i],
            alias: live.alias,
            role: live.role,
          };
          releaseReference(live);
          state.references[i] = next;
        }
      }
      renderRefs();
      ctx.scheduleRefresh();
      if (result.fitted && result.changedCount > 0) {
        toast(
          `Auto-fit complete: ${ctx.bytesLabel(result.beforeBytes)} → ${ctx.bytesLabel(result.afterBytes)} (${result.changedCount} of ${state.references.length} references updated).`,
        );
      } else if (!result.fitted && result.changedCount > 0) {
        toast(
          `Reduced payload from ${ctx.bytesLabel(result.beforeBytes)} to ${ctx.bytesLabel(result.afterBytes)} (${result.changedCount} updated), but request still exceeds 10 MB.`,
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
      state.autoFitting = false;
      buttons.forEach((btn, i) => {
        btn.disabled = false;
        btn.textContent = originalLabels[i];
      });
      helper.removeAttribute("aria-busy");
      ctx.scheduleRefresh();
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

  for (const name of ["dragenter", "dragover"])
    $("#empty-state").addEventListener(name, (event) => {
      event.preventDefault();
      $("#empty-state").classList.add("dragging");
    });
  for (const name of ["dragleave", "drop"])
    $("#empty-state").addEventListener(name, (event) => {
      event.preventDefault();
      $("#empty-state").classList.remove("dragging");
      if (name !== "drop") return;
      const files = Array.from((event as DragEvent).dataTransfer?.files || []);
      if (state.mode !== "generate" || !files.length) {
        void receiveWorkspaceFiles(files).catch((error) =>
          toast(String(error), true),
        );
        return;
      }
      const body = ctx.dialog(
        files.length === 1
          ? files[0].name
          : `Use ${files.length} dropped images`,
      );
      const choose = (label: string, asSource: boolean) =>
        button(label, async () => {
          await addFiles(files, asSource);
          $<HTMLDialogElement>("#content-dialog").close();
        });
      body.append(
        choose("Use as reference", false),
        choose("Edit this image", true),
      );
    });

  $("#auto-fit-references").addEventListener("click", () => {
    void runAutoFitReferences();
  });
  $("#validation-auto-fit").addEventListener("click", () => {
    void runAutoFitReferences();
  });

  $("#match-source").addEventListener("click", () => {
    const source = state.references[0];
    if (state.mode !== "edit" || !source) return;
    settings.write({ ...ctx.rawInput(), ...sourceDimensions(source) });
    ctx.scheduleRefresh();
  });

  return {
    ordered,
    rebind,
    referenceBindings,
    promptUses,
    renderRefs,
    addFiles,
  };
}
