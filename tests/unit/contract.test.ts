import { describe, expect, it } from "vitest";
import {
  DEFAULTS,
  effectivePrompt,
  normalizeInput,
  prepare,
  MAX_SEED,
  MAX_REQUEST_BYTES,
  nextSeed,
  workerTrim,
} from "../../src/api/contract";
import { WorkerError, workerOutput } from "../../src/api/runpod";
import { json, parseJson } from "../../src/api/json";
const valid = () => ({ ...DEFAULTS, prompt: "A ceramic fox" });
describe("worker request contract", () => {
  it.each(["\u0085", "\u001c", "\u001d", "\u001e", "\u001f", " \u0085\n\u001c "])(
    "rejects worker whitespace-only prompts before submission: %j",
    (prompt) => expect(() => prepare({ prompt })).toThrow("prompt"),
  );
  it("uses Python whitespace normalization without discarding BOM", () => {
    expect(normalizeInput({ prompt: "\u0085\u001c A vase \u001f" }).prompt).toBe("A vase");
    expect(workerTrim("\ufeffA vase\ufeff")).toBe("\ufeffA vase\ufeff");
    expect(normalizeInput({ prompt: "\ufeff" }).prompt).toBe("\ufeff");
    expect(normalizeInput({ prompt: "A vase", true_cfg_scale: 2, negative_prompt: "\u0085" }).negative_prompt).toBe("\u0085");
  });
  it("normalizes defaults and native aspect sizes", () => {
    expect(normalizeInput({ prompt: " x " }).width).toBe(1024);
    expect(normalizeInput({ prompt: "x", aspect_ratio: "1:1" }).width).toBe(
      2048,
    );
    expect(normalizeInput({ prompt: " x " }).prompt).toBe("x");
  });
  it.each([
    { width: 1024 },
    { width: 256, height: 257 },
    { width: 4096, height: 4096 },
    { aspect_ratio: "1:1", width: 1024, height: 1024 },
  ])("rejects incompatible dimensions %j", (patch) =>
    expect(() => normalizeInput({ prompt: "x", ...patch })).toThrow(),
  );
  it.each(["mask", "mask_image", "strength", "guidance_scale"])(
    "does not extend worker with %s",
    (field) =>
      expect(() => normalizeInput({ ...valid(), [field]: 1 })).toThrow(
        "Unknown",
      ),
  );
  it("enforces CFG/negative and alpha/format combinations", () => {
    expect(() => normalizeInput({ ...valid(), negative_prompt: "x" })).toThrow(
      "CFG",
    );
    expect(
      normalizeInput({ ...valid(), true_cfg_scale: 2 }).negative_prompt,
    ).toBe("");
    expect(() =>
      normalizeInput({ ...valid(), transparent: true, output_format: "jpeg" }),
    ).toThrow("Transparency");
  });
  it.each([NaN, Infinity, 0, 20.1, true])(
    "rejects invalid CFG %j",
    (true_cfg_scale) =>
      expect(() => normalizeInput({ ...valid(), true_cfg_scale })).toThrow(),
  );
  it("counts code points and rejects lone Unicode surrogates", () => {
    expect(normalizeInput({ prompt: "🎨".repeat(20_000) }).prompt.length).toBe(
      40_000,
    );
    expect(() => normalizeInput({ prompt: "\ud800" })).toThrow("Unicode");
    expect(() => normalizeInput({ prompt: "\udfff" })).toThrow("Unicode");
    expect(() => normalizeInput({ prompt: "x".repeat(20_001) })).toThrow();
  });
  it("round trips unsafe seeds as numeric JSON without loss", () => {
    const prepared = prepare({ ...valid(), seed: MAX_SEED.toString() });
    expect(prepared.body).toContain('"seed":9223372036854775807');
    expect(normalizeInput(parseJson(prepared.body).input).seed).toBe(
      MAX_SEED.toString(),
    );
    expect(json(parseJson('{"seed":9007199254740993}'))).toBe(
      '{"seed":9007199254740993}',
    );
    expect(() =>
      normalizeInput({ ...valid(), seed: Number(MAX_SEED) }),
    ).toThrow("exact");
    expect(nextSeed(MAX_SEED.toString(), 1)).toBe("0");
  });
  it("checks exactly the final UTF-8 body at the decimal 10 MB boundary", () => {
    const baseline = prepare({ ...valid(), prompt: "日本語", images: ["A"] });
    const image = "A".repeat(MAX_REQUEST_BYTES - baseline.bytes + 1);
    expect(
      prepare({ ...valid(), prompt: "日本語", images: [image] }).bytes,
    ).toBe(MAX_REQUEST_BYTES);
    expect(() =>
      prepare({ ...valid(), prompt: "日本語", images: [image + "A"] }),
    ).toThrow("10,000,000");
  });
  it("supports backward-compatible API v2 fields and validation", () => {
    const withSeeds = prepare({ prompt: "x", seeds: ["100", MAX_SEED.toString()] });
    expect(withSeeds.input.num_images).toBe(2);
    expect(withSeeds.body).toContain('"seeds":[100,9223372036854775807]');
    expect(withSeeds.body).not.toContain('"seed":');
    expect(() => normalizeInput({ prompt: "x", seed: "1", seeds: ["1", "2"] })).toThrow();
    expect(() => normalizeInput({ prompt: "x", seeds: ["5", "5"] })).toThrow();

    expect(normalizeInput({ prompt: "x", reference_resolution: 768 }).output_resolution).toBe(768);
    expect(() => normalizeInput({ prompt: "x", reference_resolution: 600 })).toThrow();
    expect(() => normalizeInput({ prompt: "x", output_resolution: 512, reference_resolution: 1024 })).toThrow();

    expect(normalizeInput({ prompt: "x", true_cfg_scale: 1, negative_prompt: "" }).negative_prompt).toBeUndefined();

    const unwrapped = normalizeInput({ prompt: "cube", transparent: true, transparent_prompt_wrap: false });
    expect(effectivePrompt(unwrapped)).toBe("cube");

    const autoReq = prepare({ prompt: "edit", images: ["AAAA"], aspect_ratio: "auto", sigmas: [1, 0.5], delivery_policy: "strict", client_request_id: "cid-1" });
    expect(autoReq.body).toContain('"aspect_ratio":"auto"');
    expect(autoReq.body).not.toContain('"width":');
    expect(autoReq.body).toContain('"delivery_policy":"strict"');
    expect(autoReq.body).toContain('"client_request_id":"cid-1"');
    expect(() => normalizeInput({ prompt: "t2i", aspect_ratio: "auto" })).toThrow();
    expect(() => normalizeInput({ prompt: "x", sigmas: [0.5, 0.8] })).toThrow();
    expect(() => normalizeInput({ prompt: "x", client_request_id: "bad id" })).toThrow();

    try {
      workerOutput({ id: "j1", status: "COMPLETED", output: { error: "too big", error_code: "SIZE_LIMIT_EXCEEDED", retryable: false, details: { budget_bytes: 8_000_000 } } });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(WorkerError);
      expect((error as WorkerError).code).toBe("SIZE_LIMIT_EXCEEDED");
      expect((error as WorkerError).retryable).toBe(false);
    }
  });
  it("omits undefined transparent_prompt_wrap and serializes delivery_policy with transparent_prompt_wrap", () => {
    const normalized = normalizeInput({
      prompt: "x",
      transparent_prompt_wrap: undefined,
    });
    expect("transparent_prompt_wrap" in normalized).toBe(false);
    expect(normalized.transparent_prompt_wrap).toBeUndefined();

    const prepared = prepare({
      prompt: "x",
      delivery_policy: "lossless_only",
      transparent: true,
      transparent_prompt_wrap: false,
    });
    expect(prepared.input.delivery_policy).toBe("lossless_only");
    expect(prepared.input.transparent).toBe(true);
    expect(prepared.input.transparent_prompt_wrap).toBe(false);

    const parsed = parseJson(prepared.body);
    expect(parsed.input.delivery_policy).toBe("lossless_only");
    expect(parsed.input.transparent).toBe(true);
    expect(parsed.input.transparent_prompt_wrap).toBe(false);
  });
});
