import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULTS } from "../../src/api/contract";
import { matchingPreset } from "../../src/components/gpu-config";
import { defaultProfile, estimate } from "../../src/estimates/memory";
import { outputBudget } from "../../src/estimates/output";
import * as db from "../../src/storage/db";
import * as disk from "../../src/storage/indexeddb";

function stubLocalStorage(
  overrides: {
    setItem?: (key: string, value: string) => void;
    removeItem?: (key: string) => void;
  } = {},
) {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem: vi.fn((key: string) => {
      overrides.removeItem?.(key);
      store.delete(key);
    }),
    setItem: vi.fn((key: string, value: string) => {
      overrides.setItem?.(key, value);
      store.set(key, value);
    }),
  };
  vi.stubGlobal("localStorage", mockStorage);
  return { mockStorage, store };
}

afterEach(async () => {
  await db.setPersistence(false);
  vi.unstubAllGlobals();
});

describe("Profile clear resilience and persistence (P3-1)", () => {
  it("disk.clearProfile removes localStorage entry and returns true", () => {
    const { mockStorage, store } = stubLocalStorage();
    const endpoint = "ep-disk-clear";
    expect(disk.saveProfile(endpoint, { gpuGiB: 24, safetyGiB: 3, offload: "model" })).toBe(true);
    expect(store.has(`qwen-profile:${endpoint}`)).toBe(true);

    expect(disk.clearProfile(endpoint)).toBe(true);
    expect(mockStorage.removeItem).toHaveBeenCalledWith(`qwen-profile:${endpoint}`);
    expect(store.get(`qwen-profile:${endpoint}`)).toBeUndefined();
    expect(disk.loadProfile(endpoint)).toBeNull();
  });

  it("db.clearProfile deletes in-memory and localStorage entries when persistent", async () => {
    const { mockStorage, store } = stubLocalStorage();
    const endpoint = "ep-db-clear";
    await db.setPersistence(true);
    expect(db.persistenceEnabled()).toBe(true);

    const profile = { gpuGiB: 24, safetyGiB: 4, offload: "model" };
    expect(db.saveProfile(endpoint, profile)).toBe(true);
    expect(db.loadProfile(endpoint)).toEqual(profile);
    expect(store.get(`qwen-profile:${endpoint}`)).toBe(JSON.stringify(profile));

    expect(db.clearProfile(endpoint)).toBe(true);
    expect(mockStorage.removeItem).toHaveBeenCalledWith(`qwen-profile:${endpoint}`);
    expect(store.get(`qwen-profile:${endpoint}`)).toBeUndefined();
    expect(db.loadProfile(endpoint)).toBeNull();
  });

  it.each([
    ["SecurityError", new DOMException("Storage access denied", "SecurityError")],
    ["QuotaExceededError", new DOMException("Storage error", "QuotaExceededError")],
  ])(
    "disk.clearProfile and db.clearProfile return false without throwing when localStorage.removeItem throws %s",
    async (_name, error) => {
      const { mockStorage, store } = stubLocalStorage({
        removeItem() {
          throw error;
        },
      });
      const diskEndpoint = `ep-disk-throw-${_name}`;
      disk.saveProfile(diskEndpoint, { gpuGiB: 32, safetyGiB: 3, offload: "model" });

      let diskResult: boolean | undefined;
      expect(() => {
        diskResult = disk.clearProfile(diskEndpoint);
      }).not.toThrow();
      expect(diskResult).toBe(false);
      expect(mockStorage.removeItem).toHaveBeenCalledWith(`qwen-profile:${diskEndpoint}`);

      await db.setPersistence(true);
      const dbEndpoint = `ep-db-throw-${_name}`;
      const profile = { gpuGiB: 32, safetyGiB: 3, offload: "model" };
      db.saveProfile(dbEndpoint, profile);

      let dbResult: boolean | undefined;
      expect(() => {
        dbResult = db.clearProfile(dbEndpoint);
      }).not.toThrow();
      expect(dbResult).toBe(false);
      expect(mockStorage.removeItem).toHaveBeenCalledWith(`qwen-profile:${dbEndpoint}`);
      // Removing the failed localStorage entry leaves the stored value in the stub,
      // but db.clearProfile must still have deleted the in-memory override.
      store.delete(`qwen-profile:${dbEndpoint}`);
      expect(db.loadProfile(dbEndpoint)).toBeNull();
    },
  );

  it("db.clearProfile prevents re-persistence on subsequent setPersistence(true)", async () => {
    const { mockStorage, store } = stubLocalStorage();
    const endpoint = "ep-no-repersist";
    expect(db.persistenceEnabled()).toBe(false);

    const profile = { gpuGiB: 24, safetyGiB: 2, offload: "text_encoder" };
    expect(db.saveProfile(endpoint, profile)).toBe(true);
    expect(db.loadProfile(endpoint)).toEqual(profile);
    expect(store.has(`qwen-profile:${endpoint}`)).toBe(false);

    expect(db.clearProfile(endpoint)).toBe(true);
    expect(db.loadProfile(endpoint)).toBeNull();

    await db.setPersistence(true);
    expect(db.persistenceEnabled()).toBe(true);
    expect(store.get(`qwen-profile:${endpoint}`)).toBeUndefined();
    expect(db.loadProfile(endpoint)).toBeNull();
    expect(mockStorage.setItem).not.toHaveBeenCalledWith(
      `qwen-profile:${endpoint}`,
      expect.anything(),
    );
  });
});

