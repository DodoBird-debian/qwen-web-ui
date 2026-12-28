import { afterEach, describe, expect, it, vi } from "vitest";
import * as db from "../../src/storage/db";
import * as disk from "../../src/storage/indexeddb";

function stubLocalStorage(setItemImpl: (key: string, value: string) => void) {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem: vi.fn((key: string, value: string) => {
      setItemImpl(key, value);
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

describe("Storage profile write resilience (P1-2)", () => {
  it.each([
    ["QuotaExceededError", new DOMException("Storage quota exceeded", "QuotaExceededError")],
    ["SecurityError", new DOMException("Storage access denied", "SecurityError")],
  ])("disk.saveProfile() returns false without throwing on %s", (_name, error) => {
    const { mockStorage } = stubLocalStorage(() => {
      throw error;
    });

    let result: boolean | undefined;
    expect(() => {
      result = disk.saveProfile("endpoint-a", { gpuGiB: 48 });
    }).not.toThrow();

    expect(result).toBe(false);
    expect(mockStorage.setItem).toHaveBeenCalledWith(
      "qwen-profile:endpoint-a",
      JSON.stringify({ gpuGiB: 48 }),
    );
  });

  it.each([
    ["QuotaExceededError", new DOMException("Storage quota exceeded", "QuotaExceededError")],
    ["SecurityError", new DOMException("Storage access denied", "SecurityError")],
  ])(
    "db.saveProfile() retains the in-memory profile and returns false without throwing when persistence is enabled and localStorage.setItem throws %s",
    async (_name, error) => {
      const { mockStorage } = stubLocalStorage(() => {
        throw error;
      });

      await expect(db.setPersistence(true)).resolves.toBeUndefined();
      expect(db.persistenceEnabled()).toBe(true);

      const endpoint = `endpoint-${_name}`;
      const profile = { gpuGiB: 80, source: "manual-override" };
      let saved: boolean | undefined;
      expect(() => {
        saved = db.saveProfile(endpoint, profile);
      }).not.toThrow();

      expect(saved).toBe(false);
      expect(mockStorage.setItem).toHaveBeenCalledWith(
        `qwen-profile:${endpoint}`,
        JSON.stringify(profile),
      );
      expect(db.loadProfile(endpoint)).toEqual(profile);
    },
  );
});
