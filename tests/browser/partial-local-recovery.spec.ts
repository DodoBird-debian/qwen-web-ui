import { expect, test } from '@playwright/test';

for (const structured of [true, false]) {
  test(`partial delivery decodes from IndexedDB after reload without polling, metadata=${structured}`, async ({ page }) => {
    await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'partial-fixture', serverAuth: true } }));
    // No provider request may escape the fixture, including accidental submissions.
    const providerRequests: string[] = [];
    await page.route('**/api/runpod/**', route => {
      providerRequests.push(route.request().method());
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/');
    const initial = await page.evaluate(async structured => {
      const storagePath = '/src/storage/db.ts', jobsPath = '/src/api/jobs.ts', transportPath = '/src/api/runpod.ts';
      const db = await import(storagePath), { JobManager } = await import(jobsPath), { RunpodClient } = await import(transportPath);
      await db.setPersistence(true);
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      canvas.getContext('2d')!.fillRect(0, 0, 256, 256);
      const pixels = canvas.toDataURL('image/png').split(',')[1];
      const output = { images: [42, 43].map(seed => ({ seed, width: 256, height: 256,
        mime_type: 'image/png', image_base64: pixels })), delivery: {
        warnings: ['The worker preserved the original files.'],
        ...(structured ? { seeds: [42, 43, 44, 45].map((seed, index) => ({ seed: String(seed),
          generated: index < 3, returned: index < 2, recovery_saved: index === 2,
          reason: index < 2 ? 'returned' : index === 2 ? 'size_limit' : 'not_generated' })) } : {}),
      } };
      let polls = 0;
      const client = new RunpodClient('partial-fixture', 'local-fixture-key', async () => {
        polls++;
        return new Response(JSON.stringify({ id: 'partial', status: 'COMPLETED', output }));
      });
      const record = { id: 'partial-fixture:partial', endpoint: 'partial-fixture', runpodId: 'partial',
        status: 'IN_QUEUE', created: 1, input: { prompt: 'fixture', seed: '42', num_images: 4,
          images: [], width: 256, height: 256, num_inference_steps: 8, transparent: false,
          output_format: 'png', quality: 95, true_cfg_scale: 1, output_resolution: 512, use_kv_cache: true } };
      const manager = new JobManager({ update() {}, storageError() { throw new Error('Unexpected storage failure'); } },
        12, { async save(value: unknown) { await db.put('jobs', value); } });
      const nativeDecode = window.createImageBitmap.bind(window);
      let attempts = 0;
      window.createImageBitmap = (async (...args: unknown[]) => {
        if (attempts++ === 0) throw new DOMException('Transient decoder failure', 'InvalidStateError');
        return Reflect.apply(nativeDecode, window, args);
      }) as typeof createImageBitmap;
      try { await manager.follow(client, record); }
      finally { window.createImageBitmap = nativeDecode; }
      const stored = await db.getJob(record.id);
      return { polls, status: stored.status, returned: stored.returnedSeeds,
        results: stored.results.map((image: { seed: string }) => image.seed), pending: stored.pendingResults.length };
    }, structured);
    expect(initial).toEqual({ polls: 1, status: 'COMPLETED', returned: ['42', '43'], results: ['43'], pending: 1 });
    await page.reload();
    const recovered = await page.evaluate(async () => {
      const storagePath = '/src/storage/db.ts', jobsPath = '/src/api/jobs.ts', transportPath = '/src/api/runpod.ts';
      const db = await import(storagePath), { JobManager } = await import(jobsPath), { RunpodClient } = await import(transportPath);
      await db.setPersistence(true);
      const record = await db.getJob('partial-fixture:partial');
      let polls = 0;
      const client = new RunpodClient('partial-fixture', 'local-fixture-key', async () => {
        polls++; return new Response('{}', { status: 404 });
      });
      const manager = new JobManager({ update() {}, storageError() { throw new Error('Unexpected storage failure'); } },
        12, { async save(value: unknown) { await db.put('jobs', value); } });
      await manager.follow(client, record);
      const stored = await db.getJob(record.id);
      return { polls, status: stored.status, results: stored.results.map((image: { seed: string }) => image.seed).sort(),
        pending: stored.pendingResults.length, decodeFailures: stored.decodeFailures, warning: stored.warning };
    });
    expect(recovered).toMatchObject({ polls: 0, status: 'COMPLETED', results: ['42', '43'], pending: 0, decodeFailures: false });
    expect(recovered.warning).toContain('The worker preserved the original files.');
    expect(recovered.warning).toContain('Returned 2 of 4');
    expect(recovered.warning).not.toContain('Transient decoder failure');
    expect(providerRequests).toEqual([]);
  });
}
