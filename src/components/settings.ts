import { ASPECTS, DEFAULTS, type Input } from "../api/contract";
import type { RunControls } from "./run-controls";
import { $ } from "../lib/dom";

export class SettingsPanel {
  private root: HTMLElement;
  private change: () => void;
  private importedCfg?: number;
  private turbo = false;
  private readonly cache = $<HTMLInputElement>("#kv-cache");
  private baseSteps = String(DEFAULTS.num_inference_steps);
  constructor(root: HTMLElement, change: () => void, private runs: RunControls) {
    this.root = root;
    this.change = change;
    root.innerHTML = `
    <label class="field">Canvas size<select id="aspect"><option value="custom">Custom dimensions</option>${Object.entries(
      ASPECTS,
    )
      .map(
        ([ratio, size]) =>
          `<option value="${ratio}">${ratio} · ${size[0]} × ${size[1]}</option>`,
      )
      .join("")}</select></label>
    <div class="field-row"><label class="field">Width<input id="width" type="number" value="1024" min="256" max="4096" step="32"></label><span class="times">×</span><label class="field">Height<input id="height" type="number" value="1024" min="256" max="4096" step="32"></label></div>
    <label class="field">Steps<input id="steps" type="number" value="8" min="1" max="100"><small id="turbo-steps-note" hidden>Turbo uses its fixed 8-step schedule</small></label>
    <label class="field">Seed<span class="input-action"><input id="seed" type="text" inputmode="numeric" value="-1" autocomplete="off"><button id="random-seed" type="button" title="Use random seed" aria-label="Use random seed">⤨</button></span><small>-1 chooses a random seed</small></label>
    <div class="field-row"><label class="field">Format<select id="format"><option value="png">PNG</option><option value="webp">WebP</option><option value="jpeg">JPEG</option></select></label><label class="field">Quality<input id="quality" type="number" min="1" max="100" value="95"></label></div>
    <label class="switch-field"><span>Transparent background<small>Prompt the model for RGBA output</small></span><input id="transparent" type="checkbox" role="switch"></label>
    <details class="advanced" open><summary>Model controls <span>⌄</span></summary>
      <label class="field cfg-control"><span>True CFG scale <output id="cfg-output">1.0</output></span><input id="cfg" type="range" min="1" max="4" step="0.1" value="1"><small>1–4 · above 1 adds a second transformer pass</small><small id="cfg-import-note" hidden></small></label>
      <label class="field">Reference processing<select id="ref-resolution"><option value="512">512 · lower memory</option><option value="1024" selected>1024 · default</option><option value="2048">2048 · more detail</option></select><small>Independent of output dimensions</small></label>
    </details>`;
    root.addEventListener("input", (event) => {
      if ((event.target as HTMLElement).id === "cfg")
        this.importedCfg = undefined;
      this.sync();
      this.change();
    });
    $("#aspect", root).addEventListener("change", () => {
      const size = ASPECTS[this.value("aspect")];
      if (size) {
        this.set("width", size[0]);
        this.set("height", size[1]);
      }
      this.change();
    });
    for (const dimension of ["width", "height"])
      $(`#${dimension}`, root).addEventListener("input", () =>
        this.set("aspect", "custom"),
      );
    $("#random-seed", root).addEventListener("click", () => {
      this.set("seed", "-1");
      this.change();
    });
    this.cache.addEventListener("input", this.change);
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
  read(): Omit<Input, "prompt" | "images" | "negative_prompt"> {
    return {
      width: Number(this.value("width")),
      height: Number(this.value("height")),
      num_inference_steps: this.turbo ? 8 : Number(this.value("steps")),
      num_images: this.runs.imageCount,
      seed: this.value("seed"),
      output_format: this.value("format") as Input["output_format"],
      quality: Number(this.value("quality")),
      transparent: this.checked("transparent"),
      true_cfg_scale: this.cfgValue(),
      output_resolution: Number(this.value("ref-resolution")),
      use_kv_cache: this.cache.checked,
    };
  }
  write(input: Input) {
    this.runs.setImageCount(input.num_images);
    const fields: Record<string, unknown> = {
      width: input.width,
      height: input.height,
      steps: this.turbo ? 8 : input.num_inference_steps,
      seed: input.seed,
      format: input.output_format,
      quality: input.quality,
      "ref-resolution": input.output_resolution,
    };
    for (const [id, value] of Object.entries(fields))
      this.set(id, String(value));
    this.set("cfg", input.true_cfg_scale);
    this.importedCfg =
      Number(this.value("cfg")) === input.true_cfg_scale
        ? undefined
        : input.true_cfg_scale;
    $<HTMLInputElement>("#transparent", this.root).checked = input.transparent;
    this.cache.checked = input.use_kv_cache;
    this.set("aspect", "custom");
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
    this.sync();
    this.change();
  }
  private cfgValue(): number {
    return this.importedCfg ?? Number(this.value("cfg"));
  }
  private sync() {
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
