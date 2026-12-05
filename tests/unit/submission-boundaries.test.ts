import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { JobManager } from '../../src/api/jobs';
import { RunpodClient } from '../../src/api/runpod';
import { DEFAULTS, prepare } from '../../src/api/contract';

const image = readFileSync(new URL('../fixtures/worker-result.png', import.meta.url)).toString('base64');
const prepared = prepare({ ...DEFAULTS, prompt: 'fixture', seed: '42', width: 256, height: 256 });
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const result = (id: string) => response({ id, status: 'COMPLETED', output: { images: [
  { seed: 42, width: 256, height: 256, mime_type: 'image/png', image_base64: image },
] } });
const manager = () => new JobManager({ update() {}, storageError() { throw new Error('Unexpected storage failure'); } },
  12, { async save() {} });
afterEach(() => vi.unstubAllGlobals());

it.each([400, 403, 408, 429, 503, 'accepted-before-disconnect'])
  ('keeps uncertain POSTs guarded without automatic generation retries: %s', async failure => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 256, height: 256, close() {} }));
    const jobs = manager(); let posts = 0;
    const client = new RunpodClient('ep', 'fixture', async url => {
      if (String(url).endsWith('/run')) {
        posts++;
        if (posts === 1) {
          if (typeof failure === 'string') throw new TypeError('Receiver accepted; response connection lost');
          return response({}, failure);
        }
        return response({ id: 'second', status: 'IN_QUEUE' });
      }
      return result('second');
    });
    await expect(jobs.submit(client, 'ep', prepared)).rejects.toThrow();
    expect(posts).toBe(1);
    if (failure === 400 || failure === 403) {
      expect(jobs.guard.pending).toBeUndefined();
      await jobs.submit(client, 'ep', prepared);
      expect(jobs.current?.results?.length).toBe(1); expect(posts).toBe(2);
    } else {
      expect(jobs.guard.pending?.id).toBeUndefined(); expect(jobs.guard.pending?.endpoint).toBe('ep');
      await expect(jobs.submit(client, 'ep', prepared)).rejects.toThrow('previous RunPod submission');
      expect(posts).toBe(1);
    }
  });

it.each([false, true])('keeps cancellation guarded until terminal collection, cancel HTTP failure=%s', async fail => {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 256, height: 256, close() {} }));
  const jobs = manager(); let release!: (response: Response) => void, started!: () => void, posts = 0;
  const gate = new Promise<Response>(resolve => { release = resolve; });
  const ready = new Promise<void>(resolve => { started = resolve; });
  const client = new RunpodClient('ep', 'fixture', async url => {
    if (String(url).endsWith('/run')) { posts++; return response({ id: 'accepted', status: 'IN_QUEUE' }); }
    if (String(url).endsWith('/cancel/accepted')) return response({ id: 'accepted', status: 'CANCELLED' }, fail ? 500 : 200);
    started(); return gate;
  });
  const collecting = jobs.submit(client, 'ep', prepared);
  try {
    await ready;
    if (fail) await expect(jobs.cancel(client, jobs.current!)).rejects.toThrow('HTTP 500');
    else await jobs.cancel(client, jobs.current!);
    expect(jobs.current?.status).toBe('IN_QUEUE'); expect(jobs.guard.pending?.id).toBe('accepted');
    await expect(jobs.submit(client, 'ep', prepared)).rejects.toThrow('previous RunPod submission');
    expect(posts).toBe(1);
  } finally { release(result('accepted')); await collecting; }
  expect(jobs.guard.pending).toBeUndefined(); expect(jobs.current?.results?.length).toBe(1); expect(posts).toBe(1);
});
