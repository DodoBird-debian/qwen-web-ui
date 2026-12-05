import { expect, it, vi } from 'vitest';
import { DEFAULTS } from '../../src/api/contract';
import { planGrid, remainingRequests, type PlannedRequest } from '../../src/generation/plan';
import { SeriesRunner } from '../../src/generation/runner';
import { acceptedJob, attemptsFor } from '../../src/generation/series-recovery';
import { savedOriginalMessage, savedOriginalWarnings } from '../../src/generation/saved-originals';
import type { SavedJob } from '../../src/api/jobs';

const scope = { endpoint: 'ep', model: 'base' as const };
function fixture() {
  const plan = planGrid({ ...DEFAULTS, prompt: 'fixture', seed: '42', width: 256, height: 256, num_inference_steps: 40 },
    'seed', '42,43', 'cfg', '1,2,3', '', 4);
  const raw = { seed: '42', width: 256, height: 256, mime: 'image/png', blob: new Blob(['verified pixels']) };
  const saved: SavedJob = { id: 'ep:first', runpodId: 'first', endpoint: 'ep', model: 'base', created: 1, status: 'COMPLETED',
    input: plan.requests[0].prepared.input, results: [raw], deliverySeeds: [
      { seed: '42', generated: true, returned: true, recovery_saved: true, reason: 'returned' },
      { seed: '43', generated: true, returned: false, recovery_saved: true, reason: 'encoding_failed' },
    ] };
  const jobs = new Map([[saved.id, saved]]);
  const runner = new SeriesRunner(plan, async request => {
    if (jobs.size === 1 && !runner.jobs.length) return saved;
    const job: SavedJob = { ...saved, id: `ep:next-${jobs.size}`, runpodId: `next-${jobs.size}`, input: request.prepared.input,
      results: request.cells.map(cell => ({ ...raw, seed: cell.input.seed })), deliverySeeds: undefined };
    jobs.set(job.id, job); return job;
  }, () => {});
  const read = vi.fn(async (id: string) => jobs.get(id));
  return { runner, plan, saved, jobs, read };
}
const missing = (runner: SeriesRunner) => remainingRequests(runner.plan, cell => runner.cells.get(cell.id)?.status === 'omitted' || runner.cells.get(cell.id)?.status === 'pending');

it('warns for the saved same-cell omission, then excludes that original after the cell completed under CFG 1', async () => {
  const { runner, saved, read, plan } = fixture(); await runner.start();
  const warnings = await savedOriginalWarnings(runner, missing(runner), scope, read);
  expect(warnings).toMatchObject([{ cellId: plan.cells[1].id, seed: '43', runpodId: saved.runpodId, cfg: 1 }]);
  // Regenerate only CFG-1 seed 43; subsequent missing cells reuse the seed under other settings.
  await runner.start([missing(runner)[0]]);
  expect(await savedOriginalWarnings(runner, missing(runner), scope, read)).toEqual([]);
});

it('retains an older accepted original after a later accepted attempt for the same cell fails', async () => {
  const { runner, plan, saved, jobs, read } = fixture(); await runner.start();
  const cell = plan.cells[1], first = runner.cells.get(cell.id)!;
  const failed: SavedJob = { ...saved, id: 'ep:failed', runpodId: 'failed', status: 'FAILED', results: [],
    deliverySeeds: undefined, input: { ...cell.input, num_images: 1 } };
  jobs.set(failed.id, failed);
  runner.cells.set(cell.id, { ...first, status: 'failed', job: failed, accepted: acceptedJob(failed), attempts: attemptsFor(first) });
  const requests = remainingRequests(plan, candidate => candidate.id === cell.id);
  expect(await savedOriginalWarnings(runner, requests, scope, read)).toMatchObject([{ runpodId: 'first', cellId: cell.id }]);
});

it.each(['endpoint', 'provider', 'model', 'seed', 'count', 'cfg', 'steps', 'references'])
  ('does not advertise a historical original with mismatched %s metadata', async conflict => {
    const { runner, saved, read } = fixture(); await runner.start();
    if (conflict === 'endpoint') saved.endpoint = 'another';
    if (conflict === 'provider') saved.runpodId = 'another';
    if (conflict === 'model') saved.model = 'turbo';
    if (conflict === 'seed') saved.input.seed = '43';
    if (conflict === 'count') saved.input.num_images = 1;
    if (conflict === 'cfg') saved.input.true_cfg_scale = 9;
    if (conflict === 'steps') saved.input.num_inference_steps = 30;
    if (conflict === 'references') saved.input.images = ['another reference'];
    expect(await savedOriginalWarnings(runner, missing(runner), scope, read)).toEqual([]);
  });

it('does not infer attempt ownership for a parameter-identical replica with a different cell ID', async () => {
  const { runner, saved, plan, read } = fixture(); await runner.start();
  const replica = { ...plan.cells[1], id: 'distinct-replica' }; runner.cells.set(replica.id, { status: 'pending' });
  const request: PlannedRequest = { ...plan.requests[0], cells: [replica] };
  expect(await savedOriginalWarnings(runner, [request], scope, read)).toEqual([]);
  expect(read).not.toHaveBeenCalled(); expect(saved.deliverySeeds![1].recovery_saved).toBe(true);
});

it('omits a cell completed while the advisory was loading its old job', async () => {
  const { runner, plan, saved } = fixture(); await runner.start();
  const read = async () => { runner.cells.set(plan.cells[1].id, { status: 'completed', result: { ...saved.results![0], seed: '43' } }); return saved; };
  expect(await savedOriginalWarnings(runner, missing(runner), scope, read)).toEqual([]);
});

it('includes logical settings and original provider ID in the confirmation', async () => {
  const { runner, read } = fixture(); await runner.start();
  const message = savedOriginalMessage(await savedOriginalWarnings(runner, missing(runner), scope, read), scope.endpoint);
  expect(message).toContain('seed 43'); expect(message).toContain('CFG 1'); expect(message).toContain('steps 40');
  expect(message).toContain('original job first'); expect(message).toContain('new charges');
});
