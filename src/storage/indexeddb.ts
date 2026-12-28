import type { ResultImage, SavedJob } from "../api/jobs";
import { hasAllDeliveredImages, isEmptyFailure, jobSummary, type JobSummary } from "./job-summary";
import { uid } from '../lib/dom';
import { quarantineSavedDuplicates } from '../api/response-capture';
import { hasKnownRequest } from '../api/request-metadata';

const jobStores = ["jobs", "job-summaries", "job-frames", "references"];
const MISSING_REFERENCES_WARNING =
  "Some saved reference images could not be loaded from browser storage.";

async function loadJobReferences(
  store: IDBObjectStore,
  referenceKeys: unknown,
): Promise<{ images: string[]; missing: boolean }> {
  if (referenceKeys === undefined) return { images: [], missing: false };
  if (!Array.isArray(referenceKeys)) return { images: [], missing: true };
  const images: string[] = [];
  let missing = false;
  for (const key of referenceKeys) {
    if (typeof key !== "string" || !key) {
      missing = true;
      continue;
    }
    const entry = (await read(store.get(key))) as { value?: unknown } | undefined;
    if (typeof entry?.value === "string") images.push(entry.value);
    else missing = true;
  }
  return { images, missing };
}

export async function sameBlob(a: Blob, b: Blob): Promise<boolean> {
  if (a === b) return true;
  if (a.size !== b.size || a.type !== b.type) return false;
  // Bound scratch memory even for full-resolution source/mask snapshots.
  for (let offset = 0; offset < a.size; offset += 1024 * 1024) {
    const [left, right] = await Promise.all([a.slice(offset, offset + 1024 * 1024).arrayBuffer(),
      b.slice(offset, offset + 1024 * 1024).arrayBuffer()]);
    const bytes = new Uint8Array(left), other = new Uint8Array(right);
    if (bytes.some((value, index) => value !== other[index])) return false;
  }
  return true;
}

async function sameEdit(a: SavedJob['inpaint'], b: SavedJob['inpaint']): Promise<boolean> {
  if (a === b) return true;
  if (!a || !b) return false;
  const geometry = (snapshot: NonNullable<SavedJob['inpaint']>) => {
    const t = snapshot.transform, p = snapshot.placement;
    return [t.sourceWidth, t.sourceHeight, t.crop.x, t.crop.y, t.crop.width, t.crop.height,
      t.width, t.height, t.scale, t.padX, t.padY, p ? [p.x, p.y, p.width, p.height] : null];
  };
  return JSON.stringify(geometry(a)) === JSON.stringify(geometry(b)) &&
    await sameBlob(a.source, b.source) && await sameBlob(a.mask, b.mask);
}

