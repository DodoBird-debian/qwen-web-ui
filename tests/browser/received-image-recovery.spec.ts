import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { openTab } from './_ribbon';

for (const kind of ['single', 'series']) {
  test(`received-only ${kind} results offer byte download and local recovery without generating again`, async ({ page }) => {
    let pixels = '', posts = 0, polls = 0;
    await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'received-fixture', serverAuth: true } }));
    await page.route('**/api/runpod/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/run')) { posts++; return route.fulfill({ json: { id: 'received', status: 'IN_QUEUE' } }); }
      if (path.includes('/status/')) {
        polls++;
        return route.fulfill({ json: { id: 'received', status: 'COMPLETED', output: {
          images: [{ seed: 42, width: 256, height: 256, mime_type: 'image/png', image_base64: pixels }],
          delivery: { seeds: [{ seed: '42', generated: true, returned: true, recovery_saved: false, reason: 'returned' }] },
        } } });
      }
      return route.fulfill({ status: 404, json: {} });
    });
    await page.goto('/');
    pixels = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      canvas.getContext('2d')!.fillRect(0, 0, 256, 256);
      const decode = window.createImageBitmap.bind(window);
      (window as any).allowReceivedDecode = false;
      window.createImageBitmap = (async (...args: unknown[]) => {
        if (!(window as any).allowReceivedDecode) throw new DOMException('Fixture decoder unavailable', 'InvalidStateError');
        return Reflect.apply(decode, window, args);
      }) as typeof createImageBitmap;
      return canvas.toDataURL('image/png').split(',')[1];
    });
    await page.locator('#prompt').fill('A cup');
    await page.locator('#seed').fill('42');
    await page.locator('#width').fill('256'); await page.locator('#height').fill('256');
    await openTab(page, 'grid');
    await page.locator('#run-kind').selectOption(kind);
    if (kind === 'series') {
      await openTab(page, 'generation');
      await page.locator('#series-total').fill('1');
      await page.locator('#series-batch').selectOption('1');
    }
    await expect(page.locator('#generate')).toBeEnabled(); await page.locator('#generate').click();
    const card = page.locator('.result-card').filter({ hasText: 'Seed 42' });
    await expect(card).toContainText('generated and received');
    await expect(card).not.toContainText('not generated');
    await expect(card.getByRole('button', { name: 'Retry image recovery' })).toBeEnabled();
    const downloading = page.waitForEvent('download');
    await card.getByRole('button', { name: 'Download received bytes', exact: true }).click();
    const download = await downloading;
    expect(await readFile((await download.path())!)).toEqual(Buffer.from(pixels, 'base64'));
    await page.evaluate(() => { (window as any).allowReceivedDecode = true; });
    await card.getByRole('button', { name: 'Retry image recovery' }).click();
    await expect(page.locator('.result-seed')).toHaveText('Seed 42');
    expect(posts).toBe(1); expect(polls).toBe(1);
    if (kind === 'series') await expect(page.locator('#run-progress')).toContainText('completed · 1 / 1');
  });
}

test('a declared returned image with unavailable local bytes offers retrieval by the accepted ID', async ({ page }) => {
  let pixels = '', posts = 0, polls = 0;
  await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'received-fixture', serverAuth: true } }));
  await page.route('**/api/runpod/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/run')) { posts++; return route.fulfill({ json: { id: 'received', status: 'IN_QUEUE' } }); }
    if (path.includes('/status/')) {
      polls++;
      return route.fulfill({ json: { id: 'received', status: 'COMPLETED', output: {
        images: [{ seed: 42, width: 256, height: 256, mime_type: 'image/png', image_base64: polls === 1 ? 'eA==' : pixels }],
        delivery: { seeds: [{ seed: '42', generated: true, returned: true, recovery_saved: false, reason: 'returned' }] },
      } } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto('/');
  pixels = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
    canvas.getContext('2d')!.fillRect(0, 0, 256, 256);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.locator('#prompt').fill('A cup'); await page.locator('#seed').fill('42');
  await page.locator('#width').fill('256'); await page.locator('#height').fill('256');
  await expect(page.locator('#generate')).toBeEnabled(); await page.locator('#generate').click();
  const card = page.locator('.result-card').filter({ hasText: 'Seed 42' });
  await expect(card).toContainText('received bytes are unavailable locally');
  await card.getByRole('button', { name: 'Retrieve received image' }).click();
  await expect(page.locator('.result-seed')).toHaveText('Seed 42');
  expect(posts).toBe(1); expect(polls).toBe(2);
});
