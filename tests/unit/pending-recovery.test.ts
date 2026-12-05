import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULTS } from '../../src/api/contract';
import { JobManager, type SavedJob } from '../../src/api/jobs';
import { RunpodClient } from '../../src/api/runpod';
import { hasAllReceivedImages, jobSummary } from '../../src/storage/job-summary';

afterEach(() => vi.unstubAllGlobals());
function job(): SavedJob {
  return { id: 'ep:received', endpoint: 'ep', runpodId: 'received', created: 1, status: 'WORKER_ERROR',
    remoteStatus: 'COMPLETED', input: { ...DEFAULTS, prompt: 'fixture', seed: '42', num_images: 2 },
    returnedSeeds: ['42', '43'], results: [], decodeFailures: true,
    pendingResults: ['42', '43'].map(seed => ({ seed, width: 256, height: 256, mime: 'image/png', blob: new Blob([seed]) })) };
}

it.each([false, true])('permanent local decode failure avoids HTTP and retains the guard on failed saving=%s', async fails => {
  vi.stubGlobal('createImageBitmap', async () => { throw new Error('Decoder unavailable'); });
  const record = job(), bytes = record.pendingResults!.map(image => image.blob), fetcher = vi.fn();
  const save = vi.fn(async () => { if (fails) throw new Error('Storage unavailable'); });
  const manager = new JobManager({ update() {}, storageError() {} }, 12, { save });
  await manager.follow(new RunpodClient('ep', 'fixture', fetcher), record);
  expect(fetcher).not.toHaveBeenCalled(); expect(save).toHaveBeenCalledOnce();
  expect(record.pendingResults!.map(image => image.blob)).toEqual(bytes);
  expect(record.decodeFailures).toBe(true); expect(record.storageError).toBe(fails);
  expect(manager.guard.pending?.id).toBe(fails ? 'received' : undefined);
});

it('advertises pending decode bytes separately from conflicting response captures in lightweight summaries', () => {
  expect(jobSummary(job())).toMatchObject({ count: 0, pendingCount: 2, decodePendingCount: 2 });
  expect(jobSummary({ ...job(), protocolError: 'Conflicting identities', receivedResponses: [{ id: 'one', blob: new Blob(['capture']) }] }))
    .toMatchObject({ pendingCount: 3, decodePendingCount: 0 });
});

it('requires bytes for every declared returned seed before suppressing remote fallback', () => {
  const record = job(); expect(hasAllReceivedImages(record)).toBe(true);
  record.pendingResults = record.pendingResults!.slice(1);
  expect(hasAllReceivedImages(record)).toBe(false);
  record.pendingResults.push({ ...record.pendingResults[0], seed: '42', blob: new Blob() });
  expect(hasAllReceivedImages(record)).toBe(false);
});

it('an explicit local decode action does not fetch a different missing sibling', async () => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 256, height: 256, close() {} }));
  const record = job(); record.pendingResults = record.pendingResults!.slice(0, 1);
  const fetcher = vi.fn(), manager = new JobManager({ update() {}, storageError() {} }, 12, { async save() {} });
  await manager.follow(new RunpodClient('ep', 'fixture', fetcher), record, 'local');
  expect(fetcher).not.toHaveBeenCalled(); expect(record.results!.map(image => image.seed)).toEqual(['42']);
  expect(record.pendingResults).toEqual([]); expect(record.decodeFailures).toBe(true);
});
