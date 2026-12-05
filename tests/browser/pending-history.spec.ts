import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

for (const scenario of ['one-current', 'multiple-history', 'mixed-history', 'permanent-expired', 'legacy-history']) {
  test(`received-only recovery stays visible, retains bytes and avoids refetch: ${scenario}`, async ({ page }) => {
    let posts = 0, polls = 0, expired = false;
    let images: { seed: number; width: number; height: number; mime_type: string; image_base64: string }[] = [];
    await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'pending-proof', serverAuth: true } }));
    await page.route('**/api/runpod/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/run')) { posts++; return route.fulfill({ json: { id: 'received', status: 'IN_QUEUE' } }); }
      polls++;
      return expired ? route.fulfill({ status: 404, json: {} }) : route.fulfill({ json: { id: 'received', status: 'COMPLETED', output: { images } } });
    });
    await page.goto('/'); await page.locator('#persist-browser').check();
    await expect(page.locator('#storage-mode-note')).toContainText('Saved in this browser');
    const count = scenario === 'one-current' ? 1 : 2;
    images = await page.evaluate(({ count, mixed }) => {
      const images = [];
      for (let i = 0; i < count; i++) {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
        const ctx = canvas.getContext('2d')!; ctx.fillStyle = i ? 'green' : 'blue'; ctx.fillRect(0, 0, 256, 256);
        images.push({ seed: 42 + i, width: 256, height: 256, mime_type: 'image/png', image_base64: canvas.toDataURL().split(',')[1] });
      }
      const native = window.createImageBitmap;
      let first = mixed;
      (window as any).allowPendingDecode = false; (window as any).pendingAttempts = 0;
      window.createImageBitmap = (async (...args: any[]) => {
        (window as any).pendingAttempts++;
        if (first) { first = false; return Reflect.apply(native, window, args); }
        if (!(window as any).allowPendingDecode) throw new Error('Fixture decoder unavailable');
        return Reflect.apply(native, window, args);
      }) as typeof createImageBitmap;
      return images;
    }, { count, mixed: scenario === 'mixed-history' });
    await page.locator('#prompt').fill('Received image recovery'); await page.locator('#seed').fill('42');
    await page.locator('#width').fill('256'); await page.locator('#height').fill('256');
    await page.locator('#run-options > summary').click(); await page.locator('#image-count').selectOption(String(count));
    await expect(page.locator('#generate')).toBeEnabled(); await page.locator('#generate').click();
    await expect(page.locator('#generation-state')).toHaveText('Received images need decoding');
    await expect(page.locator('#check-generation')).toHaveText('Retry decoding received images');
    await expect(page.locator('#job-status')).not.toContainText('Worker returned an error');
    if (scenario === 'mixed-history') await expect(page.locator('#job-status')).not.toContainText('Returned 1 of 2');
    const ready = page.waitForEvent('download');
    await page.locator('#results').getByRole('button', { name: 'Download received bytes', exact: true }).first().click();
    const file = await ready, seed = Number(/received-(\d+)/.exec(file.suggestedFilename())![1]);
    expect(await readFile((await file.path())!)).toEqual(Buffer.from(images[seed - 42].image_base64, 'base64'));
    if (scenario === 'permanent-expired') {
      const attempts = await page.evaluate(() => (window as any).pendingAttempts);
      await page.locator('#check-generation').click();
      await expect.poll(() => page.evaluate(() => (window as any).pendingAttempts)).toBeGreaterThan(attempts);
      await expect(page.locator('#check-generation')).not.toHaveAttribute('aria-busy', 'true');
      expect(polls).toBe(1); expired = true; await page.reload();
    }
    if (scenario === 'legacy-history') {
      await page.evaluate(async () => {
        const database = await new Promise<IDBDatabase>((resolve, reject) => {
          const opening = indexedDB.open('qwen-image-studio');
          opening.onsuccess = () => resolve(opening.result); opening.onerror = () => reject(opening.error);
        });
        await new Promise<void>((resolve, reject) => {
          const tx = database.transaction('job-summaries', 'readwrite'), store = tx.objectStore('job-summaries');
          const reading = store.get('pending-proof:received');
          reading.onsuccess = () => { const row = reading.result; delete row.pendingCount; delete row.decodePendingCount; store.put(row); };
          tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
        }); database.close();
      });
      expired = true; await page.reload();
    }
    if (scenario !== 'one-current') {
      await page.evaluate(() => {
        const get = IDBObjectStore.prototype.get, getAll = IDBObjectStore.prototype.getAll;
        (window as any).historyFullReads = 0;
        IDBObjectStore.prototype.get = function(...args) {
          if (['jobs', 'job-frames'].includes(this.name)) (window as any).historyFullReads++;
          return Reflect.apply(get, this, args);
        };
        IDBObjectStore.prototype.getAll = function(...args) {
          if (['jobs', 'job-frames'].includes(this.name)) (window as any).historyFullReads++;
          return Reflect.apply(getAll, this, args);
        };
      });
      await page.locator('#history-open').click();
      const row = page.locator('#content-dialog .history-item').filter({ hasText: 'received' });
      await expect(row.getByRole('button', { name: scenario === 'legacy-history' ? 'Check saved results' : 'View results', exact: true })).toBeEnabled();
      if (scenario !== 'legacy-history') await expect(row).toContainText('Received images need decoding');
      expect(await page.evaluate(() => (window as any).historyFullReads)).toBe(0);
      await page.evaluate(() => { (window as any).allowPendingDecode = true; });
      if (scenario === 'legacy-history') {
        await row.getByRole('button', { name: 'Check saved results', exact: true }).click();
        await page.locator('#results').getByRole('button', { name: 'Retry image recovery', exact: true }).first().click();
      } else await row.getByRole('button', { name: 'Retry decoding received images', exact: true }).click();
    } else {
      await page.evaluate(() => { (window as any).allowPendingDecode = true; });
      await page.locator('#check-generation').click();
    }
    await expect(page.locator('#results .result-seed')).toHaveCount(count);
    await expect(page.locator('#check-generation')).toBeHidden();
    expect(posts).toBe(1); expect(polls).toBe(1);
  });
}

