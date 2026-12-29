import {
  ASPECTS,
  DEFAULTS,
  type DeliveryPolicy,
  type Input,
} from "../api/contract";
import type { RunControls } from "./run-controls";
import { $, toast } from "../lib/dom";

const CANVAS_PRESETS: Record<string, [number, number]> = {
  "512x512": [512, 512],
  "1024x1024": [1024, 1024],
  ...ASPECTS,
};

function matchingCanvasPreset(width: number, height: number): string {
  for (const [key, [w, h]] of Object.entries(CANVAS_PRESETS))
    if (w === width && h === height) return key;
  return "custom";
}

function sizeTierLabel(width: number, height: number): string {
  const max = Math.max(width, height);
  if (max <= 512) return "DRAFT";
  if (max <= 1024) return "1K";
  return "2K";
}

export class SettingsPanel {
  private root: HTMLElement;
  private change: () => void;
  private importedCfg?: number;
  private turbo = false;
  private readonly cache = $<HTMLInputElement>("#kv-cache");
  private baseSteps = String(DEFAULTS.num_inference_steps);

  constructor(
    root: HTMLElement,
    change: () => void,
    private runs: RunControls,
    private notify: (message: string, error?: boolean) => void = toast,
  ) {
    this.root = root;
    this.change = change;

    const settingIds = [
      "width",
      "height",
      "steps",
      "seed",
      "format",
      "quality",
      "transparent",
      "transparent-prompt-wrap",
      "cfg",
      "ref-resolution",
      "delivery-policy",
    ];

    for (const id of settingIds) {
      const el = $<HTMLElement>(`#${id}`, root);
      const handler = () => {
        if (id === "cfg") this.importedCfg = undefined;
        if (id === "ref-resolution") this.pruneCustomRefResolution();
        if (id === "transparent" && this.checked("transparent"))
          this.ensureTransparentFormat();
        if (id === "width" || id === "height") {
          this.set(
            "aspect",
            matchingCanvasPreset(
              Number(this.value("width")),
              Number(this.value("height")),
            ),
          );
        }
        this.sync();
        this.change();
      };
      if (el.tagName === "SELECT" || (el as HTMLInputElement).type === "checkbox") {
        el.addEventListener("change", handler);
      } else {
        el.addEventListener("input", handler);
      }
    }

    $("#aspect", root).addEventListener("change", () => {
      const size = CANVAS_PRESETS[this.value("aspect")];
      if (size) {
        this.set("width", size[0]);
        this.set("height", size[1]);
      }
      this.sync();
      this.change();
    });

    for (const preset of root.querySelectorAll<HTMLButtonElement>(".step-preset")) {
      preset.addEventListener("click", (event) => {
        event.preventDefault();
        if (this.turbo) return;
        const steps = preset.dataset.steps;
        if (!steps) return;
        this.baseSteps = steps;
        this.set("steps", steps);
        this.sync();
        this.change();
      });
    }

    $("#random-seed", root).addEventListener("click", () => {
      this.set("seed", "-1");
      this.sync();
      this.change();
    });

    this.cache.addEventListener("change", this.change);

    this.set(
      "aspect",
      matchingCanvasPreset(
        Number(this.value("width")),
        Number(this.value("height")),
      ),
    );
    this.sync();
  }

  private value(id: string): string {
    return $<HTMLInputElement>(`#${id}`, this.root).value;
  }

  private checked(id: string): boolean {
    return $<HTMLInputElement>(`#${id}`, this.root).checked;
  }

  private set(id: string, value: string | number) {
    $<HTMLInputElement>(`#${id}`, this.root).value = String(value);
  }

  private ensureTransparentFormat() {
    if (this.value("format") !== "jpeg") return;
    this.set("format", "png");
    this.notify("Switched format to PNG for transparent background.");
  }

  read(): Omit<Input, "prompt" | "images" | "negative_prompt"> {
    const transparent = this.checked("transparent");
    const deliveryPolicy = this.value("delivery-policy") as DeliveryPolicy;
    return {
      width: Number(this.value("width")),
      height: Number(this.value("height")),
      num_inference_steps: this.turbo ? 8 : Number(this.value("steps")),
      num_images: this.runs.imageCount,
      seed: this.value("seed"),
      output_format: this.value("format") as Input["output_format"],
      quality: Number(this.value("quality")),
      transparent,
      ...(transparent && !this.checked("transparent-prompt-wrap")
        ? { transparent_prompt_wrap: false }
        : {}),
      true_cfg_scale: this.cfgValue(),
      output_resolution: Number(this.value("ref-resolution")),
      ...(deliveryPolicy !== "fit" ? { delivery_policy: deliveryPolicy } : {}),
      use_kv_cache: this.cache.checked,
    };
  }

