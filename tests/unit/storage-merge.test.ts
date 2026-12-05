import { describe, expect, it } from "vitest";
import { mergeJobImages } from "../../src/storage/indexeddb";
import type { ResultImage, SavedJob } from "../../src/api/jobs";
import { DEFAULTS } from "../../src/api/contract";

function image(seed: string): ResultImage {
  return { seed, blob: new Blob([seed]), width: 1, height: 1, mime: "image/png" };
}

function job(overrides: Partial<SavedJob>): SavedJob {
  return { id: "ep:job", endpoint: "ep", runpodId: "job", status: "COMPLETED",
    created: 1, input: { ...DEFAULTS, num_images: 2 }, ...overrides };
}

describe("concurrent result storage", () => {
  it("finishes decode recovery for a partial delivery and keeps its identity across stale writers", async () => {
    const input = { ...DEFAULTS, num_images: 4 };
    const first = job({ input, results: [image('42')], pendingResults: [image('43')], decodeFailures: true,
      remoteStatus: 'COMPLETED', returnedSeeds: ['42', '43'] });
    const merged = await mergeJobImages(first, job({ input, results: [image('43')], decodeFailures: false }));
    expect(merged.results?.map(frame => frame.seed)).toEqual(['42', '43']);
    expect(merged.pendingResults).toEqual([]);
    expect(merged.decodeFailures).toBe(false);
    expect(merged.returnedSeeds).toEqual(['42', '43']);
    expect(merged.remoteStatus).toBe('COMPLETED');
  });

  it("retains undecoded bytes until the same seed is validated", async () => {
    const first = job({ results: [image("42")], pendingResults: [image("43")], decodeFailures: true });
    const stale = job({ results: [image("42")], decodeFailures: false });
    const merged = await mergeJobImages(first, stale);
    expect(merged.pendingResults?.map(frame => frame.seed)).toEqual(["43"]);
    expect(merged.decodeFailures).toBe(true);
    const recovered = await mergeJobImages(merged, job({ results: [image("43")], decodeFailures: false }));
    expect(recovered.results?.map(frame => frame.seed)).toEqual(["42", "43"]);
    expect(recovered.pendingResults).toEqual([]);
    expect(recovered.decodeFailures).toBe(false);
  });

  it("keeps pending frames from either writer and excludes validated seeds", async () => {
    const first = job({ pendingResults: [image("42")], decodeFailures: true });
    const second = job({ results: [image("42")], pendingResults: [image("43")], decodeFailures: true });
    for (const [before, after] of [[first, second], [second, first]]) {
      const merged = await mergeJobImages(before, after);
      expect(merged.results?.map(frame => frame.seed)).toEqual(["42"]);
      expect(merged.pendingResults?.map(frame => frame.seed)).toEqual(["43"]);
      expect(merged.decodeFailures).toBe(true);
    }
  });

  it("preserves different undecoded blobs with the same seed", async () => {
    const merged = await mergeJobImages(
      job({ pendingResults: [image("42")] }),
      job({ pendingResults: [image("42")] }),
    );
    expect(merged.pendingResults).toHaveLength(2);
  });
});
