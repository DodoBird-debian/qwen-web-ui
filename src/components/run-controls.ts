import {
  planSeries,
  planGrid,
  planPromptVariants,
  type Axis,
  type GenerationPlan,
} from "../generation/plan";
import type { Input } from "../api/contract";
import { $, button } from "../lib/dom";

const draftFields = [
  "run-kind",
  "image-count",
  "series-total",
  "series-batch",
  "grid-x",
  "grid-y",
  "grid-x-values",
  "grid-y-values",
  "grid-batch",
  "prompt-variants",
];

export class RunControls {
  private turbo = false;
  private baseGrid?: string[];

  constructor(
    private root: HTMLElement,
    change: () => void,
  ) {
    const presetsWrap = $("#image-presets", root);
    presetsWrap.replaceChildren();
    for (const count of [1, 4, 10, 20]) {
      const preset = button(
        `${count}`,
        () => {
          this.setVal("run-kind", count > 4 ? "series" : "single");
          this.setVal("series-total", String(count));
          this.setVal("series-batch", "4");
          this.setImageCount(Math.min(4, count));
          this.sync();
          change();
        },
        "seg-btn count-preset",
      );
      preset.dataset.count = String(count);
      preset.setAttribute("aria-label", `Create ${count} images`);
      preset.title =
        count > 4
          ? `${count} images, sequential requests of up to 4`
          : `${count} images in one request`;
      presetsWrap.append(preset);
    }

    const bind = (id: string, onEdit?: () => void) => {
      const el = document.querySelector<HTMLElement>(`#${id}`);
      if (!el) return;
      const fire = () => {
        onEdit?.();
        this.sync();
        change();
      };
      if (el.tagName === "SELECT" || (el as HTMLInputElement).type === "checkbox") {
        el.addEventListener("change", fire);
      } else {
        el.addEventListener("input", fire);
      }
    };

    bind("run-kind");
    bind("image-count");
    bind("separate-jobs");
    bind("series-total", () => {
      if (this.kind !== "series") this.setVal("run-kind", "series");
    });
    bind("series-batch", () => {
      if (this.kind !== "series") this.setVal("run-kind", "series");
    });
    for (const gridId of ["grid-x", "grid-x-values", "grid-y", "grid-y-values", "grid-batch"]) {
      bind(gridId, () => {
        if (this.kind !== "grid") this.setVal("run-kind", "grid");
      });
    }
    bind("prompt-variants");

    // Modal triggers for Prompt Variants and Batch Plan
    document.querySelector("#open-variants-btn")?.addEventListener("click", () => {
      $<HTMLDialogElement>("#variants-dialog").showModal();
    });
    document.querySelector("#variants-apply")?.addEventListener("click", () => {
      this.setVal("run-kind", "variants");
      this.sync();
      $<HTMLDialogElement>("#variants-dialog").close();
      change();
    });
    document.querySelector("#variants-disable")?.addEventListener("click", () => {
      this.setVal("run-kind", "single");
      this.sync();
      $<HTMLDialogElement>("#variants-dialog").close();
      change();
    });
    document.querySelector("#open-guide-instruction-btn")?.addEventListener("click", () => {
      $<HTMLDialogElement>("#guide-instruction-dialog").showModal();
    });
    document.querySelector("#batch-plan-open")?.addEventListener("click", () => {
      $<HTMLDialogElement>("#batch-plan-dialog").showModal();
    });

    this.sync();
  }

  private el<T extends HTMLElement = HTMLInputElement>(id: string): T {
    return $<T>(`#${id}`);
  }

  private value(id: string): string {
    return this.el<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(id).value;
  }

  private setVal(id: string, value: string) {
    this.el<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(id).value = value;
  }

  normal() {
    this.setVal("run-kind", "single");
    this.el<HTMLInputElement>("separate-jobs").checked = false;
    this.sync();
  }

  draft() {
    return {
      fields: draftFields.map((id) => this.value(id)),
      separate: this.separateJobs(),
    };
  }

  restoreDraft({ fields, separate }: ReturnType<RunControls["draft"]>) {
    draftFields.forEach((id, index) => {
      if (fields[index] !== undefined) this.setVal(id, fields[index]);
    });
    if (this.turbo) {
      if (this.value("grid-x") === "steps") {
        this.setVal("grid-x", "seed");
        this.setVal("grid-x-values", "100,101,102");
        if (this.value("grid-y") === "seed") this.setVal("grid-y", "cfg");
      }
      if (this.value("grid-y") === "steps") this.setVal("grid-y", "none");
    }
    this.el<HTMLInputElement>("separate-jobs").checked = separate;
    this.sync();
  }

  get kind() {
    return this.value("run-kind");
  }

  setTurbo(enabled: boolean) {
    if (enabled === this.turbo) return;
    const ids = ["grid-x", "grid-y", "grid-x-values", "grid-y-values"];
    if (enabled) this.baseGrid = ids.map((id) => this.value(id));
    this.turbo = enabled;
    document
      .querySelectorAll<HTMLOptionElement>('#grid-x option[value="steps"], #grid-y option[value="steps"]')
      .forEach((option) => (option.disabled = enabled));
    if (enabled) {
      if (this.value("grid-x") === "steps") {
        this.setVal("grid-x", "seed");
        this.setVal("grid-x-values", "100,101,102");
        if (this.value("grid-y") === "seed") this.setVal("grid-y", "cfg");
      }
      if (this.value("grid-y") === "steps") this.setVal("grid-y", "none");
    } else if (this.baseGrid) {
      ids.forEach((id, index) => this.setVal(id, this.baseGrid![index]));
    }
    this.sync();
  }

