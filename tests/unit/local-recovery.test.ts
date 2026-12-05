import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULTS } from '../../src/api/contract';
import { JobManager, type ResultImage, type SavedJob } from '../../src/api/jobs';
import { RunpodClient } from '../../src/api/runpod';
import * as db from '../../src/storage/db';

afterEach(() => vi.unstubAllGlobals());
const frame = (seed: string): ResultImage => ({
  seed, width: 32, height: 32, mime: 'image/png', blob: new Blob(['decoder fixture']),
});
function saved(mixed = false): SavedJob {
  return { id: 'ep:job', endpoint: 'ep', runpodId: 'job', status: 'COMPLETED', created: 1,
    input: { ...DEFAULTS, prompt: 'fixture', seed: '42', num_images: 4 },
    decodeFailures: true, results: mixed ? [frame('42')] : [],
    pendingResults: mixed ? [frame('43')] : [frame('42'), frame('43')],
    warning: 'Recover omitted originals before generating again.',
    deliverySeeds: ['42', '43', '44', '45'].map((seed, index) => ({
      seed, generated: index < 3, returned: index < 2, recovery_saved: index === 2,
      reason: index < 2 ? 'returned' : index === 2 ? 'size_limit' : 'not_generated',
    })),
  };
}
function setup(save = vi.fn(async (_record: SavedJob) => {})) {
  const fetcher = vi.fn(async () => new Response('{}', { status: 404 }));
  const hooks = { update: vi.fn(), storageError: vi.fn() };
  const manager = new JobManager(hooks, 12, { save });
  return { manager, fetcher, hooks, client: new RunpodClient('ep', 'fixture-key', fetcher), save };
}

