import * as disk from "./indexeddb";
import { isEmptyFailure, jobSummary, type JobSummary } from "./job-summary";
import type { SavedJob } from "../api/jobs";
import { quarantineSavedDuplicates } from '../api/response-capture';
import { hasKnownRequest } from '../api/request-metadata';
import { MemoryRepository, type StoreName } from "../state/repository";
const session = new MemoryRepository();
let persistent = false;
const profiles = new Map<string, unknown>();
// Mode transitions and mutations share one linear order. A save received during
// enablement runs only after migration and resolves only after its durable write.
let mutations: Promise<unknown> = Promise.resolve();
let enabling: Promise<void> | undefined;
function mutate<T>(action: () => Promise<T>): Promise<T> {
  const next = mutations.catch(() => {}).then(action);
  mutations = next;
  return next;
}
export function persistenceEnabled() {
  return persistent;
}
export function readCheckpoint<T>(key: string) {
  return persistent ? disk.readCheckpoint<T>(key) : Promise.resolve(undefined);
}
export function listCheckpoints<T>(prefix: string) {
  return persistent ? disk.listCheckpoints<T>(prefix) : Promise.resolve([]);
}
export function addCheckpoints(entries: [string, disk.Checkpoint<unknown>][]) {
  if (!persistent) throw new Error("Browser storage is disabled.");
  return disk.addCheckpoints(entries);
}
export function replaceCheckpoint<T>(key: string, previous: string | undefined, next: disk.Checkpoint<T> | undefined) {
  return persistent ? disk.replaceCheckpoint(key, previous, next) : Promise.resolve(false);
}
export function setPersistence(enabled: boolean): Promise<void> {
  const transition = mutate(async () => {
    if (!enabled) { persistent = false; return; }
    if (persistent) return;
    const superseded: [StoreName, string][] = [];
    for (const store of ["projects", "jobs"] as const)
      for (const item of await session.list(store))
        if (!(await disk.put(store, item, true))) superseded.push([store, item.id]);
    // Profiles may change during the awaited image copies. Publish them and the
    // new mode together, after every repository snapshot has committed.
    for (const [endpoint, profile] of profiles) disk.saveProfile(endpoint, profile);
    for (const [store, id] of superseded) await session.remove(store, id);
    persistent = true;
  });
  enabling = enabled ? transition : undefined;
  void transition.then(() => { if (enabling === transition) enabling = undefined; },
    () => { if (enabling === transition) enabling = undefined; });
  return transition;
}
export function put(store: StoreName, value: any): Promise<void> {
  const snapshot = structuredClone(value), transition = enabling;
  return mutate(async () => {
    let failed: unknown;
    if (transition) try { await transition; } catch (error) { failed = error; }
    await putNow(store, snapshot);
    // A failed migration must not silently turn an in-flight durable save into
    // successful session-only storage. Keep its latest bytes and report failure.
    if (failed) throw failed;
  });
}
async function putNow(store: StoreName, value: any) {
  const cached = store === 'jobs' ? session.get<SavedJob>(store, value.id) : undefined;
  if (store === "jobs" && !value.results?.length && !value.pendingResults?.length && !value.receivedResponses?.length &&
      cached?.results?.length && !(hasKnownRequest(value) && !hasKnownRequest(cached))) return;
  if (store === "jobs") {
    await quarantineSavedDuplicates(value);
    if (cached) value = await disk.mergeJobImages(cached, value);
  }
  try {
    if (persistent && !(await disk.put(store, value))) {
      await session.remove(store, value.id);
      return;
    }
  } catch (error) {
    if (store === "jobs" && value && typeof value === "object") {
      await session.put(store, { ...value, storageError: true });
    } else {
      await session.put(store, value);
    }
    throw error;
  }
  await session.put(store, value);
}
export function markJobStorageError(record: SavedJob): Promise<void> {
  const snapshot = structuredClone({
    ...record,
    storageError: true,
  });
  return mutate(async () => {
    const cached = session.get<SavedJob>("jobs", snapshot.id);
    if (cached) {
      await session.put("jobs", {
        ...cached,
        storageError: true,
        storageQuotaExceeded: snapshot.storageQuotaExceeded,
        storageErrorMessage: snapshot.storageErrorMessage,
      });
    } else {
      await session.put("jobs", snapshot);
    }
  });
}
export async function getJob(id: string): Promise<SavedJob | undefined> {
  const cached = session.get<SavedJob>("jobs", id);
  const saved = persistent ? await disk.get<SavedJob>("jobs", id) : undefined;
  const repairing = [cached, saved].some(job => job?.results?.some((image, index, all) =>
    all.findIndex(other => other.seed === image.seed) !== index));
  let selected = cached ?? saved;
  if (cached && saved && (cached.results?.length || cached.pendingResults?.length || cached.receivedResponses?.length ||
      saved.results?.length || saved.pendingResults?.length || saved.receivedResponses?.length))
    selected = await disk.mergeJobImages(saved, cached);
  else if (saved?.results?.length && !cached?.results?.length) selected = saved;
  else if (!cached?.results?.length && !cached?.input?.prompt && saved?.input?.prompt) selected = saved;
  if (selected && repairing) {
    await quarantineSavedDuplicates(selected);
    try { await put('jobs', selected); }
    catch { selected.storageError = true; }
  }
  return selected;
}
export async function jobFrames(id: string) {
  const cached = session.pick("jobs", id, (job: SavedJob) => job.results);
  const saved = persistent ? await disk.jobFrames(id) : [];
  if (!cached?.length) return saved;
  const seeds = new Set(saved.map(frame => frame.seed));
  return [...saved, ...cached.filter(frame => !seeds.has(frame.seed))];
}
export async function jobSummaries(): Promise<JobSummary[]> {
  const rows = new Map<string, JobSummary>();
  for (const row of session.select("jobs", jobSummary)) rows.set(row.id, row);
  if (persistent)
    for (const row of await disk.jobSummaries()) {
      const local = rows.get(row.id);
      if (!local) { rows.set(row.id, row); continue; }
      const localFailed = session.pick('jobs', row.id, (job: SavedJob) => !!job.storageError);
      if (row.count > local.count) { rows.set(row.id, row); continue; }
      if (local.count > row.count) continue;
      if ((row.pendingCount ?? 0) > (local.pendingCount ?? 0)) { rows.set(row.id, row); continue; }
      if ((local.pendingCount ?? 0) > (row.pendingCount ?? 0) || localFailed) continue;
      rows.set(row.id, row);
    }
  return [...rows.values()].sort((a, b) => b.created - a.created);
}
export async function list<T = any>(store: "projects"): Promise<T[]> {
  const items = new Map<string, any>();
  if (persistent)
    for (const item of await disk.list(store)) items.set(item.id, item);
  for (const item of await session.list<any>(store))
    if (!items.has(item.id) || items.get(item.id).created < item.created) items.set(item.id, item);
  return [...items.values()].sort((a, b) => b.created - a.created);
}
export function remove(store: StoreName, id: string) {
  return mutate(async () => {
    if (persistent) await disk.remove(store, id);
    await session.remove(store, id);
  });
}
export function trimHistory(limit: number) { return mutate(() => trimHistoryNow(limit)); }
async function trimHistoryNow(limit: number) {
  const summary = new Map<string, JobSummary>();
  if (persistent)
    for (const item of await disk.jobSummaries()) summary.set(item.id, item);
  for (const item of session.select('jobs', jobSummary)) {
    const stored = summary.get(item.id);
    summary.set(item.id, { ...item, count: Math.max(item.count, stored?.count || 0),
      pendingCount: stored && stored.pendingCount === undefined ? undefined : Math.max(item.pendingCount, stored?.pendingCount || 0) });
  }
  const records = [...summary.values()].sort((a, b) => b.created - a.created);
  const empty: JobSummary[] = [];
  for (const record of records) {
    if (!['FAILED', 'CANCELLED', 'TIMED_OUT', 'EXPIRED'].includes(record.status) || record.count || record.pendingCount) continue;
    if (session.pick('jobs', record.id, isEmptyFailure) === false) continue;
    // Old summaries predate pendingCount. Classify those records before
    // applying the empty-failure limit, without changing their stored bytes.
    if (persistent && record.pendingCount === undefined && !await disk.removeEmptyFailure(record.id, false)) continue;
    empty.push(record);
  }
  for (const record of empty.slice(limit)) {
    if (session.pick('jobs', record.id, isEmptyFailure) === false) continue;
    if (!persistent || await disk.removeEmptyFailure(record.id)) session.removeEmptyFailure(record.id);
  }
}
export function saveProfile(endpoint: string, profile: unknown): boolean {
  profiles.set(endpoint, profile);
  return persistent ? disk.saveProfile(endpoint, profile) : true;
}
export function loadProfile(endpoint: string) {
  return (
    profiles.get(endpoint) ?? (persistent ? disk.loadProfile(endpoint) : null)
  );
}
export function clearProfile(endpoint: string): boolean {
  profiles.delete(endpoint);
  return persistent ? disk.clearProfile(endpoint) : true;
}
