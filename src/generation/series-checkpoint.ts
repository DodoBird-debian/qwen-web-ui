import type { ModelVariant } from "../api/endpoints";
import type { SavedJob } from "../api/jobs";
import { canRestoreRequest } from '../api/request-metadata';
import { nextSeed } from '../api/contract';
import type { InpaintSnapshot } from "../editor/inpaint";
import { uid } from "../lib/dom";
import { addCheckpoints, getJob, listCheckpoints, persistenceEnabled, put, readCheckpoint, replaceCheckpoint } from "../storage/db";
import type { Checkpoint } from "../storage/indexeddb";
import { loadPlan, savePlan, type GenerationPlan, type SavedPlan } from "./plan";
import type { AcceptedJobLink, CellResult, RunState, SeriesRunner } from "./runner";
import { acceptedJob, attemptsFor, resolveSavedCell, sameParameters } from './series-recovery';

const plans = "series-plan:";
const states = "series-state:";
type JobLink = Pick<SavedJob, "id" | "runpodId" | "status" | "created" | "error"> & {
  seed: string;
  count: number;
};
interface SeriesState {
  id: string;
  endpoint: string;
  title: string;
  count: number;
  started: number;
  state: RunState;
  error: string;
  checkedUnknown: string[];
  cells: Record<string, { status: CellResult["status"]; job?: JobLink; error?: string; attempts?: AcceptedJobLink[] }>;
}
interface SeriesPlan {
  plan: SavedPlan;
  model: ModelVariant;
  inpaint?: InpaintSnapshot;
}

/** Reconstruct exactly one accepted batch, including split continuations and grid identity. */
export function linkedJobMetadata(progress: SeriesState, stored: SeriesPlan, plan: GenerationPlan,
  endpoint: string, runpodId: string): SavedJob | undefined {
  if (progress.endpoint !== endpoint || !/^[A-Za-z0-9_-]+$/.test(endpoint) ||
      !/^[A-Za-z0-9_-]+$/.test(runpodId) || !['base', 'turbo'].includes(stored.model)) return;
  const id = `${endpoint}:${runpodId}`;
  const linked = Object.entries(progress.cells).filter(([, cell]) => cell.job?.id === id);
  if (!linked.length) return;
  const link = linked[0][1].job!;
  if (!Number.isInteger(link.count) || link.count < 1 || link.count > 4 || linked.length !== link.count) return;
  const cells = linked.map(([id]) => plan.cells.find(cell => cell.id === id));
  if (cells.some(cell => !cell)) return;
  let seeds: string[];
  try { seeds = Array.from({ length: link.count }, (_, i) => nextSeed(link.seed, i)); }
  catch { return; }
  const input = { ...cells.find(cell => cell!.input.seed === link.seed)?.input,
    seed: link.seed, num_images: link.count } as SavedJob['input'];
  if (!input.prompt) return;
  const job: SavedJob = { id, runpodId, endpoint, status: link.status, created: link.created,
    error: link.error, input, model: stored.model, inpaint: stored.inpaint, metadataKnown: true };
  if (new Set(cells.map(cell => cell!.input.seed)).size !== seeds.length || cells.some((cell, i) => {
    const other = linked[i][1].job!;
    return other.runpodId !== runpodId || other.seed !== link.seed || other.count !== link.count ||
      !seeds.includes(cell!.input.seed) || !sameParameters(job, cell!);
  })) return;
  return job;
}

function metadataBeforeLink(progress: SeriesState, stored: SeriesPlan, plan: GenerationPlan,
  endpoint: string, runpodId: string) {
  if (Object.values(progress.cells).some(cell => cell.job?.id === `${endpoint}:${runpodId}`)) return;
  const uncertain = unresolvedCells(progress);
  if (!uncertain.length || uncertain.length > 4 ||
      !plan.requests.some(request => uncertain.every(([id]) => request.cells.some(cell => cell.id === id)))) return;
  const first = plan.cells.find(cell => cell.id === uncertain[0][0]);
  if (!first) return;
  const link: JobLink = { id: `${endpoint}:${runpodId}`, runpodId, status: 'IN_QUEUE',
    created: progress.started, seed: first.input.seed, count: uncertain.length };
  const cells = { ...progress.cells };
  uncertain.forEach(([id, cell]) => { cells[id] = { ...cell, job: link, status: 'running' }; });
  const value = { ...progress, cells };
  const metadata = linkedJobMetadata(value, stored, plan, endpoint, runpodId);
  return metadata && { metadata, value };
}

