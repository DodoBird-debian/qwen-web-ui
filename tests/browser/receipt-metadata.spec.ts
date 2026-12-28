import { expect, test, type Page } from '@playwright/test';
import { setPersistence } from './_ribbon';

async function setup(page: Page, scenario: string) {
  const requests: string[] = [];
  let frames: any[] = [];
  await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'metadata-proof', serverAuth: true } }));
  await page.route('**/api/runpod/**', route => {
    requests.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    const id = scenario === 'wrong-id' ? 'other' : 'accepted';
    return route.request().url().endsWith(`/status/${id}`)
      ? route.fulfill({ json: { id, status: 'COMPLETED', output: { images: frames } } })
      : route.fulfill({ status: 404, json: {} });
  });
  await page.goto('/');
  await setPersistence(page, true);
  await expect(page.locator('#storage-mode-note')).toContainText('Saved in this browser');
  frames = await page.evaluate(async scenario => {
    const planPath = '/src/generation/plan.ts', runnerPath = '/src/generation/runner.ts', statePath = '/src/generation/series-checkpoint.ts',
      dbPath = '/src/storage/db.ts', contractPath = '/src/api/contract.ts', geometryPath = '/src/editor/geometry.ts';
    const { planSeries } = await import(planPath), { SeriesRunner } = await import(runnerPath),
      { SeriesCheckpoint } = await import(statePath), db = await import(dbPath), { DEFAULTS } = await import(contractPath),
      { transformFor } = await import(geometryPath);
    const png = async (color: string, mask = false) => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      const ctx = canvas.getContext('2d')!; ctx.fillStyle = color;
      if (mask) ctx.fillRect(64, 64, 128, 128); else ctx.fillRect(0, 0, 256, 256);
      return { blob: await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!))), base64: canvas.toDataURL().split(',')[1] };
    };
    const source = await png('red'), mask = await png('white', true), raw = await png('blue'), sibling = await png('green');
    const input = { ...DEFAULTS, prompt: 'Original Turbo edit', seed: '42', width: 256, height: 256,
      num_inference_steps: 8, images: [source.base64] };
    const plan = planSeries(input, 2, 2);
    const inpaint = { source: source.blob, mask: mask.blob, transform: transformFor(256, 256, 256, 256, null, 0) };
    const job = { id: 'metadata-proof:accepted', endpoint: 'metadata-proof', runpodId: 'accepted', model: 'turbo', metadataKnown: true,
      created: 1, status: 'IN_QUEUE', input: plan.requests[0].prepared.input, inpaint };
    const runner = new SeriesRunner(plan, async () => { throw new Error('No submit in fixture'); }, () => {});
    runner.state = 'stopped'; runner.started = 1;
    for (const cell of plan.cells) runner.cells.set(cell.id, { status: 'running', job: scenario === 'before-link' ? undefined : job });
    const endpoint = scenario === 'wrong-endpoint' ? 'unrelated-endpoint' : 'metadata-proof';
    const journal = new SeriesCheckpoint('metadata-fixture', endpoint, 'turbo', inpaint);
    await journal.save(runner);
    const entries = [raw, sibling].map((image, i) => ({ id: `raw-${i}`, seed: String(42 + i), width: 256, height: 256,
      mime: 'image/png', blob: image.blob }));
    if (['collected-full', 'collected-partial', 'pending', 'legacy'].includes(scenario)) {
      await db.put('jobs', { id: job.id, endpoint: job.endpoint, runpodId: job.runpodId, created: 1, status: 'COMPLETED',
        remoteStatus: 'COMPLETED', input: { ...DEFAULTS }, ...(scenario === 'legacy' ? {} : { metadataKnown: false }),
        results: scenario === 'collected-partial' ? entries.slice(1) : scenario === 'pending' ? entries.slice(0, 1) : entries,
        pendingResults: scenario === 'pending' ? entries.slice(1) : [], decodeFailures: scenario === 'pending',
        returnedSeeds: scenario === 'collected-partial' ? ['43'] : ['42', '43'] });
    }
    if (scenario === 'missing-plan') {
      const saved = await db.readCheckpoint('series-plan:metadata-fixture');
      await db.replaceCheckpoint('series-plan:metadata-fixture', saved.revision, undefined);
    }
    if (scenario !== 'plan-first') sessionStorage.setItem('qwen-pending-submission', JSON.stringify({
      endpoint: 'metadata-proof', id: scenario === 'wrong-id' ? 'other' : 'accepted', seriesId: 'metadata-fixture', created: 1 }));
    return [raw, sibling].map((image, i) => ({ seed: 42 + i, width: 256, height: 256,
      mime_type: 'image/png', image_base64: image.base64 }));
  }, scenario);
  await page.reload();
  await expect(page.locator('#connection-dot')).toHaveClass(/connected/);
  return requests;
}

async function reopen(page: Page) {
  const list = page.locator('#saved-series');
  await expect(list).toBeVisible();
  if (!await list.evaluate((element: HTMLDetailsElement) => element.open)) await list.locator('summary').click();
  await list.getByRole('button', { name: 'Reopen series', exact: true }).click();
}

