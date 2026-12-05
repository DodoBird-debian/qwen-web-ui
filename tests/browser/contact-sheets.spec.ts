import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';

async function fixture(page: Page, count: number, columns?: number) {
  await page.route('**/config.json', route => route.fulfill({ json: {} }));
  await page.route('**/api/runpod/**', route => route.abort());
  await page.goto('/');
  await page.evaluate(async ({ count, columns }) => {
    const resultsPath = '/src/components/results.ts', contractPath = '/src/api/contract.ts';
    const { ResultsPanel } = await import(resultsPath), { DEFAULTS } = await import(contractPath);
    const root = document.createElement('section'); root.id = 'contact-proof'; document.body.append(root);
    const cells = [];
    for (let i = 0; i < count; i++) {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      const ctx = canvas.getContext('2d')!; ctx.fillStyle = `rgb(${i},${255 - i},${i * 23 % 256})`; ctx.fillRect(0, 0, 256, 256);
      const blob: Blob = await new Promise(resolve => canvas.toBlob(value => resolve(value!)));
      const result = { seed: String(42 + i), width: 256, height: 256, mime: 'image/png', blob };
      const job = { id: `ep:job-${i}`, runpodId: `job-${i}`, endpoint: 'ep', status: 'COMPLETED', created: 1,
        input: { ...DEFAULTS, prompt: 'fixture', seed: result.seed }, results: [result] };
      cells.push({ id: `cell-${i}`, label: `CFG ${i % 2 + 1} · row ${i + 1}`, status: 'completed', result, job });
    }
    new ResultsPanel(root).showCollection('proof', cells, { async reference() {}, async inpaint() {}, async reuse() {} }, columns);
    let opened = 0, closed = 0;
    const native = window.createImageBitmap, close = ImageBitmap.prototype.close;
    const owned = new WeakSet<ImageBitmap>();
    window.createImageBitmap = (async (...args: any[]) => {
      const bitmap = await Reflect.apply(native, window, args); owned.add(bitmap); opened++; return bitmap;
    }) as typeof createImageBitmap;
    ImageBitmap.prototype.close = function() { if (owned.delete(this)) closed++; close.call(this); };
    (window as any).contactCounts = () => ({ opened, closed });
  }, { count, columns });
}

async function download(page: Page) {
  const ready = page.waitForEvent('download');
  await page.locator('.contact-sheet-dialog').getByRole('button', { name: /^Download/ }).click();
  const file = await ready;
  return { name: file.suggestedFilename(), bytes: await readFile((await file.path())!) };
}

async function verifyPixels(page: Page, bytes: Uint8Array, columns: number, ids: (number | null)[]) {
  const actual = await page.evaluate(async ({ base64, columns, count }) => {
    const blob = new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))], { type: 'image/png' });
    const bitmap = await createImageBitmap(blob), canvas = document.createElement('canvas');
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    const width = bitmap.width, height = bitmap.height, ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0); bitmap.close();
    const pixels = Array.from({ length: count }, (_, i) => [...ctx.getImageData(
      12 + i % columns * 268 + 128, 12 + Math.floor(i / columns) * 332 + 128, 1, 1).data]);
    canvas.width = canvas.height = 1;
    return { pixels, width, height };
  }, { base64: Buffer.from(bytes).toString('base64'), columns, count: ids.length });
  expect(actual.width).toBe(columns * 268 + 12);
  expect(actual.height).toBe(Math.ceil(ids.length / columns) * 332 + 12);
  expect(actual.width).toBeLessThanOrEqual(16384); expect(actual.height).toBeLessThanOrEqual(16384);
  expect(actual.width * actual.height).toBeLessThanOrEqual(20_000_000);
  expect(actual.pixels).toEqual(ids.map(i => i === null ? [48, 55, 45, 255] : [i, 255 - i, i * 23 % 256, 255]));
}

