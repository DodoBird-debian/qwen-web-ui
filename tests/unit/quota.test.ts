import { afterEach, describe, expect, it, vi } from "vitest";
import {
  describeStorageError,
  estimateStorageUsage,
  formatStorageMB,
  isQuotaExceededError,
} from "../../src/storage/quota";
import {
  formatJobTimings,
  formatTimingMs,
} from "../../src/components/generation-activity";
import { JobManager, type ResultImage, type SavedJob } from "../../src/api/jobs";
import { DEFAULTS } from "../../src/api/contract";
import type { RunpodClient } from "../../src/api/runpod";

const MB = 1024 * 1024;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("isQuotaExceededError", () => {
  it("matches DOMException QuotaExceededError and legacy quota shapes", () => {
    expect(isQuotaExceededError(new DOMException("Quota exceeded", "QuotaExceededError"))).toBe(true);
    expect(isQuotaExceededError({ name: "NS_ERROR_DOM_QUOTA_REACHED" })).toBe(true);
    expect(isQuotaExceededError({ code: 22 })).toBe(true);
    expect(isQuotaExceededError({ code: 1014 })).toBe(true);
  });

  it("matches nested cause errors up to depth 3 and stops beyond depth 3", () => {
    const quota = new DOMException("Full", "QuotaExceededError");
    const depth1 = { cause: quota };
    const depth2 = { cause: depth1 };
    const depth3 = { cause: depth2 };
    const depth4 = { cause: depth3 };

    expect(isQuotaExceededError(depth1)).toBe(true);
    expect(isQuotaExceededError(depth2)).toBe(true);
    expect(isQuotaExceededError(depth3)).toBe(true);
    expect(isQuotaExceededError(depth4)).toBe(false);
  });

  it("rejects non-quota errors, null, primitives, and cyclic cause chains", () => {
    expect(isQuotaExceededError(new Error("Generic error"))).toBe(false);
    expect(isQuotaExceededError(new TypeError("Bad type"))).toBe(false);
    expect(isQuotaExceededError(null)).toBe(false);
    expect(isQuotaExceededError(undefined)).toBe(false);
    expect(isQuotaExceededError("QuotaExceededError")).toBe(false);
    expect(isQuotaExceededError(22)).toBe(false);
    expect(isQuotaExceededError(true)).toBe(false);

    const selfCycle: { name: string; cause?: unknown } = { name: "Error" };
    selfCycle.cause = selfCycle;
    expect(isQuotaExceededError(selfCycle)).toBe(false);

    const cycleA: { name: string; cause?: unknown } = { name: "ErrorA" };
    const cycleB: { name: string; cause?: unknown } = { name: "ErrorB", cause: cycleA };
    cycleA.cause = cycleB;
    expect(isQuotaExceededError(cycleA)).toBe(false);
  });
});

describe("formatStorageMB", () => {
  it("formats byte counts cleanly in MB", () => {
    expect(formatStorageMB(0)).toBe("0 MB");
    expect(formatStorageMB(480 * MB)).toBe("480 MB");
    expect(formatStorageMB(12.4 * MB)).toBe("12.4 MB");
    expect(formatStorageMB(-5 * MB)).toBe("0 MB");
    expect(formatStorageMB(Number.NaN)).toBe("0 MB");
    expect(formatStorageMB(Number.POSITIVE_INFINITY)).toBe("0 MB");
  });
});