describe('local recovery of completed deliveries', () => {
  it.each(['good', 'bad-good', 'good-bad', 'existing-bad', 'all-bad', 'two-seeds'])
    ('canonicalizes alternate pending candidates by validated seed: %s', async scenario => {
      const good = { ...frame('42'), blob: new Blob(['good']), recoveryHash: 'fixture-good' },
        bad = { ...frame('42'), blob: new Blob(['bad']), recoveryHash: 'fixture-bad' };
      vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => {
        if (await blob.text() === 'bad') throw new Error('Fixture failed candidate');
        return { width: 32, height: 32, close() {} };
      }));
      const record: SavedJob = { ...saved(), id: `ep:alternate-${scenario}`, runpodId: `alternate-${scenario}`,
        results: scenario === 'existing-bad' ? [good] : [], deliverySeeds: undefined,
        returnedSeeds: scenario === 'two-seeds' ? ['42', '43'] : ['42'],
        input: { ...saved().input, num_images: scenario === 'two-seeds' ? 2 : 1 },
        pendingResults: scenario === 'good' ? [good] : scenario === 'bad-good' ? [bad, good]
          : scenario === 'good-bad' ? [good, bad] : scenario === 'two-seeds' ? [bad, good, { ...bad, seed: '43' }] : [bad],
      };
      const save = vi.fn(async (value: SavedJob) => { await db.put('jobs', value); });
      const { manager, client, fetcher } = setup(save);
      await manager.follow(client, record);
      const complete = scenario !== 'all-bad' && scenario !== 'two-seeds';
      expect(fetcher).not.toHaveBeenCalled(); // Every returned seed already has raw/pending bytes, even if decoding still fails.
      expect(record.results?.map(image => image.seed)).toEqual(scenario === 'all-bad' ? [] : ['42']);
      expect(record.pendingResults?.map(image => image.seed)).toEqual(complete ? [] : scenario === 'all-bad' ? ['42'] : ['43']);
      expect(record.decodeFailures).toBe(!complete);
      expect(record.remoteStatus).toBe('COMPLETED');
      if (complete) {
        expect(record.status).toBe('COMPLETED');
        expect(record.error).toBeUndefined();
        expect(record.warning).toContain('Recover omitted originals');
      }
      const stored = await db.getJob(record.id);
      expect(stored?.decodeFailures).toBe(record.decodeFailures);
      expect(stored?.pendingResults?.map(image => image.seed)).toEqual(record.pendingResults?.map(image => image.seed));
      expect(stored?.results?.map(image => image.seed)).toEqual(record.results?.map(image => image.seed));
    });

  it('retries only missing local composites without fetching the completed job again', async () => {
    const record = saved();
    const existing = new Blob(['existing composite']), recovered = new Blob(['recovered composite']);
    record.results = [{ ...frame('42'), composite: existing }, frame('43')];
    record.pendingResults = []; record.decodeFailures = false;
    record.error = 'Local composite failed. Raw output is available.';
    record.inpaint = { source: new Blob(), mask: new Blob(), transform: {
      sourceWidth: 32, sourceHeight: 32, crop: { x: 0, y: 0, width: 32, height: 32 },
      width: 32, height: 32, scale: 1, padX: 0, padY: 0,
    } };
    const fetcher = vi.fn(async () => new Response('{}', { status: 404 }));
    const process = vi.fn(async () => recovered), save = vi.fn(async () => {});
    const manager = new JobManager({ update() {}, storageError() {} }, 12, { save }, process);
    await manager.follow(new RunpodClient('ep', 'fixture', fetcher), record);
    expect(process).toHaveBeenCalledOnce();
    expect(record.results[0].composite).toBe(existing);
    expect(record.results[1].composite).toBe(recovered);
    expect(record.error).toBeUndefined();
    expect(record.warning).toContain('Recover omitted originals');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([false, true])('recovers a two-of-four delivery locally, mixed=%s', async mixed => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 32, height: 32, close() {} })));
    const record = saved(mixed), originalRows = structuredClone(record.deliverySeeds);
    const { manager, client, fetcher, save } = setup();
    await manager.follow(client, record);
    expect(record.status).toBe('COMPLETED');
    expect(record.remoteStatus).toBe('COMPLETED');
    expect(record.results?.map(image => image.seed)).toEqual(['42', '43']);
    expect(record.pendingResults).toEqual([]);
    expect(record.decodeFailures).toBe(false);
    expect(record.warning).toContain('Recover omitted originals');
    expect(record.warning).toContain('Returned 2 of 4');
    expect(record.deliverySeeds).toEqual(originalRows);
    expect(fetcher).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledOnce();
    expect(manager.guard.pending).toBeUndefined();
  });

  it('does not poll an already decoded completed partial delivery', async () => {
    const record = saved();
    record.results = record.pendingResults;
    record.pendingResults = [];
    record.decodeFailures = false;
    const { manager, client, fetcher } = setup();
    await manager.follow(client, record);
    expect(record.status).toBe('COMPLETED');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('repairs an older expired status when every declared returned seed is already saved', async () => {
    const record = saved();
    record.status = 'EXPIRED'; record.error = 'The remote result has expired.';
    record.results = record.pendingResults; record.pendingResults = []; record.decodeFailures = false;
    const { manager, client, fetcher, save } = setup();
    await manager.follow(client, record);
    expect(record.status).toBe('COMPLETED');
    expect(record.error).toBeUndefined();
    expect(save).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('retains accepted-job protection when recovered results cannot be saved', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 32, height: 32, close() {} })));
    const record = saved();
    const { manager, client, fetcher, hooks } = setup(vi.fn(async () => { throw new Error('storage unavailable'); }));
    await manager.follow(client, record);
    expect(record.storageError).toBe(true);
    expect(manager.guard.pending?.id).toBe('job');
    expect(hooks.storageError).toHaveBeenCalledOnce();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('records the delivered seed set even when a legacy response initially fails every decode', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAOklEQVR4nO3RQREAQAjDwHJC8C8FWSchfPhlBZSZUNOdS+90PR5Y8AfIRMhEyETIRMhEyETIRMhEIR/gBQFERyvVpAAAAABJRU5ErkJggg==';
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 'job', status: 'COMPLETED', output: {
      images: [{ seed: 42, width: 32, height: 32, mime_type: 'image/png', image_base64: png }],
      delivery: { warnings: ['Dimensions were reduced by the worker.'] },
    } })));
    const client = new RunpodClient('ep', 'fixture-key', fetcher);
    const manager = new JobManager({ update() {}, storageError() {} }, 12, { async save() {} });
    const record: SavedJob = { ...saved(), status: 'IN_QUEUE', results: [], pendingResults: [], deliverySeeds: undefined };
    vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('temporary bitmap decoder failure'); }));
    await manager.follow(client, record);
    expect(record.status).toBe('WORKER_ERROR');
    expect(record.remoteStatus).toBe('COMPLETED');
    expect(record.returnedSeeds).toEqual(['42']);
    expect(record.pendingResults).toHaveLength(1);
    expect(record.outputMeta.delivery.warnings).toEqual(['Dimensions were reduced by the worker.']);
    fetcher.mockImplementation(async () => new Response('{}', { status: 404 }));
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 32, height: 32, close() {} })));
    await manager.follow(client, record);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(record.status).toBe('COMPLETED');
    expect(record.warning).toContain('Dimensions were reduced');
    expect(record.warning).not.toContain('temporary bitmap decoder failure');
    expect(record.results?.map(image => image.seed)).toEqual(['42']);
  });

  it('preserves known remote completion and captured images when another returned seed has expired', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 32, height: 32, close() {} })));
    const record = saved();
    record.pendingResults = [frame('42')]; // Captured return metadata still requires seed 43.
    const { manager, client, fetcher } = setup();
    await manager.follow(client, record);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(record.status).toBe('COMPLETED');
    expect(record.remoteStatus).toBe('COMPLETED');
    expect(record.results?.map(image => image.seed)).toEqual(['42']);
    expect(record.decodeFailures).toBe(true);
    expect(record.warning).toContain('additional returned data cannot be fetched');
  });

  it('still recovers a full batch without delivery extensions', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 32, height: 32, close() {} })));
    const record = saved();
    record.input.num_images = 2;
    record.deliverySeeds = undefined;
    const { manager, client, fetcher } = setup();
    await manager.follow(client, record);
    expect(record.status).toBe('COMPLETED');
    expect(record.decodeFailures).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
