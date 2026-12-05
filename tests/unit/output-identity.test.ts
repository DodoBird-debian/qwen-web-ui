import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULTS } from '../../src/api/contract';
import { JobManager, type SavedJob } from '../../src/api/jobs';
import { inspectOutputIdentity } from '../../src/api/output-identity';
import { RunpodClient } from '../../src/api/runpod';
import { mergeJobImages } from '../../src/storage/indexeddb';
import * as db from '../../src/storage/db';
import { hasAllDeliveredImages, hasReceivedOutput, isEmptyFailure, jobSummary } from '../../src/storage/job-summary';

afterEach(() => vi.unstubAllGlobals());
const png = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAOklEQVR4nO3RQREAQAjDwHJC8C8FWSchfPhlBZSZUNOdS+90PR5Y8AfIRMhEyETIRMhEyETIRMhEIR/gBQFERyvVpAAAAABJRU5ErkJggg==';
const image = (seed: number | string) => ({ seed, width: 32, height: 32, mime_type: 'image/png', image_base64: png });
const row = (seed: string, returned = true) => ({ seed, generated: true, returned, recovery_saved: false, reason: returned ? 'returned' : 'size_limit' });
const job = (count = 2): SavedJob => ({ id: 'ep:job', endpoint: 'ep', runpodId: 'job', created: 1,
  status: 'IN_QUEUE', input: { ...DEFAULTS, prompt: 'fixture', seed: '42', num_images: count } });

