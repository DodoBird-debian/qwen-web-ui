import { describe, expect, it } from "vitest";
import {
  DEFAULTS,
  normalizeInput,
  prepare,
  randomSeed,
  type Input,
} from "../../src/api/contract";
import type { SavedJob } from "../../src/api/jobs";
import { inspectOutputIdentity } from "../../src/api/output-identity";
import { parseJson } from "../../src/api/json";
import { planGrid, planSeries, type PlanCell } from "../../src/generation/plan";
import { resolveSavedCell } from "../../src/generation/series-recovery";
import type { CellResult } from "../../src/generation/runner";
import { mergeJobImages } from "../../src/storage/indexeddb";
import { OUTPUT_CAP, outputBudget } from "../../src/estimates/output";
import { defaultProfile, estimate } from "../../src/estimates/memory";

const MAX_SAFE_JSON_SEED = 9007199254740991n;

function makeJob(overrides: Partial<SavedJob> = {}): SavedJob {
  return {
    id: "ep:job-1",
    runpodId: "job-1",
    endpoint: "ep",
    model: "base",
    metadataKnown: true,
    created: 1,
    status: "COMPLETED",
    remoteStatus: "COMPLETED",
    input: normalizeInput({ prompt: "a ceramic vase", seed: "42" }),
    ...overrides,
  };
}

describe("protocol compliance — P-1: explicit non-consecutive seeds in inspectOutputIdentity", () => {
  it("accepts explicit non-consecutive seeds [10, 500] and matching delivery metadata", () => {
    const input = normalizeInput({ prompt: "a ceramic vase", seeds: ["10", "500"] });
    const job = makeJob({ input });
    const output = {
      images: [
        { seed: 10, seed_str: "10", width: 1024, height: 1024, mime_type: "image/png", image_base64: "AA==" },
        { seed: 500, seed_str: "500", width: 1024, height: 1024, mime_type: "image/png", image_base64: "AA==" },
      ],
      delivery: {
        requested_images: 2,
        returned_images: 2,
        partial: false,
        seeds: [
          { seed: 10, seed_str: "10", generated: true, returned: true, recovery_saved: false, reason: "returned" },
          { seed: 500, seed_str: "500", generated: true, returned: true, recovery_saved: false, reason: "returned" },
        ],
      },
    };

    const identity = inspectOutputIdentity(output, job);
    expect(identity.issues).toEqual([]);
    expect(identity.duplicates.size).toBe(0);
    expect(identity.seeds).toEqual(["10", "500"]);
    expect(identity.expected?.has("10")).toBe(true);
    expect(identity.expected?.has("500")).toBe(true);
    expect(identity.delivery?.map((row) => row.seed)).toEqual(["10", "500"]);
  });

  it("accepts ID-only recovery (metadataKnown: false) with non-consecutive unique delivery seeds [100, 42]", () => {
    const job = makeJob({
      metadataKnown: false,
      input: { ...DEFAULTS },
    });
    const output = {
      images: [
        { seed: 100, seed_str: "100", width: 1024, height: 1024, mime_type: "image/png", image_base64: "AA==" },
        { seed: 42, seed_str: "42", width: 1024, height: 1024, mime_type: "image/png", image_base64: "AA==" },
      ],
      delivery: {
        requested_images: 2,
        returned_images: 2,
        partial: false,
        seeds: [
          { seed: 100, seed_str: "100", generated: true, returned: true, recovery_saved: false, reason: "returned" },
          { seed: 42, seed_str: "42", generated: true, returned: true, recovery_saved: false, reason: "returned" },
        ],
      },
    };

    const identity = inspectOutputIdentity(output, job);
    expect(identity.issues).toEqual([]);
    expect(identity.seeds).toEqual(["100", "42"]);
    expect(identity.delivery?.map((row) => row.seed)).toEqual(["100", "42"]);
  });

  it("regression: duplicate seeds in delivery.seeds still trigger a protocol issue", () => {
    const job = makeJob({
      metadataKnown: false,
      input: { ...DEFAULTS },
    });
    const output = {
      images: [
        { seed: 100, seed_str: "100", width: 1024, height: 1024, mime_type: "image/png", image_base64: "AA==" },
      ],
      delivery: {
        requested_images: 2,
        returned_images: 1,
        partial: true,
        seeds: [
          { seed: 100, seed_str: "100", generated: true, returned: true, recovery_saved: false, reason: "returned" },
          { seed: 100, seed_str: "100", generated: true, returned: false, recovery_saved: false, reason: "size_limit" },
        ],
      },
    };

    const identity = inspectOutputIdentity(output, job);
    expect(identity.issues.length).toBeGreaterThan(0);
    expect(identity.issues.join(" ")).toContain("duplicate");
  });
});

