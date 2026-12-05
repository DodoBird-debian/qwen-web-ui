import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULTS } from "../../src/api/contract";
import { JobManager, type ResultImage, type SavedJob } from "../../src/api/jobs";
import { RunpodClient } from "../../src/api/runpod";
import { SubmissionGuard } from "../../src/generation/submission-guard";

function frame(seed: string): ResultImage {
  return { seed, blob: new Blob([seed], { type: "image/png" }), width: 1, height: 1, mime: "image/png" };
}

/** Minimal in-memory IndexedDB shim supporting the stores and indexes used by indexeddb.ts. */
function installMockIndexedDb(options?: { failJobPut?: () => boolean }) {
  const stores = new Map<string, Map<string, any>>();
  const keyPaths = new Map<string, string>();
  const indexes = new Map<string, Map<string, { keyPath: string; multiEntry?: boolean }>>();

  function makeReq<T>(fn: () => T): IDBRequest<T> {
    const req: any = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = fn();
        req.onsuccess?.({ target: req });
      } catch (err) {
        req.error = err;
        req.onerror?.({ target: req });
      }
    });
    return req;
  }

  function makeStore(name: string, tx: any) {
    const map = stores.get(name)!;
    const kp = keyPaths.get(name);
    const storeApi: any = {
      get: (key: string) => makeReq(() => structuredClone(map.get(key))),
      getAll: () => makeReq(() => [...map.values()].map(v => structuredClone(v))),
      put: (value: any, key?: string) => makeReq(() => {
        if (name === "jobs" && options?.failJobPut?.()) {
          const err = new Error("QuotaExceededError");
          tx.error = err;
          throw err;
        }
        const k = kp ? value[kp] : key!;
        map.set(k, structuredClone(value));
        return k;
      }),
      add: (value: any, key?: string) => makeReq(() => {
        const k = kp ? value[kp] : key!;
        if (map.has(k)) throw new Error("ConstraintError");
        map.set(k, structuredClone(value));
        return k;
      }),
      delete: (key: string) => makeReq(() => { map.delete(key); }),
      createIndex: (idxName: string, idxKeyPath: string, opts?: { multiEntry?: boolean }) => {
        if (!indexes.has(name)) indexes.set(name, new Map());
        indexes.get(name)!.set(idxName, { keyPath: idxKeyPath, multiEntry: opts?.multiEntry });
      },
      index: (idxName: string) => {
        const meta = indexes.get(name)!.get(idxName)!;
        return {
          getAll: (query: string) => makeReq(() =>
            [...map.values()]
              .filter(v => meta.multiEntry ? (v[meta.keyPath] || []).includes(query) : v[meta.keyPath] === query)
              .map(v => structuredClone(v)),
          ),
          count: (query: string) => makeReq(() =>
            [...map.values()]
              .filter(v => meta.multiEntry ? (v[meta.keyPath] || []).includes(query) : v[meta.keyPath] === query)
              .length,
          ),
        };
      },
      indexNames: { contains: (idxName: string) => !!indexes.get(name)?.has(idxName) },
      openCursor: () => makeReq(() => null),
    };
    return storeApi;
  }

  const dbObj: any = {
    objectStoreNames: { contains: (name: string) => stores.has(name) },
    createObjectStore: (name: string, opts?: { keyPath?: string }) => {
      stores.set(name, new Map());
      if (opts?.keyPath) keyPaths.set(name, opts.keyPath);
      return makeStore(name, {});
    },
    transaction: (_names: string | string[], _mode?: string) => {
      const tx: any = {
        error: null,
        oncomplete: null,
        onabort: null,
        onerror: null,
        abort: () => { tx.onabort?.({ target: tx }); },
        objectStore: (name: string) => makeStore(name, tx),
      };
      // Complete after pending microtasks flush.
      setTimeout(() => {
        if (tx.error) tx.onabort?.({ target: tx });
        else tx.oncomplete?.({ target: tx });
      }, 0);
      return tx;
    },
    close: () => {},
  };

  (globalThis as any).indexedDB = {
    open: () => {
      const req: any = { result: dbObj, error: null, transaction: dbObj.transaction([]), onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        req.onupgradeneeded?.({ oldVersion: 0, target: req });
        req.onsuccess?.({ target: req });
      });
      return req;
    },
  };
  return { stores };
}

afterEach(() => {
  vi.resetModules();
  delete (globalThis as any).indexedDB;
});