describe('returned image identity', () => {
  it('accepts ordinary, partial, wrapped and random-seed outputs while binding known requests', () => {
    expect(inspectOutputIdentity({ images: [image(42), image(43)] }, job()).issues).toEqual([]);
    expect(inspectOutputIdentity({ images: [image(43)], delivery: { requested_images: 2, returned_images: 1,
      partial: true, seeds: [row('42', false), row('43')] } }, job()).issues).toEqual([]);
    const wrapped = job(); wrapped.input.seed = '9223372036854775807';
    expect(inspectOutputIdentity({ images: [image(wrapped.input.seed), image(0)], delivery: {
      seeds: [row(wrapped.input.seed), row('0')] } }, wrapped).issues).toEqual([]);
    const random = job(); random.input.seed = '-1';
    expect(inspectOutputIdentity({ images: [image(104), image(105)] }, random).issues).toEqual([]);
    const manual = job(); manual.input.prompt = ''; manual.input.num_images = 1;
    expect(inspectOutputIdentity({ images: [image(104), image(105)], delivery: {
      requested_images: 2, returned_images: 2, partial: false, seeds: [row('104'), row('105')] } }, manual).issues).toEqual([]);
  });

  it.each(['duplicate', 'metadata', 'unexpected', 'summary', 'range', 'unsafe', 'wrong-metadata-range'])
    ('rejects identity conflicts before normal completion: %s', fault => {
      const output: any = { images: [image(42), image(43)] };
      if (fault === 'duplicate') output.images[1] = image(42);
      if (fault === 'metadata') output.delivery = { seeds: [row('42'), row('42')] };
      if (fault === 'unexpected') output.images[1] = image(99);
      if (fault === 'summary') output.delivery = { requested_images: 2, returned_images: 1, partial: false };
      if (fault === 'range') output.images[1] = image('-1');
      if (fault === 'unsafe') output.images[1] = image(9223372036854775807);
      if (fault === 'wrong-metadata-range') output.delivery = { seeds: [row('42'), row('99')] };
      expect(inspectOutputIdentity(output, job()).issues.length).toBeGreaterThan(0);
    });

  it.each(['duplicates', 'healthy-sibling', 'bad-metadata', 'unexpected', 'summary'])
    ('preserves the response and healthy unique siblings in the manager: %s', async fault => {
      vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 32, height: 32, close() {} })));
      const record = job(fault === 'healthy-sibling' ? 3 : 2);
      const output: any = { images: [image(42), image(43)] };
      if (fault === 'duplicates' || fault === 'healthy-sibling') output.images = [image(42), image(42), ...(fault === 'healthy-sibling' ? [image(43)] : [])];
      if (fault === 'bad-metadata') output.delivery = { seeds: [row('42'), row('42')] };
      if (fault === 'unexpected') output.images[1] = image(99);
      if (fault === 'summary') output.delivery = { requested_images: 2, returned_images: 9, partial: false };
      const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 'job', status: 'COMPLETED', output })));
      const save = vi.fn(async (_job: SavedJob) => {});
      const manager = new JobManager({ update() {}, storageError() {} }, 12, { save });
      const client = new RunpodClient('ep', 'fixture', fetcher);
      await manager.follow(client, record);
      expect(record.status).toBe('WORKER_ERROR'); expect(record.protocolError).toBeTruthy();
      expect(hasAllDeliveredImages(record)).toBe(false);
      const captured = JSON.parse(await record.receivedResponses![0].blob.text());
      expect(captured.output.images).toEqual(output.images);
      expect(record.results?.map(frame => frame.seed)).toEqual(fault === 'duplicates' ? [] : fault === 'healthy-sibling' ? ['43']
        : fault === 'unexpected' ? ['42'] : ['42', '43']);
      await manager.follow(client, record);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(record.status).toBe('WORKER_ERROR');
      expect(manager.guard.pending).toBeUndefined();
    });

  it('retains existing verified frames while collecting an ambiguous response', async () => {
    const record = job(); const blob = new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], { type: 'image/png' });
    record.results = [{ seed: '43', width: 32, height: 32, mime: 'image/png', blob }];
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 'job', status: 'COMPLETED', output: { images: [image(42), image(42)] } })));
    const manager = new JobManager({ update() {}, storageError() {} }, 12, { async save() {} });
    await manager.follow(new RunpodClient('ep', 'fixture', fetcher), record);
    expect(record.results[0].blob).toBe(blob); expect(record.receivedResponses).toHaveLength(1);
  });

  it('keeps the capture and accepted-job guard when storage fails, then retries saving locally', async () => {
    const record = job();
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ id: 'job', status: 'COMPLETED', output: { images: [image(42), image(42)] } })));
    const save = vi.fn(async (_job: SavedJob): Promise<void> => { throw new Error('Fixture failed capture persistence'); });
    const manager = new JobManager({ update() {}, storageError() {} }, 12, { save });
    const client = new RunpodClient('ep', 'fixture', fetcher);
    await manager.follow(client, record);
    expect(record.storageError).toBe(true); expect(record.receivedResponses).toHaveLength(1);
    expect(manager.guard.pending?.id).toBe('job');
    save.mockImplementation(async () => {});
    await manager.follow(client, record);
    expect(record.storageError).toBe(false); expect(record.receivedResponses).toHaveLength(1);
    expect(manager.guard.pending).toBeUndefined(); expect(fetcher).toHaveBeenCalledOnce();
  });

  it('quarantines legacy duplicate identities locally while retaining every saved frame', async () => {
    const record = job(); record.status = 'COMPLETED'; record.returnedSeeds = ['42', '42'];
    record.results = [1, 2].map((value, index) => ({ id: `legacy-${index}`, seed: '42', blob: new Blob([String(value)]),
      width: 32, height: 32, mime: 'image/png' }));
    const fetcher = vi.fn(async () => new Response('{}', { status: 404 }));
    await new JobManager({ update() {}, storageError() {} }, 12, { async save() {} }).follow(new RunpodClient('ep', 'fixture', fetcher), record);
    expect(fetcher).not.toHaveBeenCalled(); expect(record.status).toBe('WORKER_ERROR');
    const captured = JSON.parse(await record.receivedResponses![0].blob.text());
    expect(captured.output.images.map((frame: any) => atob(frame.image_base64))).toEqual(['1', '2']);
    expect(record.results).toHaveLength(0);
  });

  it('preserves captures, errors and retention ownership across stale or competing writers', async () => {
    const a = { ...job(), status: 'WORKER_ERROR', protocolError: 'conflicting identities',
      receivedResponses: [{ id: 'capture-a', blob: new Blob(['response-a'], { type: 'application/json' }) }] };
    const b = { ...job(), status: 'COMPLETED', receivedResponses: [{ id: 'capture-b', blob: new Blob(['response-b']) }] };
    let merged = await mergeJobImages(a, b);
    merged = await mergeJobImages(merged, structuredClone(a));
    expect(merged.receivedResponses?.map(response => response.id)).toEqual(['capture-a', 'capture-b']);
    expect(merged.status).toBe('WORKER_ERROR'); expect(merged.error).toBe(a.protocolError);
    expect(hasReceivedOutput(merged)).toBe(true);
    expect(isEmptyFailure({ ...merged, status: 'EXPIRED' })).toBe(false);
    expect(jobSummary(merged).pendingCount).toBe(2);
    await expect(mergeJobImages(a, { ...a, receivedResponses: [{ id: 'capture-a', blob: new Blob(['different']) }] })).rejects.toThrow('identity conflicts');
  });

  it('captures every duplicate supplied directly to storage before canonical merging', async () => {
    const record = { ...job(), id: 'ep:duplicate-storage', results: ['one', 'two'].map((value, index) => ({
      id: `raw-${index}`, seed: '42', blob: new Blob([value]), width: 32, height: 32, mime: 'image/png',
    })) };
    const merged = await mergeJobImages({ ...record, results: [] }, record);
    expect(merged.results).toEqual([]); expect(merged.protocolError).toContain('duplicate');
    const captured = JSON.parse(await merged.receivedResponses![0].blob.text());
    expect(captured.output.images.map((frame: any) => atob(frame.image_base64))).toEqual(['one', 'two']);
    await db.put('jobs', record);
    const saved = await db.getJob(record.id);
    expect(saved?.results).toEqual([]); expect(saved?.receivedResponses).toHaveLength(1);
    expect(saved?.status).toBe('WORKER_ERROR');
  });

  it('fails explicitly rather than dropping a ninth conflicting response capture', async () => {
    const record = { ...job(), receivedResponses: Array.from({ length: 8 }, (_, i) => ({ id: String(i), blob: new Blob([String(i)]) })) };
    await expect(mergeJobImages(record, { ...job(), receivedResponses: [{ id: 'ninth', blob: new Blob(['ninth']) }] }))
      .rejects.toThrow('Too many conflicting');
    expect(record.receivedResponses).toHaveLength(8);
  });
});