  private setRefResolution(value: number) {
    const select = $<HTMLSelectElement>("#ref-resolution", this.root);
    const existing = select.querySelector<HTMLOptionElement>(
      'option[data-custom-resolution="true"]',
    );
    const str = String(value);
    const hasStandard = Array.from(select.options).some(
      (opt) => opt !== existing && opt.value === str,
    );
    if (
      !hasStandard &&
      Number.isInteger(value) &&
      value >= 512 &&
      value <= 2048 &&
      value % 64 === 0
    ) {
      const option = existing ?? document.createElement("option");
      option.dataset.customResolution = "true";
      option.value = str;
      option.textContent = `${value} × ${value} (imported)`;
      if (!existing) select.append(option);
    } else {
      existing?.remove();
    }
    select.value = str;
  }

  private pruneCustomRefResolution() {
    const select = $<HTMLSelectElement>("#ref-resolution", this.root);
    const custom = select.querySelector<HTMLOptionElement>(
      'option[data-custom-resolution="true"]',
    );
    if (custom && select.value !== custom.value) custom.remove();
  }

  write(input: Input) {
    this.runs.setImageCount(input.num_images);
    if (!this.turbo) this.baseSteps = String(input.num_inference_steps);
    const fields: Record<string, unknown> = {
      width: input.width,
      height: input.height,
      steps: this.turbo ? 8 : input.num_inference_steps,
      seed: input.seed,
      format: input.output_format,
      quality: input.quality,
      "delivery-policy": input.delivery_policy ?? "fit",
    };
    for (const [id, value] of Object.entries(fields))
      this.set(id, String(value));
    this.setRefResolution(input.output_resolution);
    this.set("cfg", input.true_cfg_scale);
    this.importedCfg =
      Number(this.value("cfg")) === input.true_cfg_scale
        ? undefined
        : input.true_cfg_scale;
    $<HTMLInputElement>("#transparent", this.root).checked = input.transparent;
    $<HTMLInputElement>("#transparent-prompt-wrap", this.root).checked =
      input.transparent_prompt_wrap !== false;
    this.cache.checked = input.use_kv_cache;
    this.set("aspect", matchingCanvasPreset(input.width, input.height));
    this.sync();
  }

  reset() {
    this.write(DEFAULTS);
    this.change();
  }

  setTurbo(enabled: boolean) {
    if (this.turbo === enabled) return;
    if (enabled) this.baseSteps = this.value("steps");
    this.turbo = enabled;
    this.set("steps", enabled ? 8 : this.baseSteps);
    $<HTMLInputElement>("#steps", this.root).readOnly = enabled;
    $("#turbo-steps-note", this.root).hidden = !enabled;
    this.sync();
  }

  separateJobs(): boolean {
    return this.runs.separateJobs();
  }

  enableNegative() {
    if (this.cfgValue() <= 1) {
      this.importedCfg = undefined;
      this.set("cfg", 2);
      this.sync();
      this.change();
    }
  }

  setTransparent(enabled: boolean) {
    const toggle = $<HTMLInputElement>("#transparent", this.root);
    if (toggle.checked === enabled) return;
    toggle.checked = enabled;
    if (enabled) this.ensureTransparentFormat();
    this.sync();
    this.change();
  }

  private cfgValue(): number {
    return this.importedCfg ?? Number(this.value("cfg"));
  }

  private sync() {
    $("#step-presets", this.root).hidden = this.turbo;
    const currentSteps = this.value("steps");
    for (const preset of this.root.querySelectorAll<HTMLButtonElement>(".step-preset")) {
      const pressed = !this.turbo && preset.dataset.steps === currentSteps;
      preset.setAttribute("aria-pressed", String(pressed));
      preset.classList.toggle("active", pressed);
    }

    const transparentOn = this.checked("transparent");
    const wrapField = $("#transparent-wrap-field", this.root);
    wrapField.hidden = !transparentOn;
    $<HTMLInputElement>("#transparent-prompt-wrap", this.root).disabled = !transparentOn;

    $("#cfg-output", this.root).textContent =
      this.importedCfg === undefined
        ? this.cfgValue().toFixed(1)
        : String(this.importedCfg);

    const imported = $("#cfg-import-note", this.root);
    imported.hidden = this.importedCfg === undefined;
    imported.textContent =
      this.importedCfg === undefined
        ? ""
        : `Imported CFG ${this.importedCfg} preserved (move slider to replace).`;

    $<HTMLInputElement>("#quality", this.root).disabled =
      this.value("format") === "png" ||
      (this.value("format") === "webp" && transparentOn);

    const inactive = this.cfgValue() <= 1;
    $("#negative-field").hidden = inactive;
    $("#negative-enable").hidden = !inactive;
    $("#negative-hint").hidden = !inactive;

    // Update live stage telemetry
    const telemetry = document.querySelector("#stage-telemetry");
    if (telemetry) {
      const w = Number(this.value("width")) || 1024;
      const h = Number(this.value("height")) || 1024;
      const fmt = this.value("format").toUpperCase();
      const steps = this.turbo ? 8 : Number(this.value("steps")) || 8;
      telemetry.textContent = `STAGE · ${w} × ${h} · ${sizeTierLabel(w, h)} · ${fmt}${transparentOn ? " RGBA" : ""} · ${steps} STEPS`;
    }
  }
}
