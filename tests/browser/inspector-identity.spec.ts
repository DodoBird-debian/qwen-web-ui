import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function fixture(page: Page, recovering = false) {
  await page.route('**/config.json', route => route.fulfill({ json: {} }));
  await page.route('**/api/runpod/**', route => route.abort());
  await page.goto('/');
  return page.evaluate(async recovering => {
    const resultsPath = '/src/components/results.ts', jobsPath = '/src/api/jobs.ts',
      clientPath = '/src/api/runpod.ts', contractPath = '/src/api/contract.ts';
    const { ResultsPanel } = await import(resultsPath), { JobManager } = await import(jobsPath),
      { RunpodClient } = await import(clientPath), { DEFAULTS } = await import(contractPath);
    const root = document.createElement('section'); root.id = 'proof-results';
    root.style.cssText = 'position:fixed;inset:0;z-index:9999;overflow:auto;background:#fff;';
    document.body.append(root);
    const panel = new ResultsPanel(root);
    const frames: { seed: string; width: number; height: number; mime: string; blob: Blob; base64: string; composite?: Blob }[] = [];
    for (const [index, color] of ['red', 'blue'].entries()) {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      canvas.getContext('2d')!.fillStyle = color; canvas.getContext('2d')!.fillRect(0, 0, 256, 256);
      const blob: Blob = await new Promise(resolve => canvas.toBlob(value => resolve(value!)));
      frames.push({ seed: String(42 + index), width: 256, height: 256, mime: 'image/png', blob,
        base64: canvas.toDataURL().split(',')[1] });
    }
    const actions = { async reference() {}, async inpaint() {}, async reuse() {} };
    const jobs = frames.map((frame, index) => ({ id: `ep:job-${index}`, endpoint: 'ep', runpodId: `job-${index}`,
      created: 1, status: 'COMPLETED', input: { ...DEFAULTS, prompt: 'fixture', seed: frame.seed,
        num_images: 1, width: 256, height: 256 }, results: [frame] }));
    const cells = frames.map((result, index) => ({ id: `cell-${index}`, label: `Cell ${index}`, status: 'completed',
      result, job: jobs[index] }));
    const render = (next = cells, id = 'proof') => panel.showCollection(id, next, actions);
    let polls = 0;
    if (recovering) {
      const client = new RunpodClient('ep', 'fixture', async () => {
        polls++;
        return new Response(JSON.stringify({ id: 'recover', status: 'COMPLETED', output: { images:
          frames.map(frame => ({ seed: Number(frame.seed), width: 256, height: 256,
            image_base64: frame.base64, mime_type: 'image/png' })) } }));
      });
      const record = { ...jobs[0], id: 'ep:recover', runpodId: 'recover', status: 'IN_QUEUE',
        input: { ...jobs[0].input, num_images: 2 }, results: [] };
      const manager = new JobManager({ update(job: any) { panel.show(job, actions); }, storageError() {} });
      const native = window.createImageBitmap; let attempts = 0;
      window.createImageBitmap = (async (...args: any[]) => {
        if (attempts++ === 0) throw new Error('Transient decoder failure');
        return Reflect.apply(native, window, args);
      }) as typeof createImageBitmap;
      try { await manager.follow(client, record); } finally { window.createImageBitmap = native; }
      (window as any).recoverProof = async () => { await manager.follow(client, record); return polls; };
    } else render();
    (window as any).inspectorProof = { render, cells };
    return frames.map(frame => frame.base64);
  }, recovering);
}

async function metadata(page: Page) {
  const dialog = page.locator('dialog.inspector'); await expect(dialog).toBeVisible();
  return JSON.parse((await dialog.locator('.inspection-metadata').textContent())!);
}

test('a cached later card opens and downloads its own seed after an earlier decode recovers', async ({ page }) => {
  const pixels = await fixture(page, true);
  const blue = page.locator('#proof-results .result-card').filter({ hasText: 'Seed 43' });
  await blue.locator('button', { hasText: 'Inspect raw' }).click();
  expect((await metadata(page)).seed).toBe('43');
  await page.locator('dialog.inspector').getByRole('button', { name: 'Close', exact: true }).click();
  expect(await page.evaluate(() => (window as any).recoverProof())).toBe(1);
  await blue.locator('button', { hasText: 'Inspect raw' }).click();
  const meta = await metadata(page); expect(meta.seed).toBe('43'); expect(meta.jobId).toBe('recover');
  const ready = page.waitForEvent('download');
  await page.locator('dialog.inspector').getByRole('button', { name: 'Download raw', exact: true }).click();
  const download = await ready;
  expect(await readFile((await download.path())!)).toEqual(Buffer.from(pixels[1], 'base64'));
});

test('cached raw, composite and keyboard controls resolve current cell and job identity through reorder/removal', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const proof = (window as any).inspectorProof;
    proof.cells[0].result.seed = proof.cells[1].result.seed = '42';
    proof.cells[1].result.composite = proof.cells[0].result.blob;
    proof.render(); proof.render([proof.cells[1], proof.cells[0]]);
  });
  const blue = page.locator('#proof-results [data-cell-id="cell-1"]');
  for (const method of ['raw', 'composite', 'keyboard']) {
    if (method === 'keyboard') await blue.locator('.raw-variant .result-preview').press('Enter');
    else await blue.getByRole('button', { name: `Inspect ${method}`, exact: true }).click();
    const meta = await metadata(page); expect(meta.jobId).toBe('job-1'); expect(meta.seed).toBe('42');
    expect(meta.variant).toBe(method === 'composite' ? 'composite' : 'raw');
    await page.locator('dialog.inspector').getByRole('button', { name: 'Close', exact: true }).click();
    await page.evaluate(() => { const p = (window as any).inspectorProof; p.render([p.cells[1]]); });
  }
});

test('viewer import retains a consistent clicked list and index when the collection changes while loading', async ({ page }) => {
  await fixture(page);
  let release!: () => void, requested = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/src/inspection/viewer.ts*', async route => { requested = true; await gate; await route.continue(); });
  await page.locator('#proof-results [data-cell-id="cell-1"]').getByRole('button', { name: 'Inspect raw', exact: true }).click();
  await expect.poll(() => requested).toBe(true);
  await page.evaluate(() => { const p = (window as any).inspectorProof; p.render([p.cells[0]], 'another-collection'); });
  release();
  const meta = await metadata(page); expect(meta.jobId).toBe('job-1'); expect(meta.seed).toBe('43');
});

test('a detached stale card declines to inspect a removed cell instead of falling back to another image', async ({ page }) => {
  await fixture(page);
  await page.locator('#proof-results [data-cell-id="cell-1"]').evaluate(element => { (window as any).removedCard = element; });
  await page.evaluate(() => {
    const p = (window as any).inspectorProof; p.render([p.cells[0]]);
    (window as any).removedCard.querySelector('.raw-variant button').click();
  });
  await expect(page.locator('dialog.inspector')).toHaveCount(0);
});