/** Preserve verified raw frames; enrich only matching raw pixels and edit context. */
export async function mergeJobImages(previous: SavedJob, incoming: SavedJob): Promise<SavedJob> {
  if (previous.id !== incoming.id || (previous.endpoint && incoming.endpoint && previous.endpoint !== incoming.endpoint) ||
      (previous.runpodId && incoming.runpodId && previous.runpodId !== incoming.runpodId))
    throw new Error('Cannot merge results from different jobs.');
  previous = { ...previous }; incoming = { ...incoming };
  await quarantineSavedDuplicates(previous); await quarantineSavedDuplicates(incoming);
  const results = [...(previous.results ?? [])];
  const knownSeeds = new Map(results.map((image, index) => [image.seed, index]));
  const hadComposite = results.some(image => image.composite);
  const promoteContext = !previous.inpaint && !!incoming.inpaint && !hadComposite;
  let editMatches: Promise<boolean> | undefined, conflict = false;
  for (const image of incoming.results ?? []) {
    const index = knownSeeds.get(image.seed), prior = index === undefined ? undefined : results[index];
    if (prior?.composite) continue; // A stale writer cannot clear a verified composite.
    if (!image.composite) {
      if (!prior) { knownSeeds.set(image.seed, results.length); results.push(image); }
      continue;
    }
    editMatches ??= promoteContext ? Promise.resolve(true) : sameEdit(previous.inpaint, incoming.inpaint);
    const compatible = await editMatches && (!prior || (prior.width === image.width && prior.height === image.height &&
      prior.mime === image.mime && await sameBlob(prior.blob, image.blob)));
    if (compatible) {
      if (index === undefined) { knownSeeds.set(image.seed, results.length); results.push(image); }
      else results[index] = { ...prior!, composite: image.composite };
    } else {
      conflict = true;
      if (!prior) { const { composite, ...raw } = image; knownSeeds.set(image.seed, results.length); results.push(raw); }
    }
  }
  const validatedSeeds = new Set(results.map(image => image.seed));
  const pendingResults: ResultImage[] = [];
  for (const image of [...(previous.pendingResults ?? []), ...(incoming.pendingResults ?? [])]) {
    if (validatedSeeds.has(image.seed)) continue;
    const candidates = pendingResults.filter(existing => existing.seed === image.seed);
    if (candidates.some(existing => existing.blob === image.blob ||
        (image.recoveryHash && existing.recoveryHash === image.recoveryHash))) continue;
    // The same job can be read repeatedly. Keep room for a second version of
    // each frame without letting undecodable responses grow the cache forever.
    if (candidates.length === 2) pendingResults[pendingResults.indexOf(candidates[1])] = image;
    else if (pendingResults.length < 8) pendingResults.push(image);
  }
  const receivedResponses: NonNullable<SavedJob['receivedResponses']> = [];
  for (const response of [...(previous.receivedResponses ?? []), ...(incoming.receivedResponses ?? [])]) {
    const known = receivedResponses.find(item => item.id === response.id);
    if (known) {
      if (!await sameBlob(known.blob, response.blob)) throw new Error('Captured response identity conflicts. Download the current response before continuing.');
    } else {
      let duplicate = false;
      for (const prior of receivedResponses) if (await sameBlob(prior.blob, response.blob)) { duplicate = true; break; }
      if (!duplicate) receivedResponses.push(response);
    }
  }
  if (receivedResponses.length > 8)
    throw new Error('Too many conflicting captured responses. Download the current response before retrying storage.');
  const protocolError = incoming.protocolError ?? previous.protocolError;
  const requestOwner = hasKnownRequest(previous) && !hasKnownRequest(incoming) ? previous : incoming;
  const merged = {
    ...incoming,
    protocolError,
    receivedResponses,
    remoteStatus: incoming.remoteStatus ?? previous.remoteStatus,
    returnedSeeds: incoming.returnedSeeds ?? previous.returnedSeeds,
    deliverySeeds: incoming.deliverySeeds ?? previous.deliverySeeds,
    outputMeta: incoming.outputMeta ?? previous.outputMeta,
    inpaint: previous.inpaint ?? (hadComposite ? undefined : incoming.inpaint),
    input: conflict && hasKnownRequest(previous) ? previous.input : requestOwner.input,
    model: requestOwner.model ?? (hasKnownRequest(previous) ? previous.model : undefined),
    metadataKnown: hasKnownRequest(requestOwner) ? true : requestOwner.metadataKnown,
    results,
    pendingResults,
  };
  return {
    ...merged,
    status: protocolError ? 'WORKER_ERROR' : merged.status,
    warning: conflict ? [incoming.warning,
      'A composite used different raw pixels or edit settings. The saved raw output was preserved.'].filter(Boolean).join(' ')
      : incoming.warning,
    error: protocolError ?? (!incoming.error && previous.error?.startsWith('Local composite failed') && results.some(image => !image.composite)
      ? previous.error : incoming.error?.startsWith('Local composite failed') && results.length && results.every(image => image.composite)
        ? undefined : incoming.error),
    decodeFailures: pendingResults.length > 0 ||
      (!hasAllDeliveredImages(merged) && !!(previous.decodeFailures || incoming.decodeFailures)),
  };
}
function read<T>(op: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    op.onsuccess = () => resolve(op.result);
    op.onerror = () => reject(op.error);
  });
}
function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("Storage transaction aborted"));
    tx.onerror = () => reject(tx.error);
  });
}