describe("matchingPreset() (P3-1)", () => {
  const select = {
    options: [
      "custom",
      "8",
      "12",
      "16",
      "24",
      "32",
      "40",
      "48",
      "64",
      "80",
      "96",
      "128",
      "192",
    ].map((value) => ({ value })),
  } as unknown as HTMLSelectElement;

  it("matches known numeric preset capacities and falls back to custom otherwise", () => {
    expect(matchingPreset(select, 48)).toBe("48");
    expect(matchingPreset(select, 80)).toBe("80");
    expect(matchingPreset(select, 48.5)).toBe("custom");
    expect(matchingPreset(select, 100)).toBe("custom");
  });
});

describe("estimate() integer target tokens (P3-2)", () => {
  it("floors non-multiple-of-16 dimensions to integer target tokens", () => {
    const nonMultiple = estimate(
      { ...DEFAULTS, prompt: "A ceramic bowl", width: 500, height: 500 },
      [],
      defaultProfile,
    );
    expect(Number.isInteger(nonMultiple.target)).toBe(true);
    expect(nonMultiple.target).toBe(961);

    const standard = estimate(
      { ...DEFAULTS, prompt: "A ceramic bowl", width: 1024, height: 1024 },
      [],
      defaultProfile,
    );
    expect(Number.isInteger(standard.target)).toBe(true);
    expect(standard.target).toBe(4096);
  });
});

describe("outputBudget() transparency messaging (P3-3)", () => {
  it("includes PNG/WebP alpha and JPEG fallback note when transparent is true", () => {
    const pngFit = outputBudget({
      ...DEFAULTS,
      width: 512,
      height: 512,
      num_images: 1,
      output_format: "png",
      transparent: true,
    });
    expect(pngFit.guaranteedFit).toBe(true);
    expect(pngFit.message).toContain("PNG/WebP alpha");
    expect(pngFit.message).toContain("JPEG");

    const pngUncertain = outputBudget({
      ...DEFAULTS,
      width: 2048,
      height: 2048,
      num_images: 4,
      output_format: "png",
      transparent: true,
    });
    expect(pngUncertain.guaranteedFit).toBe(false);
    expect(pngUncertain.message).toContain("PNG/WebP alpha");
    expect(pngUncertain.message).toContain("JPEG");

    const webp = outputBudget({
      ...DEFAULTS,
      width: 1024,
      height: 1024,
      num_images: 1,
      output_format: "webp",
      transparent: true,
    });
    expect(webp.guaranteedFit).toBe(false);
    expect(webp.bound).toBeNull();
    expect(webp.message).toContain("PNG/WebP alpha");
    expect(webp.message).toContain("JPEG");
  });

  it("preserves existing messages when transparent is false", () => {
    const pngFit = outputBudget({
      ...DEFAULTS,
      width: 512,
      height: 512,
      num_images: 1,
      output_format: "png",
      transparent: false,
    });
    expect(pngFit.guaranteedFit).toBe(true);
    expect(pngFit.message).toBe("PNG transport bound fits the pinned encoder/profile.");

    const pngUncertain = outputBudget({
      ...DEFAULTS,
      width: 2048,
      height: 2048,
      num_images: 4,
      output_format: "png",
      transparent: false,
    });
    expect(pngUncertain.guaranteedFit).toBe(false);
    expect(pngUncertain.message).toBe(
      "Full-size PNG delivery is uncertain. The worker may compress, resize, or return fewer images to fit the 8 MB response limit.",
    );

    const webp = outputBudget({
      ...DEFAULTS,
      width: 1024,
      height: 1024,
      num_images: 1,
      output_format: "webp",
      transparent: false,
    });
    expect(webp.guaranteedFit).toBe(false);
    expect(webp.bound).toBeNull();
    expect(webp.message).toBe(
      "Compressed output size varies by image. The worker may compress, resize, or return fewer images to fit the 8 MB response limit.",
    );
  });
});
