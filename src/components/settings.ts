import {
  ASPECTS,
  DEFAULTS,
  type DeliveryPolicy,
  type Input,
} from "../api/contract";
import type { RunControls } from "./run-controls";
import { $, toast } from "../lib/dom";

const QUICK_SIZES: Record<string, [number, number, string]> = {
  "512x512": [512, 512, "512 × 512 · draft"],
  "1024x1024": [1024, 1024, "1024 × 1024 · 1K"],
};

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
    root.innerHTML = `
    <label class="field">Canvas size<select id="aspect"><option value="custom">Custom dimensions</option><optgroup label="Quick sizes">${Object.entries(
      QUICK_SIZES,
    )
      .map(
        ([value, [, , label]]) => `<option value="${value}">${label}</option>`,
      )
      .join("")}</optgroup><optgroup label="2K native ratios">${Object.entries(
      ASPECTS,
    )
      .map(
        ([ratio, size]) =>
          `<option value="${ratio}">${ratio} · ${size[0]} × ${size[1]}</option>`,
      )
      .join("")}</optgroup></select></label>
    <div class="field-row"><label class="field">Width<input id="width" type="number" value="1024" min="256" max="4096" step="32"></label><span class="times">×</span><label class="field">Height<input id="height" type="number" value="1024" min="256" max="4096" step="32"></label></div>
    <label class="field">Steps<input id="steps" type="number" value="8" min="1" max="100"><span id="step-presets" class="step-presets"><button type="button" class="step-preset" data-steps="25" aria-pressed="false">Fast · 25</button><button type="button" class="step-preset" data-steps="40" aria-pressed="false">Quality · 40</button></span><small id="turbo-steps-note" hidden>Turbo uses its fixed 8-step schedule</small></label>
    <label class="field">Seed<span class="input-action"><input id="seed" type="text" inputmode="numeric" value="-1" autocomplete="off"><button id="random-seed" type="button" title="Use random seed" aria-label="Use random seed">⤨</button></span><small>-1 chooses a random seed</small></label>
    <div class="field-row"><label class="field">Format<select id="format"><option value="png">PNG</option><option value="webp">WebP</option><option value="jpeg">JPEG</option></select></label><label class="field">Quality<input id="quality" type="number" min="1" max="100" value="95"></label></div>
    <label class="switch-field"><span>Transparent background<small>Prompt the model for RGBA output</small></span><input id="transparent" type="checkbox" role="switch"></label>
    <label id="transparent-wrap-field" class="switch-field switch-sub" hidden><span>Wrap prompt for RGBA<small>Adds transparency framing around your prompt</small></span><input id="transparent-prompt-wrap" type="checkbox" role="switch" checked></label>
    <details class="advanced" open><summary>Model controls <span>⌄</span></summary>
      <label class="field cfg-control"><span>True CFG scale <output id="cfg-output">1.0</output></span><input id="cfg" type="range" min="1" max="4" step="0.1" value="1"><small>1–4 · above 1 adds a second transformer pass</small><small id="cfg-import-note" hidden></small></label>
      <label class="field">Reference processing<select id="ref-resolution"><option value="512">512 · lower memory</option><option value="1024" selected>1024 · default</option><option value="2048">2048 · more detail</option></select><small>Independent of output dimensions</small></label>
      <label class="field">Delivery policy<select id="delivery-policy"><option value="fit" selected>fit · auto-fit within 8 MB</option><option value="strict">strict · fail if over 8 MB</option><option value="lossless_only">lossless_only · no lossy fallback</option><option value="no_resize">no_resize · keep dimensions</option><option value="no_partial">no_partial · all or nothing</option></select><small>How the worker handles responses near the 8 MB inline limit</small></label>
    </details>`;
    root.addEventListener("input", (event) => {
      const target = event.target as HTMLElement;
      if (target.id === "cfg")
        this.importedCfg = undefined;
      if (target.id === "ref-resolution")
        this.pruneCustomRefResolution();
      if (target.id === "transparent" && this.checked("transparent"))
        this.ensureTransparentFormat();
      this.sync();
      this.change();
    });
    $("#aspect", root).addEventListener("change", () => {
      const size = CANVAS_PRESETS[this.value("aspect")];
      if (size) {
        this.set("width", size[0]);
        this.set("height", size[1]);
      }
      this.change();
    });
    for (const dimension of ["width", "height"])
      $(`#${dimension}`, root).addEventListener("input", () =>
        this.set(
          "aspect",
          matchingCanvasPreset(
            Number(this.value("width")),
            Number(this.value("height")),
          ),
        ),
      );
    for (const preset of root.querySelectorAll<HTMLButtonElement>(".step-preset"))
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
    $("#random-seed", root).addEventListener("click", () => {
      this.set("seed", "-1");
      this.change();
    });
    this.cache.addEventListener("input", this.change);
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
    for (const preset of this.root.querySelectorAll<HTMLButtonElement>(".step-preset"))
      preset.setAttribute(
        "aria-pressed",
        String(!this.turbo && preset.dataset.steps === currentSteps),
      );
    $("#transparent-wrap-field", this.root).hidden = !this.checked("transparent");
    $("#cfg-output", this.root).textContent =
      this.importedCfg === undefined
        ? this.cfgValue().toFixed(1)
        : String(this.importedCfg);
    const imported = $("#cfg-import-note", this.root);
    imported.hidden = this.importedCfg === undefined;
    imported.textContent =
      this.importedCfg === undefined
        ? ""
        : `Imported CFG ${this.importedCfg} is preserved. Move the 1–4 slider to replace it.`;
    $<HTMLInputElement>("#quality", this.root).disabled =
      this.value("format") === "png" ||
      (this.value("format") === "webp" && this.checked("transparent"));
    const inactive = this.cfgValue() <= 1;
    $("#negative-field").hidden = inactive;
    $("#negative-enable").hidden = !inactive;
    $("#negative-hint").hidden = !inactive;
  }
}