async function attachMetadata(record: SavedJob | undefined, metadata: SavedJob): Promise<SavedJob> {
  if (record && (record.id !== metadata.id || record.endpoint !== metadata.endpoint ||
      record.runpodId !== metadata.runpodId || !canRestoreRequest(record))) return record;
  const restored = record ? { ...record, input: metadata.input, model: metadata.model,
    inpaint: metadata.inpaint, metadataKnown: true } : metadata;
  await put('jobs', restored);
  return await getJob(restored.id) ?? restored;
}

/** Receipt-first collection uses the same validated plan metadata as opening a series. */
export async function restoreSeriesJobMetadata(endpoint: string, runpodId: string,
  record?: SavedJob, seriesId?: string): Promise<SavedJob | undefined> {
  if (record && !canRestoreRequest(record)) return record;
  const saved = seriesId ? [await readCheckpoint<SeriesState>(states + seriesId)] : await savedSeries();
  const candidates: SavedJob[] = [];
  for (const entry of saved) {
    if (!entry || entry.value.endpoint !== endpoint || (seriesId && entry.value.id !== seriesId)) continue;
    const stored = await readCheckpoint<SeriesPlan>(plans + entry.value.id);
    if (!stored) continue;
    const plan = loadPlan(stored.value.plan);
    let metadata = linkedJobMetadata(entry.value, stored.value, plan, endpoint, runpodId);
    // The receipt may commit before known(job) updates the per-cell links. The
    // persisted pre-POST marker identifies exactly one batch in that series.
    const beforeLink = !metadata && seriesId && metadataBeforeLink(entry.value, stored.value, plan, endpoint, runpodId);
    if (beforeLink) {
      if (!await replaceCheckpoint(states + entry.value.id, entry.revision, { revision: uid(), value: beforeLink.value }))
        throw new Error('The series changed while recovering its accepted job. Reopen it before checking status.');
      metadata = beforeLink.metadata;
    }
    if (metadata) candidates.push(metadata);
  }
  // Conflicting series ownership must not attach arbitrary edit snapshots.
  return candidates.length === 1 ? attachMetadata(record, candidates[0]) : record;
}

export function unresolvedCells(state: SeriesState) {
  return Object.entries(state.cells).filter(([id, value]) =>
    (value.status === "unknown" || (value.status === "running" && !value.job)) &&
    !state.checkedUnknown.includes(id));
}

export function savedSeries() {
  return listCheckpoints<SeriesState>(states);
}

export class SeriesCheckpoint {
  private latest?: string;
  private queued?: string;
  private tail = Promise.resolve();
  private problem?: Error;
  readonly checkedUnknown = new Set<string>();

  constructor(
    readonly id: string, readonly endpoint: string, readonly model: ModelVariant,
    readonly inpaint: InpaintSnapshot | undefined, private revision?: string, baseline?: SeriesState,
  ) {
    if (baseline) this.latest = this.queued = JSON.stringify(baseline);
  }

  private capture(runner: SeriesRunner): SeriesState {
    const cells = Object.fromEntries(Array.from(runner.cells, ([id, cell]) => {
      const job = cell.job;
      const accepted = cell.accepted ?? (job && acceptedJob(job));
      return [id, { status: cell.status, error: cell.error, attempts: attemptsFor(cell), job: job && {
        id: accepted!.id, runpodId: accepted!.runpodId, status: job.status, created: job.created, error: job.error,
        seed: accepted!.seed, count: accepted!.count,
      } }];
    }));
    return { id: this.id, endpoint: this.endpoint,
      title: runner.plan.cells[0].input.prompt.slice(0, 80),
      count: runner.plan.cells.length, started: runner.started, state: runner.state, error: runner.error,
      checkedUnknown: [...this.checkedUnknown], cells };
  }