test('explicit accepted-ID retrieval can replace unusable captured bytes without another generation', async ({ page }) => {
  let posts = 0, polls = 0, valid = '', damaged = '';
  await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'pending-proof', serverAuth: true } }));
  await page.route('**/api/runpod/**', route => {
    if (route.request().url().endsWith('/run')) { posts++; return route.fulfill({ json: { id: 'repair', status: 'IN_QUEUE' } }); }
    polls++;
    return route.fulfill({ json: { id: 'repair', status: 'COMPLETED', output: { images: [{
      seed: 42, width: 256, height: 256, mime_type: 'image/png', image_base64: polls === 1 ? damaged : valid,
    }] } } });
  });
  await page.goto('/');
  ({ valid, damaged } = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
    canvas.getContext('2d')!.fillRect(0, 0, 256, 256);
    const valid = canvas.toDataURL().split(',')[1], bytes = Uint8Array.from(atob(valid), c => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    for (let at = 8; at + 12 <= bytes.length; at += view.getUint32(at, false) + 12)
      if (String.fromCharCode(...bytes.slice(at + 4, at + 8)) === 'IDAT') { bytes[at + 8] ^= 255; break; }
    return { valid, damaged: btoa(String.fromCharCode(...bytes)) };
  }));
  await page.locator('#prompt').fill('Recover received pixels'); await page.locator('#seed').fill('42');
  await page.locator('#width').fill('256'); await page.locator('#height').fill('256');
  await expect(page.locator('#generate')).toBeEnabled(); await page.locator('#generate').click();
  await expect(page.locator('#generation-state')).toHaveText('Received images need decoding');
  await page.locator('#check-generation').click();
  await expect(page.locator('#check-generation')).not.toHaveAttribute('aria-busy', 'true');
  expect(polls).toBe(1);
  await page.locator('#results').getByRole('button', { name: 'Retrieve accepted job again', exact: true }).click();
  await expect(page.locator('#results .result-seed')).toHaveText('Seed 42');
  expect(posts).toBe(1); expect(polls).toBe(2);
});

test('local decode and missing-sibling retrieval stay separate explicit actions', async ({ page }) => {
  let polls = 0, posts = 0, pixels = '';
  await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'pending-proof', serverAuth: true } }));
  await page.route('**/api/runpod/**', route => {
    if (route.request().url().endsWith('/run')) { posts++; return route.fulfill({ json: { id: 'partial', status: 'IN_QUEUE' } }); }
    polls++;
    return route.fulfill({ json: { id: 'partial', status: 'COMPLETED', output: { images: [42, 43].map(seed => ({
      seed, width: 256, height: 256, mime_type: 'image/png', image_base64: seed === 43 && polls === 1 ? 'eA==' : pixels,
    })) } } });
  });
  await page.goto('/');
  pixels = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
    canvas.getContext('2d')!.fillRect(0, 0, 256, 256);
    const native = window.createImageBitmap; (window as any).allowPendingDecode = false;
    window.createImageBitmap = (async (...args: any[]) => {
      if (!(window as any).allowPendingDecode) throw new Error('Fixture decoder failure');
      return Reflect.apply(native, window, args);
    }) as typeof createImageBitmap;
    return canvas.toDataURL().split(',')[1];
  });
  await page.locator('#prompt').fill('Recover two received images'); await page.locator('#seed').fill('42');
  await page.locator('#width').fill('256'); await page.locator('#height').fill('256');
  await page.locator('#run-options > summary').click(); await page.locator('#image-count').selectOption('2');
  await expect(page.locator('#generate')).toBeEnabled(); await page.locator('#generate').click();
  await expect(page.locator('#check-generation')).toHaveText('Retry decoding received images');
  await page.evaluate(() => { (window as any).allowPendingDecode = true; });
  await page.locator('#check-generation').click();
  await expect(page.locator('#results .result-seed')).toHaveText('Seed 42');
  expect(polls).toBe(1);
  await page.locator('#results').getByRole('button', { name: 'Retrieve received image', exact: true }).click();
  await expect(page.locator('#results .result-seed')).toHaveText(['Seed 42', 'Seed 43']);
  expect(posts).toBe(1); expect(polls).toBe(2);
});
