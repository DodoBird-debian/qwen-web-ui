import { describe, expect, it, vi } from 'vitest';
import { DEFAULTS } from '../../src/api/contract';
import { JobManager, type SavedJob } from '../../src/api/jobs';
import { RunpodClient, SubmissionNotSent } from '../../src/api/runpod';
import { SubmissionGuard } from '../../src/generation/submission-guard';
import { planGrid, planSeries, remainingRequests } from '../../src/generation/plan';
import { SeriesRunner, type CellResult } from '../../src/generation/runner';
import { acceptedJob, refreshSeriesResults, resolveSavedCell } from '../../src/generation/series-recovery';

const input = { ...DEFAULTS, prompt: 'fixture', seed: '42', width: 256, height: 256 };
const plan = () => planSeries(input, 2, 2);
function saved(): SavedJob {
  const request = plan().requests[0];
  return { id: 'ep:job', runpodId: 'job', endpoint: 'ep', model: 'base', status: 'COMPLETED', created: 1,
    input: request.prepared.input, results: request.cells.map(cell => ({ seed: cell.input.seed,
      width: 256, height: 256, mime: 'image/png', blob: new Blob(['verified pixels'], { type: 'image/png' }) })) };
}
function state(job: SavedJob, status: CellResult['status'] = 'omitted'): CellResult {
  return { job, accepted: acceptedJob(job), status };
}