async function transactionResult<T>(tx: IDBTransaction, operation: () => Promise<T>) {
  const done = committed(tx);
  const result = operation().catch(error => {
    try { tx.abort(); } catch { /* IndexedDB may have aborted already. */ }
    throw error;
  });
  const [value] = await Promise.all([result, done]);
  return value;
}

// Keep each exact worker reference once. The hash selects a bucket, and exact
// string comparison disambiguates collisions even on HTTP without Web Crypto.
async function referenceKey(store: IDBObjectStore, value: string) {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
  const bucket = `${value.length}-${hash >>> 0}`;
  const entries = await read(store.index("bucket").getAll(bucket)) as { id: string; value: string }[];
  const existing = entries.find(item => item.value === value);
  if (existing) return existing.id;
  let suffix = 0;
  while (entries.some(item => item.id === bucket + "/" + suffix)) suffix++;
  const id = bucket + "/" + suffix;
  await read(store.add({ id, bucket, value }));
  return id;
}

async function forgetReferences(tx: IDBTransaction, keys: unknown) {
  if (!Array.isArray(keys) || !keys.length) return;
  const owners = tx.objectStore("jobs").index("reference-keys");
  for (const id of new Set(keys)) {
    if (typeof id !== "string" || !id) continue;
    if (await read(owners.count(id)) === 0) await read(tx.objectStore("references").delete(id));
  }
}
async function storeJob(tx: IDBTransaction, job: SavedJob, oldKeys: unknown) {
  const keys: string[] = [];
  for (const image of Array.isArray(job.input?.images) ? job.input.images : [])
    keys.push(await referenceKey(tx.objectStore("references"), image));
  const { results, ...rest } = job;
  await read(tx.objectStore("jobs").put({
    ...rest,
    input: job.input && typeof job.input === "object" ? { ...job.input, images: [] } : job.input,
    referenceKeys: keys,
    storageRevision: uid(),
  }));
  if (results?.length) tx.objectStore("job-frames").put(results, job.id);
  else tx.objectStore("job-frames").delete(job.id);
  tx.objectStore("job-summaries").put(jobSummary(job));
  const priorKeys = Array.isArray(oldKeys) ? oldKeys : [];
  await forgetReferences(tx, priorKeys.filter((key): key is string => typeof key === "string" && !keys.includes(key)));
}