describe("protocol compliance — P-3: re-normalizing and preparing normalized Input with aspect_ratio=auto or seeds", () => {
  it("prepares a normalized aspect_ratio='auto' input and emits wire JSON with aspect_ratio and without width/height", () => {
    const normalized = normalizeInput({
      prompt: "x",
      images: ["aGVsbG8="],
      aspect_ratio: "auto",
    });
    const prepared = prepare(normalized);
    const wire = parseJson(prepared.body).input;
    expect(wire.aspect_ratio).toBe("auto");
    expect("width" in wire).toBe(false);
    expect("height" in wire).toBe(false);
  });

  it("prepares a normalized explicit seeds input and emits wire JSON with seeds and without seed", () => {
    const normalized = normalizeInput({
      prompt: "x",
      seeds: ["10", "500"],
    });
    const prepared = prepare(normalized);
    expect(prepared.body).toContain('"seeds":[10,500]');
    const wire = parseJson(prepared.body).input;
    expect("seed" in wire).toBe(false);
    expect(wire.seeds).toHaveLength(2);
  });

  it("plans and prepares a series from a normalized aspect_ratio='auto' input without throwing", () => {
    const normalized = normalizeInput({
      prompt: "x",
      images: ["aGVsbG8="],
      aspect_ratio: "auto",
    });
    const plan = planSeries(normalized, 1, 1);
    const prepared = plan.requests[0].prepared;
    const wire = parseJson(prepared.body).input;
    expect(wire.aspect_ratio).toBe("auto");
    expect("width" in wire).toBe(false);
    expect("height" in wire).toBe(false);
  });

  it("regression: raw untrusted inputs with both aspect_ratio and width/height or both seed and seeds still throw", () => {
    expect(() =>
      normalizeInput({ prompt: "x", aspect_ratio: "1:1", width: 1024, height: 1024 }),
    ).toThrow("Use aspect_ratio or width/height, not both.");
    expect(() =>
      normalizeInput({ prompt: "x", seed: "1", seeds: ["1", "2"] }),
    ).toThrow("Use seed or seeds, not both.");
  });
});

