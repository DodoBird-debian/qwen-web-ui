import type { ModelVariant } from "../api/endpoints";
import type { SavedJob } from "../api/jobs";
import type { InpaintSnapshot } from "../editor/inpaint";
import { uid } from "../lib/dom";
import { addCheckpoints, getJob, listCheckpoints, persistenceEnabled, readCheckpoint, replaceCheckpoint } from "../storage/db";
import type { Checkpoint } from "../storage/indexeddb";
import { loadPlan, savePlan, type GenerationPlan, type SavedPlan } from "./plan";
import type { CellResult, RunState, SeriesRunner } from "./runner";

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
  cells: Record<string, { status: CellResult["status"]; job?: JobLink; error?: string }>;
}
interface SeriesPlan {
  plan: SavedPlan;
  model: ModelVariant;
  inpaint?: InpaintSnapshot;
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
    readonly inpaint: InpaintSnapshot | undefined, private revision?: string,
  ) {}

  private capture(runner: SeriesRunner): SeriesState {
    const cells = Object.fromEntries(Array.from(runner.cells, ([id, cell]) => {
      const job = cell.job;
      return [id, { status: cell.status, error: cell.error, job: job && {
        id: job.id, runpodId: job.runpodId, status: job.status, created: job.created, error: job.error,
        seed: job.input.seed, count: job.input.num_images,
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
  const journal = new SeriesCheckpoint(progress.id, progress.endpoint, model, inpaint, saved.revision);
  progress.checkedUnknown.forEach(id => journal.checkedUnknown.add(id));
  const linkedJobs = new Map<string, SavedJob>();
  const cells = new Map<string, CellResult>();
  for (const cell of plan.cells) {
    const storedCell = progress.cells[cell.id];
    const link = storedCell.job;
    let job: SavedJob | undefined;
    if (link) {
      job = linkedJobs.get(link.id);
      if (!job) {
        const { seed, count, ...record } = link;
        job = await getJob(link.id) ?? { ...record,
          endpoint: journal.endpoint, input: { ...cell.input, seed, num_images: count }, model, inpaint };
        linkedJobs.set(link.id, job);
      }
    }
    const result = job?.results?.find(image => image.seed === cell.input.seed);
    const status = storedCell.status === "running" && !link ? "unknown" :
      storedCell.status === "completed" && !result ? "unavailable" : storedCell.status;
    cells.set(cell.id, { status, job, result,
      error: status === "unknown" ? "RunPod acceptance could not be confirmed." :
        status === "unavailable" ? "The saved result file is unavailable." : storedCell.error,
    });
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
    inpaint: journal.inpaint, model: journal.model,
  };
}
