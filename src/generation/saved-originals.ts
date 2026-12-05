import { nextSeed } from '../api/contract';
import { hasKnownRequest } from '../api/request-metadata';
import type { ModelVariant } from '../api/endpoints';
import type { PlannedRequest } from './plan';
import type { SeriesRunner } from './runner';
import { attemptsFor, sameParameters } from './series-recovery';
import { getJob } from '../storage/db';

export interface SavedOriginalWarning { cellId: string; label: string; seed: string; jobId: string; runpodId: string; steps: number; cfg: number }
export async function savedOriginalWarnings(runner: SeriesRunner, requests: PlannedRequest[],
  scope: { endpoint: string; model: ModelVariant }, read = getJob): Promise<SavedOriginalWarning[]> {
  const jobs = new Map<string, Awaited<ReturnType<typeof getJob>>>(), warnings: SavedOriginalWarning[] = [];
  for (const cell of requests.flatMap(request => request.cells)) {
    const eligible = () => {
      const value = runner.cells.get(cell.id);
      return value && !value.result && ['pending', 'omitted', 'failed', 'cancelled'].includes(value.status);
    };
    const current = runner.cells.get(cell.id);
    if (!current || !eligible()) continue;
    for (const link of attemptsFor(current)) {
      if (!jobs.has(link.id)) jobs.set(link.id, await read(link.id));
      const job = jobs.get(link.id);
      if (!job || !hasKnownRequest(job) || job.protocolError || job.id !== `${scope.endpoint}:${link.runpodId}` ||
          job.id !== link.id || job.runpodId !== link.runpodId || job.endpoint !== scope.endpoint || job.model !== scope.model ||
          job.input.seed !== link.seed || job.input.num_images !== link.count || !sameParameters(job, cell) ||
          !Number.isInteger(link.count) || link.count < 1 || link.count > 4) continue;
      let seeds: string[];
      try { seeds = Array.from({ length: link.count }, (_, i) => nextSeed(link.seed, i)); } catch { continue; }
      if (!eligible() || !seeds.includes(cell.input.seed) || !job.deliverySeeds?.some(row => row.seed === cell.input.seed &&
          row.generated && row.recovery_saved && !row.returned)) continue;
      warnings.push({ cellId: cell.id, label: cell.label, seed: cell.input.seed, jobId: job.id, runpodId: job.runpodId,
        steps: cell.input.num_inference_steps, cfg: cell.input.true_cfg_scale });
    }
  }
  return warnings;
}

export function savedOriginalMessage(warnings: SavedOriginalWarning[], endpoint: string) {
  return `The worker reported saved originals for these cells on ${endpoint}:\n` +
    warnings.map(row => `${row.label} · seed ${row.seed} · steps ${row.steps} · CFG ${row.cfg} · original job ${row.runpodId}`).join('\n') +
    '\nRecover them by their original job IDs before generating again. Continuing generates these cells again and creates new charges. Continue?';
}