describe("estimateStorageUsage", () => {
  it("returns usage and quota for a valid estimate()", async () => {
    const storage = {
      estimate: vi.fn().mockResolvedValue({ usage: 480 * MB, quota: 500 * MB }),
    };
    await expect(estimateStorageUsage(storage)).resolves.toEqual({
      usage: 480 * MB,
      quota: 500 * MB,
    });

    const zeroUsage = {
      estimate: vi.fn().mockResolvedValue({ usage: 0, quota: 100 * MB }),
    };
    await expect(estimateStorageUsage(zeroUsage)).resolves.toEqual({
      usage: 0,
      quota: 100 * MB,
    });
  });

  it("returns undefined when storage is missing or estimate rejects", async () => {
    vi.stubGlobal("navigator", {});
    await expect(estimateStorageUsage()).resolves.toBeUndefined();

    const rejecting = {
      estimate: vi.fn().mockRejectedValue(new Error("unavailable")),
    };
    await expect(estimateStorageUsage(rejecting)).resolves.toBeUndefined();
  });

  it("returns undefined for invalid, negative, NaN, or zero-quota values", async () => {
    const invalidCases = [
      undefined,
      {},
      { usage: -1, quota: 500 * MB },
      { usage: Number.NaN, quota: 500 * MB },
      { usage: Number.POSITIVE_INFINITY, quota: 500 * MB },
      { usage: 100, quota: 0 },
      { usage: 100, quota: -10 },
      { usage: 100, quota: Number.NaN },
      { usage: "100", quota: "500" },
    ];
    for (const value of invalidCases) {
      const storage = { estimate: vi.fn().mockResolvedValue(value as StorageEstimate) };
      await expect(estimateStorageUsage(storage)).resolves.toBeUndefined();
    }
  });

  it("returns undefined when estimate hangs past timeoutMs and cleans up timers", async () => {
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");

    const hanging = {
      estimate: vi.fn(() => new Promise<StorageEstimate>(() => {})),
    };
    const pending = estimateStorageUsage(hanging, 250);
    await vi.advanceTimersByTimeAsync(250);
    await expect(pending).resolves.toBeUndefined();
    expect(clearSpy).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    // Also verify timer cleanup on prompt resolution
    const fast = {
      estimate: vi.fn().mockResolvedValue({ usage: 10 * MB, quota: 100 * MB }),
    };
    await expect(estimateStorageUsage(fast, 500)).resolves.toEqual({
      usage: 10 * MB,
      quota: 100 * MB,
    });
    expect(clearSpy).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("describeStorageError", () => {
  it("formats job and draft quota messages with and without estimate", async () => {
    const quotaError = new DOMException("Full", "QuotaExceededError");
    const withEstimate = {
      estimate: vi.fn().mockResolvedValue({ usage: 480 * MB, quota: 500 * MB }),
    };
    const withoutEstimate = {
      estimate: vi.fn().mockResolvedValue({}),
    };

    const jobWith = await describeStorageError(quotaError, "job", "fallback", withEstimate);
    expect(jobWith.quotaExceeded).toBe(true);
    expect(jobWith.message).toContain("Browser storage is full (480 MB of 500 MB used).");
    expect(jobWith.message).toContain("Download your result.");

    const jobWithout = await describeStorageError(quotaError, "job", "fallback", withoutEstimate);
    expect(jobWithout.quotaExceeded).toBe(true);
    expect(jobWithout.message).toContain("Browser storage is full.");
    expect(jobWithout.message).not.toContain("used)");

    const draftWith = await describeStorageError(quotaError, "draft", "fallback", withEstimate);
    expect(draftWith.quotaExceeded).toBe(true);
    expect(draftWith.message).toContain("Browser storage is full (480 MB of 500 MB used).");
    expect(draftWith.message).toContain("retry saving the draft.");

    const draftWithout = await describeStorageError(quotaError, "draft", "fallback", withoutEstimate);
    expect(draftWithout.quotaExceeded).toBe(true);
    expect(draftWithout.message).toContain("Browser storage is full.");
    expect(draftWithout.message).toContain("retry saving the draft.");
    expect(draftWithout.message).not.toContain("used)");
  });

  it("returns fallback without querying storage when error is not quota-related", async () => {
    const estimate = vi.fn();
    const result = await describeStorageError(
      new Error("Transaction aborted"),
      "job",
      "Custom fallback message.",
      { estimate },
    );
    expect(result).toEqual({
      quotaExceeded: false,
      message: "Custom fallback message.",
    });
    expect(estimate).not.toHaveBeenCalled();
  });
});

describe("formatTimingMs and formatJobTimings", () => {
  it("formats valid millisecond durations and omits invalid values", () => {
    expect(formatTimingMs(4200)).toBe("4.2s");
    expect(formatTimingMs(0)).toBe("0.0s");
    expect(formatTimingMs(12800)).toBe("12.8s");
    expect(formatTimingMs(undefined)).toBeUndefined();
    expect(formatTimingMs(null)).toBeUndefined();
    expect(formatTimingMs("4200")).toBeUndefined();
    expect(formatTimingMs(Number.NaN)).toBeUndefined();
    expect(formatTimingMs(-1)).toBeUndefined();
    expect(formatTimingMs(Number.POSITIVE_INFINITY)).toBeUndefined();
  });

  it("formats queue and run timings for combined, single, and empty cases", () => {
    expect(formatJobTimings({ delayTime: 4200, executionTime: 12800 })).toBe(
      "Queue 4.2s · Run 12.8s",
    );
    expect(formatJobTimings({ delayTime: 4200 })).toBe("Queue 4.2s");
    expect(formatJobTimings({ executionTime: 12800 })).toBe("Run 12.8s");
    expect(formatJobTimings({ delayTime: 0, executionTime: 0 })).toBe("Queue 0.0s · Run 0.0s");
    expect(formatJobTimings({})).toBe("");
    expect(formatJobTimings(undefined)).toBe("");
    expect(formatJobTimings({ delayTime: Number.NaN, executionTime: -5 })).toBe("");
  });
});

describe("JobManager.persist() quota error handling", () => {
  it("records quota details, invokes storageError hook, preserves results, and clears state on retry", async () => {
    vi.stubGlobal("navigator", {
      storage: {
        estimate: vi.fn().mockResolvedValue({ usage: 480 * MB, quota: 500 * MB }),
      },
    });

    let shouldFail = true;
    const save = vi.fn(async () => {
      if (shouldFail) {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      }
    });
    const hooks = {
      update: vi.fn(),
      storageError: vi.fn(),
    };
    const manager = new JobManager(hooks, 12, { save });

    const image: ResultImage = {
      id: "img-1",
      blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }),
      seed: "42",
      width: 512,
      height: 512,
      mime: "image/png",
    };
    const record: SavedJob = {
      id: "ep:job-1",
      runpodId: "job-1",
      endpoint: "ep",
      created: Date.now(),
      status: "IN_PROGRESS",
      remoteStatus: "COMPLETED",
      returnedSeeds: ["42"],
      input: { ...DEFAULTS, prompt: "A glass sphere", num_images: 1 },
      results: [image],
    };
    const dummyClient = {} as RunpodClient;

    // First follow triggers persist() which fails with QuotaExceededError
    await manager.follow(dummyClient, record);

    expect(save).toHaveBeenCalledTimes(1);
    expect(record.storageError).toBe(true);
    expect(record.storageQuotaExceeded).toBe(true);
    expect(record.storageErrorMessage).toContain("Browser storage is full (480 MB of 500 MB used).");
    expect(hooks.storageError).toHaveBeenCalledTimes(1);
    expect(hooks.storageError).toHaveBeenCalledWith(record.storageErrorMessage);
    expect(record.results).toHaveLength(1);
    expect(record.results![0]).toBe(image);

    // Subsequent follow retries persist() and succeeds, clearing all storage error fields
    shouldFail = false;
    await manager.follow(dummyClient, record);

    expect(save).toHaveBeenCalledTimes(2);
    expect(record.storageError).toBe(false);
    expect(record.storageQuotaExceeded).toBe(false);
    expect(record.storageErrorMessage).toBeUndefined();
    expect(record.results).toHaveLength(1);
    expect(record.results![0]).toBe(image);
  });
});
