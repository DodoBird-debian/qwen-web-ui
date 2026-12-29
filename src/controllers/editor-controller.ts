import type { StudioServices } from "../app/context";
import { bindShortcuts } from "../components/shortcuts";
import type { Tool } from "../editor/mask-editor";
import {
  expandedPlacement,
  extendToRatio,
  type Expansion,
} from "../editor/outpaint";
import { $, button, download, node, toast } from "../lib/dom";
import { loadReference, releaseReference } from "../references/images";

export interface EditorControllerContext {
  studio: StudioServices;
  ordered: () => { id: string }[];
  rebind: (previous: { id: string }[]) => void;
  setMode: (mode: "generate" | "edit" | "inpaint") => void;
  renderMode: () => void;
  scheduleRefresh: () => void;
  refreshNow: () => Promise<void>;
  dialog: (title: string) => HTMLElement;
  canGenerateShortcut: () => boolean;
}

export function bindEditorController(ctx: EditorControllerContext) {
  const { studio } = ctx;
  const { state, ribbon, settings, editor, imageHistory } = studio;

  function expansion(): Expansion | undefined {
    if (
      state.mode !== "inpaint" ||
      !$<HTMLInputElement>("#outpaint-enabled").checked
    )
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

  function renderOutpaintPreview() {
    const e = expansion();
    if (!e || !editor.loaded) return;
    const p = expandedPlacement(editor.source.width, editor.source.height, e),
      c = $<HTMLCanvasElement>("#outpaint-preview");
    const scale = Math.min(1, 320 / p.canvasWidth, 180 / p.canvasHeight);
    c.width = Math.max(1, Math.round(p.canvasWidth * scale));
    c.height = Math.max(1, Math.round(p.canvasHeight * scale));
    const canvasCtx = c.getContext("2d")!;
    canvasCtx.fillStyle = "#646b68";
    canvasCtx.fillRect(0, 0, c.width, c.height);
    canvasCtx.drawImage(
      editor.source,
      p.x * scale,
      p.y * scale,
      p.width * scale,
      p.height * scale,
    );
    canvasCtx.strokeStyle = "#1D4ED8";
    canvasCtx.strokeRect(
      p.x * scale,
      p.y * scale,
      p.width * scale,
      p.height * scale,
    );
    $("#outpaint-size").textContent =
      `Final canvas ${p.canvasWidth} × ${p.canvasHeight}. Worker ${settings.read().width} × ${settings.read().height}; fitted without stretching. ${p.canvasWidth > settings.read().width || p.canvasHeight > settings.read().height ? "Extension detail will be generated at a smaller working scale." : ""}`;
  }

  function selectTool(tool: Tool) {
    if (editor.drawing) return;
    editor.tool = tool;
    document.querySelectorAll<HTMLElement>("[data-tool]").forEach((item) => {
      const active = item.dataset.tool === tool;
      item.classList.toggle("active", active);
      item.setAttribute("aria-pressed", String(active));
    });
    editor.updateCursor();
  }

  async function loadSource(blob: Blob, name = "Source", paintOnly = false) {
    const selection = editor.beginSourceLoad();
    const reference = await loadReference(blob, name);
    try {
      const previous = ctx.ordered();
      if (!(await editor.load(reference.blob, undefined, selection))) return;
      if (paintOnly) $<HTMLInputElement>("#outpaint-enabled").checked = false;
      $<HTMLSelectElement>("#canvas-zoom").value = "1";
      ctx.rebind(previous);
      ctx.setMode("inpaint");
    } finally {
      releaseReference(reference);
    }
  }

  async function chooseSource() {
    const body = ctx.dialog("Choose an edit source");
    const grid = node("div", "source-picker");
    body.append(grid);
    const urls: string[] = [];
    const entries = [
      ...state.references.map((ref) => ({
        blob: ref.blob,
        name: ref.alias || ref.name,
      })),
      ...(await imageHistory.sources()),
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
    $<HTMLDialogElement>("#content-dialog").addEventListener(
      "close",
      () => {
        urls.forEach((url) => URL.revokeObjectURL(url));
      },
      { once: true },
    );
  }

  $("#open-outpaint").addEventListener("click", () => {
    $<HTMLInputElement>("#outpaint-enabled").checked = true;
    ctx.setMode("inpaint");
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
      ctx.scheduleRefresh();
    } catch (e) {
      toast(String(e), true);
    }
  });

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
  ]) {
    $("#" + id).addEventListener("input", () => {
      if (
        id === "outpaint-enabled" &&
        $<HTMLInputElement>("#outpaint-enabled").checked &&
        state.mode !== "inpaint"
      ) {
        ribbon.selectTab("edit");
        ctx.setMode("inpaint");
        return;
      }
      ctx.renderMode();
      ctx.scheduleRefresh();
    });
  }

  for (const element of document.querySelectorAll<HTMLElement>("[data-tool]")) {
    element.addEventListener("click", () =>
      selectTool(element.dataset.tool as Tool),
    );
  }

  $<HTMLInputElement>("#brush-size").addEventListener("input", (event) => {
    editor.brushSize = Number((event.target as HTMLInputElement).value);
    $("#brush-output").textContent = String(editor.brushSize);
    editor.updateCursor();
  });

  $("#canvas-viewport").addEventListener("editorzoom", (event) => {
    const select = $<HTMLSelectElement>("#canvas-zoom");
    select.querySelector("[data-custom-zoom]")?.remove();
    const value = String((event as CustomEvent<number>).detail);
    if (![...select.options].some((option) => option.value === value)) {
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

  for (const action of ["undo", "redo", "clear", "invert"] as const) {
    $(`#mask-${action}`).addEventListener("click", () => editor[action]());
  }

  bindShortcuts({
    editor,
    selectTool,
    selectMode: (index) => {
      const selectors = [
        '[data-mode="generate"]',
        '[data-mode="edit"]',
        '[data-mode="inpaint"]',
        "#open-outpaint",
      ];
      $(selectors[index]).click();
    },
    resizeBrush: (delta) => {
      const size = $<HTMLInputElement>("#brush-size");
      size.value = String(Math.max(2, Math.min(500, editor.brushSize + delta)));
      size.dispatchEvent(new Event("input", { bubbles: true }));
    },
    generate: async () => {
      if (!ctx.canGenerateShortcut()) return;
      (document.activeElement as HTMLElement | null)?.blur();
      await ctx.refreshNow();
      $<HTMLButtonElement>("#generate").click();
    },
  });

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
    if (editor.loaded) {
      editor
        .exportMask()
        .then((blob) => download(blob, "edit-mask.png"))
        .catch((error) => toast(String(error), true));
    }
  });

  return {
    expansion,
    renderOutpaintPreview,
    loadSource,
    chooseSource,
  };
}