describe("protocol compliance — P-4: resolveSavedCell checks sigmas, aspect_ratio, and auto-aspect dimensions", () => {
  const pngBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });

  function makeCell(input: Input): PlanCell {
    return {
      id: "image-0",
      label: `Image 1 · seed ${input.seed}`,
      row: 0,
      column: 0,
      input,
    };
  }

  function makeCompletedJob(input: Input, width = 1024, height = 1024): SavedJob {
    return makeJob({
      input,
      returnedSeeds: [input.seed],
      results: [
        {
          id: "ep:job-1:0",
          blob: pngBlob,
          seed: input.seed,
          width,
          height,
          mime: "image/png",
        },
      ],
    });
  }

  it("marks saved cell unavailable when sigmas differ ([1.0, 0.5] vs undefined)", () => {
    const jobInput = normalizeInput({ prompt: "vase", seed: "42", sigmas: [1.0, 0.5] });
    const cellInput = normalizeInput({ prompt: "vase", seed: "42" });
    const found = makeCompletedJob(jobInput);
    const previous: CellResult = {
      status: "completed",
      accepted: { id: found.id, runpodId: found.runpodId, seed: "42", count: 1 },
    };

    const resolved = resolveSavedCell(makeCell(cellInput), previous, found, "ep", "base");
    expect(resolved.status).toBe("unavailable");
  });

  it("marks saved cell unavailable when sigmas differ ([1.0, 0.5] vs [1.0, 0.4])", () => {
    const jobInput = normalizeInput({ prompt: "vase", seed: "42", sigmas: [1.0, 0.5] });
    const cellInput = normalizeInput({ prompt: "vase", seed: "42", sigmas: [1.0, 0.4] });
    const found = makeCompletedJob(jobInput);
    const previous: CellResult = {
      status: "completed",
      accepted: { id: found.id, runpodId: found.runpodId, seed: "42", count: 1 },
    };

    const resolved = resolveSavedCell(makeCell(cellInput), previous, found, "ep", "base");
    expect(resolved.status).toBe("unavailable");
  });

  it("marks saved cell unavailable when aspect_ratio differs ('auto' vs undefined)", () => {
    const jobInput = normalizeInput({ prompt: "vase", seed: "42", images: ["aGVsbG8="], aspect_ratio: "auto" });
    const cellInput = normalizeInput({ prompt: "vase", seed: "42", images: ["aGVsbG8="], width: 1024, height: 1024 });
    const found = makeCompletedJob(jobInput);
    const previous: CellResult = {
      status: "completed",
      accepted: { id: found.id, runpodId: found.runpodId, seed: "42", count: 1 },
    };

    const resolved = resolveSavedCell(makeCell(cellInput), previous, found, "ep", "base");
    expect(resolved.status).toBe("unavailable");
  });

  it("accepts a valid 1376x768 delivered image when cell input uses aspect_ratio='auto'", () => {
    const autoInput = normalizeInput({ prompt: "vase", seed: "42", images: ["aGVsbG8="], aspect_ratio: "auto" });
    expect(autoInput.width).toBe(1024);
    expect(autoInput.height).toBe(1024);
    const found = makeCompletedJob(autoInput, 1376, 768);
    const previous: CellResult = {
      status: "completed",
      accepted: { id: found.id, runpodId: found.runpodId, seed: "42", count: 1 },
    };

    const resolved = resolveSavedCell(makeCell(autoInput), previous, found, "ep", "base");
    expect(resolved.status).toBe("completed");
    expect(resolved.result?.width).toBe(1376);
    expect(resolved.result?.height).toBe(768);
  });
});

describe("protocol compliance — P-5: randomSeed stays within MAX_SAFE_JSON_SEED (2^53 - 1)", () => {
  it("generates 200 consecutive random seeds all within [0, 9007199254740991]", () => {
    const seeds = Array.from({ length: 200 }, () => randomSeed());
    for (const seed of seeds) {
      expect(seed).toMatch(/^\d+$/);
      const value = BigInt(seed);
      expect(value >= 0n).toBe(true);
      expect(value <= MAX_SAFE_JSON_SEED).toBe(true);
    }
  });
});

describe("protocol compliance — P-7: planGrid validates batch size (1..4)", () => {
  const baseInput = normalizeInput({ prompt: "a ceramic vase", seed: "1" });

  it("throws when batch > 4 (e.g. 5) instead of producing a request with > 4 cells", () => {
    expect(() =>
      planGrid(baseInput, "seed", "1,2,3,4,5", "none", "", "", 5),
    ).toThrow(/1[–-]4|batch|images/i);
  });

  it("throws when batch is NaN instead of grouping > 4 cells", () => {
    expect(() =>
      planGrid(baseInput, "seed", "1,2,3,4,5", "none", "", "", Number.NaN),
    ).toThrow(/1[–-]4|batch|images/i);
  });

  it("regression: batch = 4 groups 4 consecutive-seed cells cleanly", () => {
    const plan = planGrid(baseInput, "seed", "1,2,3,4", "none", "", "", 4);
    expect(plan.requests).toHaveLength(1);
    expect(plan.requests[0].cells).toHaveLength(4);
  });
});