for (const count of [49, 50, 64]) {
  test(`one-column comparison exports every one of ${count} cells in bounded pages with correct labels and pixels`, async ({ page }) => {
    await fixture(page, count, 1);
    await page.locator('#contact-proof').getByRole('button', { name: 'Contact sheet', exact: true }).click();
    await expect(page.locator('.contact-sheet-dialog')).toContainText(count === 49 ? '1 page' : '2 pages');
    const file = await download(page);
    expect(await page.evaluate(() => (window as any).contactCounts())).toEqual({ opened: count, closed: count });
    if (count === 49) {
      expect(file.name).toBe('qwen-contact-sheet.png');
      await verifyPixels(page, file.bytes, 1, Array.from({ length: count }, (_, i) => i));
    } else {
      expect(file.name).toBe('qwen-contact-sheets.zip');
      const archive = unzipSync(file.bytes), manifest = JSON.parse(strFromU8(archive['manifest.json']));
      expect(manifest.images).toHaveLength(2);
      const labels: string[] = [];
      for (const item of manifest.images) {
        const { start, end, columns, cells } = item.metadata; labels.push(...cells);
        await verifyPixels(page, archive[item.file], columns, Array.from({ length: end - start }, (_, i) => start + i));
      }
      expect(labels).toEqual(Array.from({ length: count }, (_, i) => `Seed ${42 + i} · #${i + 1} · CFG ${i % 2 + 1} · row ${i + 1} · job job-${i}`));
    }
  });
}

for (const compact of [false, true]) {
  test(`partial comparison selection ${compact ? 'wraps selected cells' : 'leaves unselected matrix slots blank'} explicitly`, async ({ page }) => {
    await fixture(page, 64, 2);
    const root = page.locator('#contact-proof');
    await root.getByRole('button', { name: 'Select none', exact: true }).click();
    for (const index of [0, 63]) await root.locator(`[data-cell-id="cell-${index}"] .result-select`).check();
    await root.getByRole('button', { name: 'Contact sheet', exact: true }).click();
    if (compact) await page.getByLabel('Contact sheet layout', { exact: true }).selectOption('compact');
    await expect(page.locator('.contact-sheet-dialog')).toContainText(compact ? '548 × 344 px' : '548 × 10636 px');
    const file = await download(page);
    expect(await page.evaluate(() => (window as any).contactCounts())).toEqual({ opened: 2, closed: 2 });
    await verifyPixels(page, file.bytes, 2, compact ? [0, 63] : Array.from({ length: 64 }, (_, i) => i === 0 || i === 63 ? i : null));
  });
}

test('a 100-image ordinary series exports one compact bounded sheet in selected order', async ({ page }) => {
  await fixture(page, 100);
  await page.locator('#contact-proof').getByRole('button', { name: 'Contact sheet', exact: true }).click();
  await expect(page.locator('.contact-sheet-dialog')).toContainText('2692 × 3332 px');
  const file = await download(page);
  expect(await page.evaluate(() => (window as any).contactCounts())).toEqual({ opened: 100, closed: 100 });
  await verifyPixels(page, file.bytes, 10, Array.from({ length: 100 }, (_, i) => i));
});

test('unsupported PNG encoding is reported and releases decoded bitmaps without a false download', async ({ page }) => {
  await fixture(page, 2, 1);
  await page.evaluate(() => {
    const native = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) {
      native.call(this, blob => callback(blob && new Blob([blob], { type: 'image/webp' })), type, quality);
    };
  });
  let downloads = 0; page.on('download', () => downloads++);
  await page.locator('#contact-proof').getByRole('button', { name: 'Contact sheet', exact: true }).click();
  await page.locator('.contact-sheet-dialog').getByRole('button', { name: 'Download PNG', exact: true }).click();
  await expect(page.locator('#toast')).toContainText('PNG contact sheet encoding is unavailable');
  expect(await page.evaluate(() => (window as any).contactCounts())).toEqual({ opened: 2, closed: 2 }); expect(downloads).toBe(0);
});