async function saved(page: Page, id = 'accepted') {
  return page.evaluate(async id => {
    const path = '/src/storage/db.ts', db = await import(path), job = await db.getJob(`metadata-proof:${id}`);
    if (!job) return null;
    const pixel = async (blob: Blob, x: number, y: number) => {
      const bitmap = await createImageBitmap(blob), canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0); bitmap.close();
      return [...canvas.getContext('2d')!.getImageData(x, y, 1, 1).data];
    };
    return { prompt: job.input.prompt, seed: job.input.seed, count: job.input.num_images, steps: job.input.num_inference_steps,
      model: job.model, known: job.metadataKnown, inpaint: !!job.inpaint, status: job.status, error: job.error,
      pending: job.pendingResults?.length ?? 0,
      frames: await Promise.all((job.results ?? []).map(async (image: any) => ({ seed: image.seed,
        raw: await pixel(image.blob, 128, 128), center: image.composite && await pixel(image.composite, 128, 128),
        corner: image.composite && await pixel(image.composite, 0, 0) }))) };
  }, id);
}

for (const scenario of ['receipt-first', 'plan-first', 'before-link', 'collected-full', 'collected-partial', 'pending', 'legacy']) {
  test(`restores exact series metadata and composites through ${scenario} recovery`, async ({ page }) => {
    const requests = await setup(page, scenario);
    if (scenario === 'plan-first') { await reopen(page); await page.locator('#series-reconcile').click(); }
    else if (scenario === 'pending') await page.locator('#results').getByRole('button', { name: 'Retry image recovery', exact: true }).first().click();
    else if (['collected-full', 'collected-partial', 'legacy'].includes(scenario))
      await page.locator('#results').getByRole('button', { name: 'Retry local composite', exact: true }).first().click();
    else await page.locator('#check-generation').click();
    const count = scenario === 'collected-partial' ? 1 : 2;
    await expect.poll(async () => (await saved(page))?.frames.filter((frame: any) => frame.center)?.length).toBe(count);
    const record = (await saved(page))!;
    expect(record).toMatchObject({ prompt: 'Original Turbo edit', seed: '42', count: 2, steps: 8, model: 'turbo',
      known: true, inpaint: true, status: 'COMPLETED', pending: 0 });
    record.frames.forEach((frame: any) => { expect(frame.center).toEqual(frame.raw); expect(frame.corner).toEqual([255, 0, 0, 255]); });
    if (scenario !== 'plan-first') await reopen(page);
    await expect(page.locator('#run-progress')).toContainText(`${count} / 2`);
    await expect(page.locator('#run-message')).not.toContainText('unexpected seeds');
    expect(requests.filter(request => request.startsWith('POST'))).toEqual([]);
    expect(requests.length).toBe(['collected-full', 'collected-partial', 'pending', 'legacy'].includes(scenario) ? 0 : 1);
    await page.reload();
    expect((await saved(page))?.frames.filter((frame: any) => frame.center).length).toBe(count);
  });
}

for (const scenario of ['missing-plan', 'wrong-endpoint', 'wrong-id']) {
  test(`${scenario} keeps metadata honestly unknown and preserves raw bytes without attaching another edit`, async ({ page }) => {
    const requests = await setup(page, scenario);
    await page.locator('#check-generation').click();
    const id = scenario === 'wrong-id' ? 'other' : 'accepted';
    await expect.poll(async () => (await saved(page, id))?.frames.length).toBe(2);
    const record = (await saved(page, id))!;
    expect(record.known).toBe(false); expect(record.inpaint).toBe(false); expect(record.prompt).toBe('');
    expect(record.frames.map((frame: any) => frame.seed)).toEqual(['42', '43']);
    await expect(page.locator('#results')).toContainText('Original request metadata is unknown');
    expect(requests.length).toBe(1); expect(requests[0].startsWith('GET')).toBe(true);
  });
}

test('metadata-only enrichment succeeds in persistent IndexedDB mode without dropping saved frames', async ({ page }) => {
  await setup(page, 'collected-full');
  await page.evaluate(async () => {
    const dbPath = '/src/storage/db.ts', contractPath = '/src/api/contract.ts';
    const db = await import(dbPath), { DEFAULTS } = await import(contractPath);
    await db.put('jobs', {
      id: 'metadata-proof:accepted', endpoint: 'metadata-proof', runpodId: 'accepted',
      model: 'turbo', metadataKnown: true, created: 1, status: 'COMPLETED', remoteStatus: 'COMPLETED',
      input: { ...DEFAULTS, prompt: 'Original Turbo edit', seed: '42', width: 256, height: 256, num_images: 2, num_inference_steps: 8 },
      results: [],
    });
  });
  const enriched = (await saved(page))!;
  expect(enriched).toMatchObject({ prompt: 'Original Turbo edit', seed: '42', count: 2, steps: 8, model: 'turbo', known: true, status: 'COMPLETED' });
  expect(enriched.frames.map((frame: any) => frame.seed)).toEqual(['42', '43']);
  await page.reload();
  const afterReload = (await saved(page))!;
  expect(afterReload).toMatchObject({ prompt: 'Original Turbo edit', model: 'turbo', known: true });
  expect(afterReload.frames.map((frame: any) => frame.seed)).toEqual(['42', '43']);
});
