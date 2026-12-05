import { describe, expect, it } from "vitest";
import { DEFAULTS, MAX_SEED, normalizeInput, prepare } from "../../src/api/contract";
import { parseDelivery } from "../../src/api/delivery";
import { JobManager, type SavedJob } from "../../src/api/jobs";
import { parseJson } from "../../src/api/json";
import { inspectOutputIdentity } from "../../src/api/output-identity";
import { canRestoreRequest, hasKnownRequest } from "../../src/api/request-metadata";
import { RunpodClient, WorkerError, workerOutput } from "../../src/api/runpod";
import { normalizeProfile } from "../../src/estimates/profile";
import { loadPlan, planSeries, savePlan } from "../../src/generation/plan";
import { sameParameters } from "../../src/generation/series-recovery";
import { SubmissionGuard } from "../../src/generation/submission-guard";
import { MemoryRepository } from "../../src/state/repository";
import { hasAllDeliveredImages, jobSummary } from "../../src/storage/job-summary";

const PNG_1X1_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const V1_REQUEST_KEYS = new Set([
  "prompt",
  "width",
  "height",
  "num_inference_steps",
  "seed",
  "num_images",
  "images",
  "transparent",
  "output_format",
  "quality",
  "true_cfg_scale",
  "negative_prompt",
  "output_resolution",
  "use_kv_cache",
]);

