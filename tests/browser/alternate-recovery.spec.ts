import { expect, test } from '@playwright/test';

for (const order of ['bad-good', 'good-bad']) {
  test(`recovers ${order} alternatives from native storage after reload with no provider requests`, async ({ page }) => {
    await page.route('**/config.json', route => route.fulfill({ json: {} }));
    const requests: string[] = [];
    await page.route('**/api/runpod/**', route => { requests.push(route.request().method()); return route.fulfill({ status: 404, json: {} }); });
    await page.goto('/');
    await page.evaluate(async order => {
      const path = '/src/storage/db.ts', { put, setPersistence } = await import(path);
      await setPersistence(true);
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 32;
      canvas.getContext('2d')!.fillRect(0, 0, 32, 32);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!)));
      const good = { seed: '42', width: 32, height: 32, mime: 'image/png', blob, recoveryHash: 'good' },
        bad = { ...good, blob: new Blob(['invalid native image'], { type: 'image/png' }), recoveryHash: 'bad' };
      await put('jobs', { id: 'ep:alternate', endpoint: 'ep', runpodId: 'alternate', status: 'WORKER_ERROR',
        remoteStatus: 'COMPLETED', created: 1, error: 'Temporary decoder failure', warning: 'Originals preserved.',
        input: { prompt: 'fixture', seed: '42', num_images: 1, images: [], width: 256, height: 256,
          num_inference_steps: 8, transparent: false, output_format: 'png', quality: 95, true_cfg_scale: 1,
          output_resolution: 512, use_kv_cache: true }, returnedSeeds: ['42'], results: [], decodeFailures: true,
        pendingResults: order === 'bad-good' ? [bad, good] : [good, bad] });
    }, order);
    await page.reload();
    const recovery = await page.evaluate(async () => {
      const storagePath = '/src/storage/db.ts', jobsPath = '/src/api/jobs.ts', clientPath = '/src/api/runpod.ts';
      const db = await import(storagePath), { JobManager } = await import(jobsPath), { RunpodClient } = await import(clientPath);
      await db.setPersistence(true);
      const record = await db.getJob('ep:alternate');
      const before = record.pendingResults.length;
      const manager = new JobManager({ update() {}, storageError() { throw new Error('Fixture save failed'); } },
        12, { async save(job: unknown) { await db.put('jobs', job); } });
      await manager.follow(new RunpodClient('ep', 'fixture'), record);
      const stored = await db.getJob(record.id), bitmap = await createImageBitmap(stored.results[0].blob);
      const width = bitmap.width; bitmap.close();
      const state = (job: any) => ({ status: job.status, pending: job.pendingResults.length,
        decodeFailures: job.decodeFailures, seeds: job.results.map((image: { seed: string }) => image.seed),
        warning: job.warning, error: job.error });
      return { before, width, active: state(record), saved: state(stored) };
    });
    expect(recovery.before).toBe(2); expect(recovery.width).toBe(32);
    expect(recovery.active).toEqual(recovery.saved);
    expect(recovery.saved).toEqual({ status: 'COMPLETED', pending: 0, decodeFailures: false, seeds: ['42'],
      warning: 'Originals preserved.', error: undefined });
    expect(requests).toEqual([]);
  });
}