  async save(runner: SeriesRunner) {
    if (!persistenceEnabled()) {
      if (this.revision) throw new Error("Enable browser storage to update this saved series.");
      return;
    }
    if (this.problem) throw this.problem;
    const value = this.capture(runner);
    const signature = JSON.stringify(value);
    if (signature === this.queued) return this.tail;
    this.queued = signature;
    this.tail = this.tail.then(async () => {
      if (this.problem) throw this.problem;
      if (signature === this.latest) return;
      const next = { revision: uid(), value };
      if (!this.revision) {
        const plan = { revision: uid(), value: {
          plan: savePlan(runner.plan), model: this.model, inpaint: this.inpaint,
        } };
        await addCheckpoints([[plans + this.id, plan], [states + this.id, next]]);
      } else if (!await replaceCheckpoint(states + this.id, this.revision, next)) {
        throw new Error("Another tab updated this series. Reopen it to see its current status.");
      }
      this.revision = next.revision;
      this.latest = signature;
    }).catch((error: unknown) => {
      this.problem = error instanceof Error ? error : new Error(String(error));
      throw this.problem;
    });
    return this.tail;
  }
}

export async function openSeries(saved: Checkpoint<SeriesState>) {
  const progress = saved.value;
  const stored = await readCheckpoint<SeriesPlan>(plans + progress.id);
  if (!stored) throw new Error("The saved series plan is missing.");
  const { model, inpaint } = stored.value;
  const plan = loadPlan(stored.value.plan);
  const journal = new SeriesCheckpoint(progress.id, progress.endpoint, model, inpaint, saved.revision, progress);
  progress.checkedUnknown.forEach(id => journal.checkedUnknown.add(id));
  const linkedJobs = new Map<string, SavedJob>();
  const loadedJobs = new Map<string, SavedJob | undefined>();
  const cells = new Map<string, CellResult>();
  for (const cell of plan.cells) {
    const storedCell = progress.cells[cell.id] ?? { status: 'unknown' as const };
    const link = storedCell.job;
    let job: SavedJob | undefined;
    let found: SavedJob | undefined;
    if (link) {
      job = linkedJobs.get(link.id);
      if (!job) {
        found = await getJob(link.id);
        const metadata = linkedJobMetadata(progress, stored.value, plan, journal.endpoint, link.runpodId);
        if (found && metadata && canRestoreRequest(found)) found = await attachMetadata(found, metadata);
        loadedJobs.set(link.id, found);
        job = found ?? metadata ?? { id: link.id, runpodId: link.runpodId, status: link.status, created: link.created,
          endpoint: journal.endpoint, input: { ...cell.input, seed: link.seed, num_images: link.count },
          metadataKnown: false };
        linkedJobs.set(link.id, job);
      } else found = loadedJobs.get(link.id);
    }
    const status = storedCell.status === 'running' && !link ? 'unknown' : storedCell.status;
    const previous: CellResult = { status, job, attempts: storedCell.attempts,
      accepted: link && { id: link.id, runpodId: link.runpodId, seed: link.seed, count: link.count },
      error: status === 'unknown' ? 'RunPod acceptance could not be confirmed.' : storedCell.error };
    cells.set(cell.id, resolveSavedCell(cell, previous, found, journal.endpoint, model));
  }
  return { journal, plan, progress, cells, jobs: [...linkedJobs.values()] };
}

export async function discardSeries(id: string) {
  const saved = await readCheckpoint<SeriesState>(states + id);
  if (!saved) return;
  if (unresolvedCells(saved.value).length || Object.values(saved.value.cells).some(cell => cell.status === "running"))
    throw new Error("Resolve the outstanding request before removing this series record.");
  if (!await replaceCheckpoint(states + id, saved.revision, undefined))
    throw new Error("The series changed while it was being removed. Refresh and try again.");
  const plan = await readCheckpoint(plans + id);
  if (plan) await replaceCheckpoint(plans + id, plan.revision, undefined);
}

export function recoveredJob(
  journal: SeriesCheckpoint, plan: GenerationPlan, cells: [string, CellResult][], runpodId: string, created: number,
): SavedJob {
  const input = plan.cells.find(cell => cell.id === cells[0][0])!.input;
  return { id: `${journal.endpoint}:${runpodId}`, runpodId, endpoint: journal.endpoint,
    status: "IN_QUEUE", created, input: { ...input, num_images: cells.length },
    metadataKnown: true,
    inpaint: journal.inpaint, model: journal.model,
  };
}