describe("protocol compliance — P-8: mergeJobImages preserves outputMeta", () => {
  it("preserves previous.outputMeta when incoming lacks outputMeta, and overrides when incoming has outputMeta", async () => {
    const previous = makeJob({
      outputMeta: {
        model: "Qwen/Qwen-Image-2.1",
        delivery: {
          requested_images: 2,
          returned_images: 1,
          partial: true,
          warnings: ["Returned 1 of 2 images due to response size limit."],
        },
      },
    });
    const incomingWithout = makeJob({ outputMeta: undefined });

    const mergedPreserved = await mergeJobImages(previous, incomingWithout);
    expect(mergedPreserved.outputMeta).toEqual(previous.outputMeta);
    expect(mergedPreserved.outputMeta?.delivery?.partial).toBe(true);
    expect(mergedPreserved.outputMeta?.delivery?.warnings).toEqual([
      "Returned 1 of 2 images due to response size limit.",
    ]);

    const incomingWith = makeJob({
      outputMeta: {
        model: "Qwen/Qwen-Image-2.1",
        delivery: {
          requested_images: 2,
          returned_images: 2,
          partial: false,
          warnings: [],
        },
      },
    });
    const mergedOverridden = await mergeJobImages(previous, incomingWith);
    expect(mergedOverridden.outputMeta).toEqual(incomingWith.outputMeta);
  });
});

describe("protocol compliance — P-9: outputBudget reflects delivery_policy and 4096 envelope reserve", () => {
  it("reports strict size-limit error behavior without claiming compression, resizing, or partial return", () => {
    const strictPng = outputBudget({
      ...DEFAULTS,
      width: 2048,
      height: 2048,
      num_images: 4,
      delivery_policy: "strict",
    });
    expect(strictPng.guaranteedFit).toBe(false);
    expect(strictPng.message).not.toMatch(/\bmay compress\b/i);
    expect(strictPng.message).not.toMatch(/\bmay resize\b/i);
    expect(strictPng.message).not.toMatch(/\breturn fewer images\b/i);
    expect(strictPng.message).toMatch(/strict|fail|error|exceed/i);

    const strictJpeg = outputBudget({
      ...DEFAULTS,
      output_format: "jpeg",
      delivery_policy: "strict",
    });
    expect(strictJpeg.message).not.toMatch(/\bmay compress\b/i);
    expect(strictJpeg.message).not.toMatch(/\bmay resize\b/i);
    expect(strictJpeg.message).not.toMatch(/\breturn fewer images\b/i);
    expect(strictJpeg.message).toMatch(/strict|fail|error|exceed/i);
  });

  it("accurately describes lossless_only, no_resize, and no_partial policies", () => {
    const lossless = outputBudget({
      ...DEFAULTS,
      width: 2048,
      height: 2048,
      num_images: 4,
      delivery_policy: "lossless_only",
    });
    expect(lossless.message).not.toMatch(/\bmay compress\b/i);

    const noResize = outputBudget({
      ...DEFAULTS,
      width: 2048,
      height: 2048,
      num_images: 4,
      delivery_policy: "no_resize",
    });
    expect(noResize.message).not.toMatch(/\bmay resize\b|,\s*resize\b/i);

    const noPartial = outputBudget({
      ...DEFAULTS,
      width: 2048,
      height: 2048,
      num_images: 4,
      delivery_policy: "no_partial",
    });
    expect(noPartial.message).not.toMatch(/\breturn fewer images\b/i);
  });

  it("uses the worker's 4096-byte envelope headroom (not 8192)", () => {
    // 1283x1024 produces a PNG transport bound of 7,995,688 bytes, which lies
    // between OUTPUT_CAP - 8192 (7,991,808) and OUTPUT_CAP - 4096 (7,995,904).
    const borderline = outputBudget({ ...DEFAULTS, width: 1283, height: 1024 });
    expect(borderline.bound).toBeGreaterThan(OUTPUT_CAP - 8192);
    expect(borderline.bound).toBeLessThanOrEqual(OUTPUT_CAP - 4096);
    expect(borderline.guaranteedFit).toBe(true);

    const over = outputBudget({ ...DEFAULTS, width: 1284, height: 1024 });
    expect(over.bound).toBeGreaterThan(OUTPUT_CAP - 4096);
    expect(over.guaranteedFit).toBe(false);
  });
});

describe("protocol compliance — P-11: memory estimate resolves aspect_ratio='auto' from first reference", () => {
  it("computes target=16384 for aspect_ratio='auto' with 2048x2048 reference and output_resolution=2048", () => {
    const result = estimate(
      {
        ...DEFAULTS,
        prompt: "restyle reference",
        aspect_ratio: "auto",
        width: 1024,
        height: 1024,
        output_resolution: 2048,
      },
      [{ width: 2048, height: 2048 }],
      defaultProfile,
    );
    expect(result.target).toBe(16384);
  });
});