describe("v1 API compatibility suite", () => {
  it("serializes standard v1 inputs strictly with v1 keys and exact 63-bit integer seeds", () => {
    const prepared = prepare({
      ...DEFAULTS,
      prompt: "A studio teapot",
      width: 512,
      height: 512,
      num_inference_steps: 40,
      seed: MAX_SEED.toString(),
      num_images: 2,
      output_format: "png",
      true_cfg_scale: 2,
      negative_prompt: "blur",
      output_resolution: 1024,
      use_kv_cache: true,
    });
    const wire = parseJson(prepared.body).input;
    for (const key of Object.keys(wire)) expect(V1_REQUEST_KEYS.has(key)).toBe(true);
    expect(prepared.body).toContain('"seed":9223372036854775807');
    expect(prepared.body).not.toContain('"delivery_policy"');
    expect(prepared.body).not.toContain('"transparent_prompt_wrap"');
    expect(prepared.body).not.toContain('"client_request_id"');
    expect(prepared.body).not.toContain('"sigmas"');
    expect(prepared.body).not.toContain('"seeds"');
  });

  it("accepts pure v1 worker responses without delivery, seed_str, or v2 telemetry", () => {
    const v1Response = {
      id: "v1-job-1",
      status: "COMPLETED",
      output: {
        model: "Qwen/Qwen-Image-2.1",
        revision: "790c92633540aa0cb11d9abf19eb46d861714758",
        parameters: {
          num_inference_steps: 40,
          true_cfg_scale: 1,
          output_resolution: 1024,
          use_kv_cache: true,
        },
        images: [
          {
            image_base64: PNG_1X1_B64,
            mime_type: "image/png",
            width: 1,
            height: 1,
            seed: MAX_SEED.toString(),
          },
        ],
        inference_seconds: 1.5,
      },
    };
    const output = workerOutput(v1Response);
    expect(output.images).toHaveLength(1);
    expect(parseDelivery(output)).toBeUndefined();

    const record: SavedJob = {
      id: "ep:v1-job-1",
      runpodId: "v1-job-1",
      endpoint: "ep",
      created: 1,
      status: "IN_PROGRESS",
      metadataKnown: true,
      input: normalizeInput({ ...DEFAULTS, prompt: "test", seed: MAX_SEED.toString(), num_images: 1 }),
    };
    const identity = inspectOutputIdentity(output, record);
    expect(identity.issues).toEqual([]);
    expect(identity.seeds).toEqual([MAX_SEED.toString()]);
  });

  it("handles legacy string-only v1 worker errors without error_code", () => {
    try {
      workerOutput({
        id: "v1-err",
        status: "COMPLETED",
        output: { error: "Legacy validation error" },
      });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(WorkerError);
      expect((error as WorkerError).message).toBe("Legacy validation error");
      expect((error as WorkerError).code).toBeUndefined();
      expect((error as WorkerError).retryable).toBeUndefined();
    }
  });

  it("preserves legacy IndexedDB receipt detection, saved series plans, sameParameters, and headroomGiB profiles", () => {
    // Legacy ID-only receipt created before metadataKnown existed (exact DEFAULTS match).
    const legacyReceipt: SavedJob = {
      id: "ep:legacy-1",
      runpodId: "legacy-1",
      endpoint: "ep",
      created: 1,
      status: "COMPLETED",
      input: { ...DEFAULTS },
      results: [{ blob: new Blob(["x"]), seed: "42", width: 1, height: 1, mime: "image/png" }],
    };
    expect(hasKnownRequest(legacyReceipt)).toBe(false);
    expect(canRestoreRequest(legacyReceipt)).toBe(true);
    expect(hasAllDeliveredImages(legacyReceipt)).toBe(true);
    expect(jobSummary(legacyReceipt).count).toBe(1);

    // Saved v1 series plan reloads cleanly and matches sameParameters.
    const v1Input = normalizeInput({ ...DEFAULTS, prompt: "Series prompt", seed: "500" });
    const plan = planSeries(v1Input, 2, 2);
    const reloaded = loadPlan(JSON.parse(JSON.stringify(savePlan(plan))));
    expect(reloaded.cells).toHaveLength(2);
    const savedV1Job: SavedJob = {
      id: "ep:v1-series-1",
      runpodId: "v1-series-1",
      endpoint: "ep",
      created: 1,
      status: "COMPLETED",
      metadataKnown: true,
      input: v1Input,
    };
    expect(sameParameters(savedV1Job, reloaded.cells[0])).toBe(true);

    // Legacy headroomGiB profile migration.
    const profile = normalizeProfile({ gpuGiB: 48, offload: "model", headroomGiB: 4 })!;
    expect(profile.gpuGiB).toBe(48);
    expect(profile.safetyGiB).toBe(4);
  });

  it("runs full JobManager submit/poll flow against a pure v1 mock endpoint (success + string error)", async () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    const repo = new MemoryRepository();
    const guard = new SubmissionGuard(storage);
    const origBitmap = globalThis.createImageBitmap;
    (globalThis as any).createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
    try {
      let step = 0;
      const fetcher: typeof fetch = async (url, init) => {
        const path = String(url);
        if (path.endsWith("/run")) {
          const body = parseJson(String(init?.body));
          expect(body.input.prompt).toBe("v1 end to end");
          return new Response(JSON.stringify({ id: "v1-e2e-1", status: "IN_QUEUE" }), { status: 200 });
        }
        step++;
        if (step === 1) {
          return new Response(JSON.stringify({ id: "v1-e2e-1", status: "IN_PROGRESS" }), { status: 200 });
        }
        return new Response(
          `{"id":"v1-e2e-1","status":"COMPLETED","output":{"model":"Qwen/Qwen-Image-2.1","revision":"790c92633540aa0cb11d9abf19eb46d861714758","parameters":{"num_inference_steps":8,"true_cfg_scale":1,"output_resolution":1024,"use_kv_cache":true},"images":[{"image_base64":"${PNG_1X1_B64}","mime_type":"image/png","width":1,"height":1,"seed":9223372036854775807}],"inference_seconds":0.9}}`,
          { status: 200 },
        );
      };

      const client = new RunpodClient("v1-ep", "rpa_test_key", fetcher);
      const saved: SavedJob[] = [];
      const manager = new JobManager(
        { update: (job) => saved.push(structuredClone(job)), storageError: () => {} },
        12,
        { save: async (record) => { await repo.put("jobs", record); } },
        undefined,
        guard,
      );
      const req = prepare({ ...DEFAULTS, prompt: "v1 end to end", seed: MAX_SEED.toString() });
      const result = await manager.submit(client, "v1-ep", req);
      expect(result.status).toBe("COMPLETED");
      expect(result.results).toHaveLength(1);
      expect(result.results![0].seed).toBe(MAX_SEED.toString());
      expect(result.errorCode).toBeUndefined();

      // Pure v1 string-only error from worker.
      const errFetcher: typeof fetch = async (url) => {
        if (String(url).endsWith("/run"))
          return new Response(JSON.stringify({ id: "v1-e2e-err", status: "IN_QUEUE" }), { status: 200 });
        return new Response(
          JSON.stringify({ id: "v1-e2e-err", status: "COMPLETED", output: { error: "v1 plain error" } }),
          { status: 200 },
        );
      };
      const errClient = new RunpodClient("v1-ep", "rpa_test_key", errFetcher);
      const errJob = await manager.submit(errClient, "v1-ep", prepare({ ...DEFAULTS, prompt: "v1 err", seed: "7" }));
      expect(errJob.status).toBe("WORKER_ERROR");
      expect(errJob.error).toBe("v1 plain error");
      expect(errJob.errorCode).toBeUndefined();
    } finally {
      (globalThis as any).createImageBitmap = origBitmap;
    }
  });
});