describe("WebUI storage & submission guard regressions", () => {
  it("preserves job reference images in IndexedDB when merging an unknown-metadata update", async () => {
    const { stores } = installMockIndexedDb();
    const disk = await import("../../src/storage/indexeddb");

    const refDataUrl = "data:image/png;base64,AAAA";
    const original: SavedJob = {
      id: "ep:job-1",
      runpodId: "job-1",
      endpoint: "ep",
      status: "IN_PROGRESS",
      created: 100,
      metadataKnown: true,
      input: { ...DEFAULTS, prompt: "edit cat", num_images: 1, seed: "42", images: [refDataUrl] },
    };
    expect(await disk.put("jobs", original)).toBe(true);
    expect(stores.get("references")!.size).toBe(1);

    // An ID-only poll / recovery update with metadataKnown: false arrives.
    const unknownUpdate: SavedJob = {
      id: "ep:job-1",
      runpodId: "job-1",
      endpoint: "ep",
      status: "COMPLETED",
      remoteStatus: "COMPLETED",
      created: 100,
      metadataKnown: false,
      input: { ...DEFAULTS, prompt: "", num_images: 1, seed: "42", images: [] },
      results: [frame("42")],
    };
    expect(await disk.put("jobs", unknownUpdate)).toBe(true);

    // Reference image must still be present in both the references store and the rehydrated job.
    expect(stores.get("references")!.size).toBe(1);
    const loaded = await disk.get<SavedJob>("jobs", "ep:job-1");
    expect(loaded?.input.images).toEqual([refDataUrl]);
    expect(loaded?.results?.map(r => r.seed)).toEqual(["42"]);
  });

  it("clears SubmissionGuard when resuming an already-saved COMPLETED job (needsSave === false)", async () => {
    const guard = new SubmissionGuard();
    guard.begin("ep");
    guard.accepted("ep", "job-2");
    expect(guard.pending?.id).toBe("job-2");

    const fetchSpy = vi.fn();
    const client = new RunpodClient("ep", "key", fetchSpy as any);
    const manager = new JobManager({ update: () => {}, storageError: () => {} }, 12, undefined, undefined, guard);

    const completed: SavedJob = {
      id: "ep:job-2",
      runpodId: "job-2",
      endpoint: "ep",
      status: "COMPLETED",
      remoteStatus: "COMPLETED",
      storageError: false,
      created: 200,
      metadataKnown: true,
      input: { ...DEFAULTS, prompt: "done", num_images: 1, seed: "7" },
      results: [frame("7")],
    };

    await manager.follow(client, completed, "resume");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(guard.pending).toBeUndefined();
  });

  it("keeps newer session jobSummaries when IndexedDB put fails", async () => {
    let shouldFail = false;
    installMockIndexedDb({ failJobPut: () => shouldFail });
    const db = await import("../../src/storage/db");
    await db.setPersistence(true);

    const base: SavedJob = {
      id: "ep:job-3",
      runpodId: "job-3",
      endpoint: "ep",
      status: "COMPLETED",
      created: 300,
      metadataKnown: true,
      input: { ...DEFAULTS, prompt: "two images", num_images: 2, seed: "10" },
      results: [frame("10")],
    };
    await db.put("jobs", base);

    // Disk write now fails (e.g. quota exceeded); session retains the 2nd image.
    shouldFail = true;
    await expect(db.put("jobs", { ...base, results: [frame("10"), frame("11")] })).rejects.toThrow();

    const summaries = await db.jobSummaries();
    const row = summaries.find(s => s.id === "ep:job-3");
    expect(row?.count).toBe(2);

    // Also verify status/pendingCount updates when count === 0 and disk write fails.
    shouldFail = false;
    const queued: SavedJob = {
      id: "ep:job-4",
      runpodId: "job-4",
      endpoint: "ep",
      status: "IN_QUEUE",
      created: 400,
      metadataKnown: true,
      input: { ...DEFAULTS, prompt: "pending", num_images: 1, seed: "20" },
    };
    await db.put("jobs", queued);

    shouldFail = true;
    await expect(db.put("jobs", { ...queued, status: "WORKER_ERROR", pendingResults: [frame("20")], storageError: true })).rejects.toThrow();

    const summariesAfter = await db.jobSummaries();
    const pendingRow = summariesAfter.find(s => s.id === "ep:job-4");
    expect(pendingRow?.status).toBe("WORKER_ERROR");
    expect(pendingRow?.pendingCount).toBe(1);
  });
});