describe('saved series result reconciliation', () => {
  it('releases an unaccepted guard when the final local check vetoes a request', async () => {
    const guard = new SubmissionGuard(), fetcher = vi.fn();
    const manager = new JobManager({ update() {}, storageError() {} }, 12, undefined, undefined, guard);
    const client = new RunpodClient('ep', 'fixture', fetcher);
    await expect(manager.submit(client, 'ep', plan().requests[0].prepared, undefined, 'base', 'series', async () => {
      expect(guard.pending?.seriesId).toBe('series');
      throw new Error('Recovered before POST');
    })).rejects.toBeInstanceOf(SubmissionNotSent);
    expect(fetcher).not.toHaveBeenCalled(); expect(guard.pending).toBeUndefined();
  });

  it('keeps the uncertainty guard when HTTP starts and the connection fails', async () => {
    const guard = new SubmissionGuard(), fetcher = vi.fn(async () => { throw new Error('Connection lost'); });
    const manager = new JobManager({ update() {}, storageError() {} }, 12, undefined, undefined, guard);
    await expect(manager.submit(new RunpodClient('ep', 'fixture', fetcher), 'ep', plan().requests[0].prepared,
      undefined, 'base', 'series', async () => {})).rejects.toThrow('Connection lost');
    expect(fetcher).toHaveBeenCalledOnce(); expect(guard.pending?.seriesId).toBe('series');
  });

  it.each(['omitted', 'failed', 'cancelled', 'unavailable', 'completed'] as const)
    ('promotes a newer matching saved frame from a stale %s checkpoint', status => {
      const job = saved(), cell = plan().cells[1];
      const resolved = resolveSavedCell(cell, state({ ...job, results: [] }, status), job, 'ep', 'base');
      expect(resolved.status).toBe('completed'); expect(resolved.result).toBe(job.results![1]);
    });

  it.each(['id', 'runpodId', 'endpoint', 'seed', 'count', 'prompt', 'cfg', 'references', 'model'])
    ('blocks a saved frame with a mismatched %s', mismatch => {
      const original = saved(), job = structuredClone(original);
      if (mismatch === 'id') job.id = 'ep:other';
      if (mismatch === 'runpodId') job.runpodId = 'other';
      if (mismatch === 'endpoint') job.endpoint = 'other';
      if (mismatch === 'seed') job.input.seed = '43';
      if (mismatch === 'count') job.input.num_images = 1;
      if (mismatch === 'prompt') job.input.prompt = 'another prompt';
      if (mismatch === 'cfg') job.input.true_cfg_scale = 2;
      if (mismatch === 'references') job.input.images = ['another reference'];
      if (mismatch === 'model') job.model = 'turbo';
      expect(resolveSavedCell(plan().cells[1], state(original), job, 'ep', 'base')).toMatchObject({ status: 'unavailable', result: undefined });
    });

  it('blocks saved frames when delivery_policy or transparent_prompt_wrap mismatches and accepts default-equivalent values', () => {
    const withDelivery = (cellPolicy: typeof input.delivery_policy, jobPolicy: typeof input.delivery_policy) => {
      const p = planSeries({ ...input, ...(cellPolicy !== undefined ? { delivery_policy: cellPolicy } : {}) }, 2, 2);
      const base = saved();
      const job: SavedJob = {
        ...base,
        input: { ...p.requests[0].prepared.input },
      };
      if (jobPolicy === undefined) delete job.input.delivery_policy;
      else job.input.delivery_policy = jobPolicy;
      return { cell: p.cells[1], prev: state(base), job };
    };

    // Mismatched delivery_policy values
    const strictVsUndefined = withDelivery(undefined, 'strict');
    expect(resolveSavedCell(strictVsUndefined.cell, strictVsUndefined.prev, strictVsUndefined.job, 'ep', 'base'))
      .toMatchObject({ status: 'unavailable', result: undefined });

    const strictVsFit = withDelivery('fit', 'strict');
    expect(resolveSavedCell(strictVsFit.cell, strictVsFit.prev, strictVsFit.job, 'ep', 'base'))
      .toMatchObject({ status: 'unavailable', result: undefined });

    const losslessVsNoResize = withDelivery('no_resize', 'lossless_only');
    expect(resolveSavedCell(losslessVsNoResize.cell, losslessVsNoResize.prev, losslessVsNoResize.job, 'ep', 'base'))
      .toMatchObject({ status: 'unavailable', result: undefined });

    // Default-equivalent delivery_policy values ("fit" vs undefined)
    const fitVsUndefined = withDelivery(undefined, 'fit');
    expect(resolveSavedCell(fitVsUndefined.cell, fitVsUndefined.prev, fitVsUndefined.job, 'ep', 'base'))
      .toMatchObject({ status: 'completed', result: fitVsUndefined.job.results![1] });

    const undefinedVsFit = withDelivery('fit', undefined);
    expect(resolveSavedCell(undefinedVsFit.cell, undefinedVsFit.prev, undefinedVsFit.job, 'ep', 'base'))
      .toMatchObject({ status: 'completed', result: undefinedVsFit.job.results![1] });

    const withWrap = (cellWrap: boolean | undefined, jobWrap: boolean | undefined) => {
      const p = planSeries({ ...input, transparent: true, ...(cellWrap !== undefined ? { transparent_prompt_wrap: cellWrap } : {}) }, 2, 2);
      const base = saved();
      const job: SavedJob = {
        ...base,
        input: { ...p.requests[0].prepared.input },
      };
      if (jobWrap === undefined) delete job.input.transparent_prompt_wrap;
      else job.input.transparent_prompt_wrap = jobWrap;
      return { cell: p.cells[1], prev: state(base), job };
    };

    // Mismatched transparent_prompt_wrap values (false vs true/undefined)
    const falseVsUndefined = withWrap(undefined, false);
    expect(resolveSavedCell(falseVsUndefined.cell, falseVsUndefined.prev, falseVsUndefined.job, 'ep', 'base'))
      .toMatchObject({ status: 'unavailable', result: undefined });

    const falseVsTrue = withWrap(true, false);
    expect(resolveSavedCell(falseVsTrue.cell, falseVsTrue.prev, falseVsTrue.job, 'ep', 'base'))
      .toMatchObject({ status: 'unavailable', result: undefined });

    // Default-equivalent transparent_prompt_wrap values (true vs undefined)
    const trueVsUndefined = withWrap(undefined, true);
    expect(resolveSavedCell(trueVsUndefined.cell, trueVsUndefined.prev, trueVsUndefined.job, 'ep', 'base'))
      .toMatchObject({ status: 'completed', result: trueVsUndefined.job.results![1] });

    const undefinedVsTrue = withWrap(true, undefined);
    expect(resolveSavedCell(undefinedVsTrue.cell, undefinedVsTrue.prev, undefinedVsTrue.job, 'ep', 'base'))
      .toMatchObject({ status: 'completed', result: undefinedVsTrue.job.results![1] });
  });

  it('never uses a same-seed result for another comparison request', () => {
    const grid = planGrid(input, 'cfg', '1,2', 'none', '', '', 1);
    const job: SavedJob = { ...saved(), input: grid.requests[0].prepared.input, results: [saved().results![0]] };
    expect(grid.cells[0].input.seed).toBe(grid.cells[1].input.seed);
    expect(resolveSavedCell(grid.cells[1], state(job), job, 'ep', 'base').status).toBe('unavailable');
  });

  it('blocks an omitted cell whose accepted identity has been lost', () => {
    expect(resolveSavedCell(plan().cells[1], { status: 'omitted' }, undefined, 'ep', 'base').status).toBe('unavailable');
  });

  it('keeps incomplete request metadata blocked instead of throwing or inferring a match', () => {
    const original = saved(), incomplete = { ...original, input: undefined } as unknown as SavedJob;
    expect(resolveSavedCell(plan().cells[1], state(original), incomplete, 'ep', 'base').status).toBe('unavailable');
    expect(resolveSavedCell(plan().cells[1], { status: 'omitted', job: incomplete }, incomplete, 'ep', 'base').status).toBe('unavailable');
  });

  it.each(['no-job', 'missing', 'empty', 'duplicate', 'unexpected'])('blocks missing or conflicting proof: %s', fault => {
    const original = saved(), job = structuredClone(original);
    if (fault === 'missing') job.results = [];
    if (fault === 'empty') job.results![1].blob = new Blob();
    if (fault === 'duplicate') job.results!.push({ ...job.results![1] });
    if (fault === 'unexpected') job.results![0].seed = '99';
    const resolved = resolveSavedCell(plan().cells[1], state(original, 'completed'), fault === 'no-job' ? undefined : job, 'ep', 'base');
    expect(resolved.status).toBe('unavailable'); expect(resolved.result).toBeUndefined();
  });

  it('leaves genuine omissions eligible and accepted running work blocked', () => {
    const job = saved(); job.results = job.results!.slice(0, 1); job.returnedSeeds = ['42'];
    expect(resolveSavedCell(plan().cells[1], state(job), job, 'ep', 'base').status).toBe('omitted');
    job.status = 'IN_PROGRESS';
    expect(resolveSavedCell(plan().cells[1], state(job), job, 'ep', 'base').status).toBe('running');
  });

  it('refreshes all linked cells before selecting missing work without dispatch', async () => {
    const p = plan(), execute = vi.fn(async () => saved()), runner = new SeriesRunner(p, execute, () => {});
    const old = saved(); old.results = old.results!.slice(0, 1); old.returnedSeeds = ['42'];
    p.cells.forEach(cell => runner.cells.set(cell.id, state(old)));
    const read = vi.fn(async () => saved());
    await refreshSeriesResults(runner, { endpoint: 'ep', model: 'base' }, undefined, read);
    expect(read).toHaveBeenCalledOnce(); expect(runner.completed).toBe(2);
    expect(remainingRequests(p, cell => runner.cells.get(cell.id)?.status === 'omitted')).toEqual([]);
    expect(runner.state).toBe('completed'); expect(execute).not.toHaveBeenCalled();
  });

  it('keeps newly recovered results when post-checkpoint preflight aborts a stale request', async () => {
    const p = plan(), old = saved(); old.results = old.results!.slice(0, 1); old.returnedSeeds = ['42'];
    const execute = vi.fn(async () => saved()); let runner!: SeriesRunner;
    const checkpoint = vi.fn(async () => {}), read = vi.fn(async () => saved());
    runner = new SeriesRunner(p, execute, () => {}, undefined, async (request, original) => {
      await checkpoint(); // The newer recovery becomes visible after this asynchronous gate.
      await refreshSeriesResults(runner, { endpoint: 'ep', model: 'base' }, { request, original }, read);
      if (request.cells.some(cell => runner.cells.get(cell.id)?.status === 'completed')) throw new Error('Recovered before dispatch');
    });
    runner.cells.set(p.cells[0].id, { ...state(old, 'completed'), result: old.results[0] });
    runner.cells.set(p.cells[1].id, state(old));
    const requests = remainingRequests(p, cell => runner.cells.get(cell.id)?.status === 'omitted');
    await runner.start(requests);
    expect(execute).not.toHaveBeenCalled(); expect(checkpoint).toHaveBeenCalledOnce();
    expect(runner.completed).toBe(2); expect(runner.cells.get(p.cells[1].id)?.status).toBe('completed');
  });

  it('blocks dispatch if the latest saved-job read fails after checkpointing', async () => {
    const p = plan(), old = saved(); old.results = [];
    const execute = vi.fn(async () => saved()); let runner!: SeriesRunner;
    runner = new SeriesRunner(p, execute, () => {}, undefined, async (request, original) => {
      await refreshSeriesResults(runner, { endpoint: 'ep', model: 'base' }, { request, original }, async () => { throw new Error('Storage unavailable'); });
    });
    p.cells.forEach(cell => runner.cells.set(cell.id, state(old)));
    await runner.start([...p.requests]);
    expect(execute).not.toHaveBeenCalled(); expect(runner.error).toBe('Storage unavailable');
    expect(runner.cells.get(p.cells[1].id)?.status).toBe('omitted');
  });
});

it.each([false, true])('refresh preserves equal preview Blob identity and detects changed raw bytes=%s', async changed => {
  const job = saved(), p = plan(), original = { ...job.results![0], composite: new Blob(['composite']) };
  job.results![0] = original;
  const runner = new SeriesRunner(p, async () => job, () => {});
  runner.cells.set(p.cells[0].id, { ...state(job, 'completed'), result: original });
  runner.cells.set(p.cells[1].id, { ...state(job, 'completed'), result: job.results![1] });
  const fresh = structuredClone(job);
  if (changed) fresh.results![0].blob = new Blob(['changed pixel bytes']);
  await refreshSeriesResults(runner, { endpoint: 'ep', model: 'base' }, undefined, async () => fresh);
  const result = runner.cells.get(p.cells[0].id)!.result!;
  expect(result.blob === original.blob).toBe(!changed);
  expect(result.composite).toBe(original.composite);
  expect(await result.blob.text()).toBe(changed ? 'changed pixel bytes' : 'verified pixels');
});