  get imageCount() {
    return Number(this.value("image-count"));
  }

  setImageCount(count: number) {
    if (!Number.isInteger(count) || count < 1 || count > 4) return;
    this.setVal("image-count", String(count));
    this.sync();
  }

  separateJobs() {
    return this.el<HTMLInputElement>("separate-jobs").checked;
  }

  private sync() {
    const kind = this.kind;
    this.el<HTMLSelectElement>("image-count").hidden = kind === "series";
    this.el<HTMLSelectElement>("image-count").disabled = kind !== "single";
    this.el<HTMLInputElement>("separate-jobs").disabled = kind !== "single";
    this.el<HTMLInputElement>("series-total").hidden = kind !== "series";
    this.el<HTMLSelectElement>("series-batch").hidden = kind !== "series";

    const count =
      kind === "single"
        ? this.imageCount
        : kind === "series"
          ? Number(this.value("series-total"))
          : undefined;

    this.root.querySelectorAll<HTMLElement>("[data-count]").forEach((item) => {
      const active = Number(item.dataset.count) === count;
      item.classList.toggle("active", active);
      item.setAttribute("aria-pressed", String(active));
    });

    const variantsBtn = document.querySelector<HTMLButtonElement>("#open-variants-btn");
    if (variantsBtn) {
      variantsBtn.classList.toggle("active", kind === "variants");
      variantsBtn.setAttribute("aria-pressed", String(kind === "variants"));
    }
  }

  plan(
    input: Input,
    negative: string,
    compileVariant: (value: string) => string,
  ): GenerationPlan | undefined {
    if (this.turbo) {
      input = { ...input, num_inference_steps: 8 };
      if (
        this.kind === "grid" &&
        [this.value("grid-x"), this.value("grid-y")].includes("steps")
      ) {
        throw new Error(
          "Turbo uses fixed 8 steps; compare CFG or seeds instead.",
        );
      }
    }
    if (this.kind === "single") return;
    if (this.kind === "variants")
      return planPromptVariants(
        input,
        this.value("prompt-variants"),
        compileVariant,
      );
    if (this.kind === "series")
      return planSeries(
        input,
        Number(this.value("series-total")),
        Number(this.value("series-batch")),
      );
    return planGrid(
      input,
      this.value("grid-x") as Axis,
      this.value("grid-x-values"),
      this.value("grid-y") as Axis | "none",
      this.value("grid-y-values"),
      negative,
      Number(this.value("grid-batch")),
    );
  }

  describe(
    input: Input,
    negative: string,
    separate: boolean,
    compileVariant: (value: string) => string,
  ) {
    const p = this.plan(
      { ...input, seed: input.seed === "-1" ? "0" : input.seed },
      negative,
      compileVariant,
    );
    const summary = $("#run-summary");
    const shown =
      p ||
      planSeries(
        { ...input, seed: input.seed === "-1" ? "0" : input.seed },
        input.num_images,
        separate ? 1 : 4,
      );
    const counts = shown.requests.map((request) => request.cells.length);
    summary.textContent = `${shown.cells.length} image${shown.cells.length === 1 ? "" : "s"} · ${shown.requests.length} request${shown.requests.length === 1 ? "" : "s"} · ${counts.join(" + ")}. ${input.seed === "-1" ? "One random starting seed on Start." : `Starting seed ${shown.baseSeed}.`}`;

    const composerSummary = document.querySelector("#composer-run-summary");
    if (composerSummary) {
      composerSummary.textContent = `${shown.cells.length} image${shown.cells.length === 1 ? "" : "s"} · ${counts.length} request${counts.length === 1 ? "" : "s"}${counts.length > 1 ? ` (${counts.join(" + ")})` : ""}`;
    }

    const planBtn = document.querySelector<HTMLButtonElement>("#batch-plan-open");
    if (planBtn) {
      planBtn.hidden = shown.requests.length <= 1;
      planBtn.textContent = `Plan (${counts.join("+")}) ▾`;
    }

    const requests = $("#batch-plan");
    const detail = $("#batch-details");
    requests.replaceChildren();
    const describeRequest = (index: number) => {
      requests
        .querySelectorAll("button")
        .forEach((item, i) => item.setAttribute("aria-pressed", String(i === index)));
      const request = shown.requests[index];
      detail.textContent =
        `Request ${index + 1}: ${request.cells.length} image${request.cells.length === 1 ? "" : "s"} · ${input.seed === "-1" ? "seeds resolved on Start" : `seeds ${request.cells.map((cell) => cell.input.seed).join(", ")}`} · ${request.bytes.toLocaleString()} bytes. Preview only.` +
        (this.kind === "variants" ? `\n${request.cells[0].input.prompt}` : "");
    };
    shown.requests.forEach((request, index) => {
      const chip = button(
        `${index + 1} · ${request.cells.length} image${request.cells.length === 1 ? "" : "s"}`,
        () => describeRequest(index),
        "planned-request",
      );
      chip.setAttribute(
        "aria-label",
        `Preview request ${index + 1}: ${request.cells.length} images`,
      );
      requests.append(chip);
    });
    describeRequest(0);
    return p;
  }
}
