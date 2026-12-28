import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { openJobHistory, openTab, setPersistence } from './_ribbon';

for (const scenario of ['single', 'series', 'all-duplicates']) {
  test(`ambiguous ${scenario} output keeps distinct received pixels and survives reload without another request`, async ({ page }) => {
    let posts = 0, polls = 0;
    let images: { seed: number; width: number; height: number; mime_type: string; image_base64: string }[] = [];
    await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'identity-fixture', serverAuth: true } }));
    await page.route('**/api/runpod/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/run')) { posts++; return route.fulfill({ json: { id: 'ambiguous', status: 'IN_QUEUE' } }); }
      if (path.includes('/status/')) {
        polls++; return route.fulfill({ json: { id: 'ambiguous', status: 'COMPLETED', output: { images } } });
      }
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/');
    images = await page.evaluate(allDuplicates => ['red', 'blue', ...(allDuplicates ? [] : ['green'])].map((color, i) => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      const ctx = canvas.getContext('2d')!; ctx.fillStyle = color; ctx.fillRect(0, 0, 256, 256);
      return { seed: i === 2 ? 43 : 42, width: 256, height: 256, mime_type: 'image/png', image_base64: canvas.toDataURL().split(',')[1] };
    }), scenario === 'all-duplicates');
    await setPersistence(page, true);
    await expect(page.locator('#storage-mode-note')).toContainText('Saved in this browser');
    await openTab(page, 'grid');
    await page.locator('#run-kind').selectOption(scenario === 'series' ? 'series' : 'single');
    await openTab(page, 'generation');
    await page.locator('#prompt').fill('Identity fixture');
    await page.locator('#seed').fill('42');
    await page.locator('#width').fill('256'); await page.locator('#height').fill('256');
    if (scenario === 'series') {
      await page.locator('#series-total').fill('6'); await page.locator('#series-batch').selectOption('3');
    } else await page.locator('#image-count').selectOption(scenario === 'all-duplicates' ? '2' : '3');
    await expect(page.locator('#generate')).toBeEnabled(); await page.locator('#generate').click();
    const recovery = page.locator('.response-recovery');
    await expect(recovery).toContainText('duplicate image seeds');
    if (scenario === 'series') {
      await expect(page.locator('#run-progress')).toContainText('failed · 1 / 6');
      await expect(page.locator('#series-continue')).toBeDisabled();
      await expect(page.locator('#series-reconcile')).toBeHidden();
    }
    await expect(page.locator('.result-seed')).toHaveText(scenario === 'all-duplicates' ? [] : ['Seed 43']);
    const downloading = page.waitForEvent('download');
    await recovery.getByRole('button', { name: 'Download captured response 1', exact: true }).click();
    const captured = JSON.parse((await readFile((await (await downloading).path())!)).toString());
    expect(captured.output.images).toEqual(images);
    expect(captured.output.images[0].image_base64).not.toBe(captured.output.images[1].image_base64);
    const before = await page.evaluate(async () => {
      const path = '/src/storage/db.ts', { getJob } = await import(path);
      const record = await getJob('identity-fixture:ambiguous');
      return { status: record.status, seeds: record.results.map((image: { seed: string }) => image.seed),
        captures: record.receivedResponses.length, error: record.protocolError };
    });
    expect(before).toMatchObject({ status: 'WORKER_ERROR', captures: 1, seeds: scenario === 'all-duplicates' ? [] : ['43'] });
    await page.reload();
    await openJobHistory(page);
    await page.locator('.history-item').filter({ hasText: 'ambiguous' }).getByRole('button', { name: 'View results' }).click();
    await expect(recovery).toContainText(before.error);
    const after = await page.evaluate(async () => {
      const path = '/src/storage/db.ts', { getJob } = await import(path);
      const record = await getJob('identity-fixture:ambiguous');
      return JSON.parse(await record.receivedResponses[0].blob.text());
    });
    expect(after).toEqual(captured);
    expect(posts).toBe(1); expect(polls).toBe(1);
  });
}

test('opening legacy duplicate results repairs storage and exposes both candidates without a provider lookup', async ({ page }) => {
  await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'identity-fixture', serverAuth: true } }));
  const requests: string[] = [];
  await page.route('**/api/runpod/**', route => { requests.push(route.request().method()); return route.abort(); });
  await page.goto('/');
  await setPersistence(page, true);
  await expect(page.locator('#storage-mode-note')).toContainText('Saved in this browser');
  const expected = await page.evaluate(async () => {
    const diskPath = '/src/storage/indexeddb.ts', contractPath = '/src/api/contract.ts';
    const disk = await import(diskPath), { DEFAULTS } = await import(contractPath);
    const frames: { id: string; seed: string; blob: Blob; width: number; height: number; mime: string; base64: string }[] = [];
    for (const [index, color] of ['red', 'blue'].entries()) {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      const ctx = canvas.getContext('2d')!; ctx.fillStyle = color; ctx.fillRect(0, 0, 256, 256);
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!)));
      frames.push({ id: `old-${index}`, seed: '42', blob, width: 256, height: 256, mime: 'image/png',
        base64: canvas.toDataURL().split(',')[1] });
    }
    const record = { id: 'identity-fixture:legacy', endpoint: 'identity-fixture', runpodId: 'legacy', status: 'COMPLETED', created: 1,
      input: { ...DEFAULTS, prompt: 'legacy identity fixture', seed: '42', num_images: 2 }, returnedSeeds: ['42', '42'] };
    await disk.put('jobs', record);
    // Seed the actual pre-fix layout directly: current write APIs quarantine duplicates.
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open('qwen-image-studio');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const tx = open.result.transaction(['job-frames', 'job-summaries'], 'readwrite');
        tx.objectStore('job-frames').put(frames.map(({ base64, ...frame }) => frame), record.id);
        tx.objectStore('job-summaries').put({ ...record, count: 2, pendingCount: 0, title: 'Legacy identity fixture' });
        tx.oncomplete = () => { open.result.close(); resolve(); }; tx.onabort = () => reject(tx.error);
      };
    });
    return frames.map(frame => frame.base64);
  });
  await page.reload();
  await openJobHistory(page);
  await page.locator('.history-item').filter({ hasText: 'legacy' }).getByRole('button', { name: 'View results' }).click();
  await expect(page.locator('.response-recovery')).toContainText('Saved results contain duplicate image seeds');
  const repaired = await page.evaluate(async () => {
    const path = '/src/storage/indexeddb.ts', { get } = await import(path);
    const record = await get('jobs', 'identity-fixture:legacy');
    return { status: record.status, canonical: record.results ?? [],
      payload: JSON.parse(await record.receivedResponses[0].blob.text()), count: record.receivedResponses.length };
  });
  expect(repaired).toMatchObject({ status: 'WORKER_ERROR', canonical: [], count: 1 });
  expect(repaired.payload.output.images.map((image: any) => image.image_base64)).toEqual(expected);
  await page.reload();
  await openJobHistory(page);
  await page.locator('.history-item').filter({ hasText: 'legacy' }).getByRole('button', { name: 'View results' }).click();
  await expect(page.getByRole('button', { name: 'Download captured response 1' })).toBeVisible();
  expect(requests).toEqual([]);
});