const DB_NAME = "qwen-image-studio";
let connection: Promise<IDBDatabase> | undefined;
function db(): Promise<IDBDatabase> {
  return (connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 5);
    request.onupgradeneeded = (event) => {
      if (!request.result.objectStoreNames.contains('checkpoints')) request.result.createObjectStore("checkpoints");
      if (event.oldVersion >= 3) return;
      if (!request.result.objectStoreNames.contains("projects"))
        request.result.createObjectStore("projects", { keyPath: "id" });
      if (!request.result.objectStoreNames.contains("jobs"))
        request.result.createObjectStore("jobs", { keyPath: "id" });
      const tx = request.transaction!;
      const jobs = tx.objectStore("jobs");
      if (!jobs.indexNames.contains("status-created"))
        jobs.createIndex("status-created", ["status", "created"]);
      jobs.createIndex("reference-keys", "referenceKeys", { multiEntry: true });
      request.result.createObjectStore("job-summaries", { keyPath: "id" });
      request.result.createObjectStore("job-frames");
      request.result.createObjectStore("references", { keyPath: "id" }).createIndex("bucket", "bucket");
      const legacy = jobs.openCursor();
      legacy.onsuccess = () => {
        const cursor = legacy.result;
        if (cursor) storeJob(tx, cursor.value, []).then(() => cursor.continue(), () => tx.abort());
      };
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => {
        request.result.close();
        connection = undefined;
      };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    connection = undefined;
    throw error;
  }));
}
export interface Checkpoint<T> {
  revision: string;
  value: T;
}
export async function readCheckpoint<T>(key: string): Promise<Checkpoint<T> | undefined> {
  const database = await db();
  return read(database.transaction("checkpoints").objectStore("checkpoints").get(key));
}
export async function listCheckpoints<T>(prefix: string): Promise<Checkpoint<T>[]> {
  const database = await db();
  return read(database.transaction("checkpoints").objectStore("checkpoints")
    .getAll(IDBKeyRange.bound(prefix, prefix + "\uffff")));
}
export async function addCheckpoints(entries: [string, Checkpoint<unknown>][]): Promise<void> {
  const database = await db();
  const tx = database.transaction("checkpoints", "readwrite");
  const store = tx.objectStore("checkpoints");
  await transactionResult(tx, async () => {
    await Promise.all(entries.map(([key, value]) => read(store.add(value, key))));
  });
}
export async function replaceCheckpoint<T>(
  key: string, previous: string | undefined, next: Checkpoint<T> | undefined,
): Promise<boolean> {
  const database = await db();
  const tx = database.transaction("checkpoints", "readwrite");
  const store = tx.objectStore("checkpoints");
  return transactionResult(tx, async () => {
    const current = await read(store.get(key));
    if (current?.revision !== previous) return false;
    if (next) await read(store.put(next, key));
    else await read(store.delete(key));
    return true;
  });
}
export async function put(
  store: "projects" | "jobs",
  value: any,
  migrating = false,
): Promise<boolean> {
  const database = await db();
  if (store === 'projects') {
    const tx = database.transaction(store, 'readwrite'), records = tx.objectStore(store);
    return transactionResult(tx, async () => {
      if (migrating && (await read(records.get(value.id)))?.created >= value.created) return false;
      await read(records.put(value));
      return true;
    });
  }
  const incoming = structuredClone(value) as SavedJob;
  await quarantineSavedDuplicates(incoming);
  for (let attempt = 0; attempt < 8; attempt++) {
    const snapshotTx = database.transaction(['jobs', 'job-frames', 'references']);
    const [old, frames, oldImages] = await transactionResult(snapshotTx, async () => {
      const [record, jobFrames] = await Promise.all([
        read(snapshotTx.objectStore('jobs').get(incoming.id)),
        read(snapshotTx.objectStore('job-frames').get(incoming.id)) as Promise<ResultImage[] | undefined>,
      ]);
      const { images } = await loadJobReferences(snapshotTx.objectStore('references'), record?.referenceKeys);
      return [record, jobFrames, images];
    });
    if (frames?.length && !incoming.results?.length && !incoming.pendingResults?.length && !incoming.receivedResponses?.length &&
        !(hasKnownRequest(incoming) && !hasKnownRequest(old))) return false;
    // Blob reads complete before opening the write transaction. Native
    // transactions would otherwise auto-commit while awaiting external I/O.
    const previous = old
      ? {
          ...old,
          input: old.input && typeof old.input === "object" ? { ...old.input, images: oldImages } : old.input,
          results: frames ?? [],
        }
      : undefined;
    const merged = previous ? await mergeJobImages(previous, incoming) : incoming;
    const tx = database.transaction(jobStores, 'readwrite');
    const committed = await transactionResult(tx, async () => {
      const current = await read(tx.objectStore('jobs').get(incoming.id));
      if (!!current !== !!old || current?.storageRevision !== old?.storageRevision) return false;
      await storeJob(tx, merged, current?.referenceKeys || []);
      return true;
    });
    if (committed) return true;
  }
  throw new Error('Another tab kept updating this job. Retry saving the received images.');
}
export async function get<T>(store: "projects" | "jobs", id: string): Promise<T | undefined> {
  const database = await db();
  if (store === "projects") return read(database.transaction(store).objectStore(store).get(id));
  const tx = database.transaction(jobStores);
  const record = await read(tx.objectStore("jobs").get(id));
  if (!record) return;
  const { referenceKeys, storageRevision, ...job } = record;
  const [frames, refs] = await Promise.all([
    read(tx.objectStore("job-frames").get(id)),
    loadJobReferences(tx.objectStore("references"), referenceKeys),
  ]);
  if (frames) job.results = frames;
  if (job.input && typeof job.input === "object") {
    if (referenceKeys !== undefined) {
      job.input.images = refs.images;
    } else if (Array.isArray(job.input.images)) {
      job.input.images = job.input.images.filter((value: unknown): value is string => typeof value === "string");
    } else {
      job.input.images = [];
    }
  }
  if (refs.missing) {
    const existing = typeof job.warning === "string" ? job.warning : "";
    if (!existing.includes(MISSING_REFERENCES_WARNING)) {
      job.warning = existing ? `${existing} ${MISSING_REFERENCES_WARNING}` : MISSING_REFERENCES_WARNING;
    }
  }
  return job as T;
}
export async function jobFrames(id: string): Promise<ResultImage[]> {
  const database = await db();
  return await read(database.transaction("job-frames").objectStore("job-frames").get(id)) || [];
}
export async function jobSummaries(): Promise<JobSummary[]> {
  const database = await db();
  return read(database.transaction("job-summaries").objectStore("job-summaries").getAll());
}
export async function list<T = any>(store: "projects"): Promise<T[]> {
  const database = await db();
  const records = await read(database.transaction(store).objectStore(store).getAll());
  return records.sort((a, b) => b.created - a.created);
}
export async function remove(store: "projects" | "jobs", id: string): Promise<void> {
  const database = await db();
  const tx = database.transaction(store === "jobs" ? jobStores : store, "readwrite");
  await transactionResult(tx, async () => {
    const records = tx.objectStore(store);
    const job = store === "jobs" && await read(records.get(id));
    await read(records.delete(id));
    if (store === "jobs") {
      tx.objectStore("job-frames").delete(id);
      tx.objectStore("job-summaries").delete(id);
      await forgetReferences(tx, job?.referenceKeys || []);
    }
  });
}
/** Check/delete an empty terminal failure against one current transaction snapshot. */
export async function removeEmptyFailure(id: string, apply = true): Promise<boolean> {
  const database = await db();
  const tx = database.transaction(jobStores, apply ? "readwrite" : "readonly");
  return transactionResult(tx, async () => {
    const records = tx.objectStore("jobs");
    const job = await read(records.get(id));
    const frames = await read(tx.objectStore("job-frames").get(id)) as ResultImage[] | undefined;
    if (!isEmptyFailure(job) || frames?.length)
      return false;
    if (!apply) return true;
    await read(records.delete(id));
    tx.objectStore("job-frames").delete(id);
    tx.objectStore("job-summaries").delete(id);
    await forgetReferences(tx, job.referenceKeys || []);
    return true;
  });
}
export async function summaries(
  store: "projects" | "jobs",
): Promise<{ id: string; created: number; status?: string }[]> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const out: { id: string; created: number; status?: string }[] = [];
    const tx = database.transaction(store);
    if (store === "jobs") {
      const request = tx
        .objectStore(store)
        .index("status-created")
        .openKeyCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const [status, created] = cursor.key as [string, number];
        out.push({ id: String(cursor.primaryKey), status, created });
        cursor.continue();
      };
    } else {
      const request = tx.objectStore(store).openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const { id, created, status } = cursor.value;
        out.push({ id, created, status });
        cursor.continue();
      };
    }
    tx.oncomplete = () => resolve(out.sort((a, b) => b.created - a.created));
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
export function saveProfile(endpoint: string, profile: unknown): boolean {
  try {
    localStorage.setItem(`qwen-profile:${endpoint}`, JSON.stringify(profile));
    return true;
  } catch {
    return false;
  }
}
export function loadProfile(endpoint: string): any {
  try {
    return JSON.parse(
      localStorage.getItem(`qwen-profile:${endpoint}`) || "null",
    );
  } catch {
    return null;
  }
}
export function clearProfile(endpoint: string): boolean {
  try {
    localStorage.removeItem(`qwen-profile:${endpoint}`);
    return true;
  } catch {
    return false;
  }
}
