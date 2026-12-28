import { expect, test } from '@playwright/test';
import { openTab, setPersistence } from './_ribbon';

for (const kind of ['single', 'series']) {
  test(`damaged original metadata preserves healthy ${kind} output and blocks paid continuation`, async ({ page }) => {
    let posts = 0, polls = 0, png = '';
    await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'damaged-proof', serverAuth: true } }));
    await page.route('**/api/runpod/**', route => {
      if (route.request().url().endsWith('/run')) { posts++; return route.fulfill({ json: { id: 'accepted', status: 'IN_QUEUE' } }); }
      polls++;
      return route.fulfill({ json: { id: 'accepted', status: 'COMPLETED', output: {
        images: [{ seed: 42, width: 256, height: 256, mime_type: 'image/png', image_base64: png }],
        delivery: { requested_images: 2, returned_images: 1, partial: true,
          warnings: ['Saved original seed 43 is unavailable. No inference was retried.'],
          recovery_errors: [{ seed: '43', reason: 'missing' }],
          seeds: [{ seed: '42', generated: true, returned: true, recovery_saved: true, reason: 'returned' },
            { seed: '43', generated: true, returned: false, recovery_saved: false, reason: 'recovery_unavailable' }],
        },
      } } });
    });
    await page.goto('/'); await setPersistence(page, true);
    await expect(page.locator('#storage-mode-note')).toContainText('Saved in this browser');
    png = await page.evaluate(() => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      canvas.getContext('2d')!.fillRect(0, 0, 256, 256); return canvas.toDataURL().split(',')[1];
    });
    await openTab(page, 'generation');
    await page.locator('#prompt').fill('Original recovery fixture'); await page.locator('#seed').fill('42');
    await page.locator('#width').fill('256'); await page.locator('#height').fill('256');
    if (kind === 'series') {
      await openTab(page, 'grid');
      await page.locator('#run-kind').selectOption('series');
      await openTab(page, 'generation');
      await page.locator('#series-total').fill('4'); await page.locator('#series-batch').selectOption('2');
    } else await page.locator('#image-count').selectOption('2');
    await expect(page.locator('#generate')).toBeEnabled(); await page.locator('#generate').click();
    await expect(page.locator('#results .result-seed')).toHaveText('Seed 42');
    const bad = page.locator('#results .result-card').filter({ hasText: 'Seed 43' });
    await expect(bad).toContainText('saved original is unavailable');
    await expect(bad).not.toContainText('was not generated');
    await expect(page.locator('.response-recovery')).toHaveCount(0); // Valid partial delivery, not a protocol conflict.
    if (kind === 'series') {
      await expect(page.locator('#run-progress')).toContainText('stopped · 1 / 4');
      await expect(page.locator('#series-continue')).toBeDisabled();
      await expect(page.locator('#series-retry')).toBeHidden();
    }
    await bad.getByRole('button', { name: 'Check original job after repair', exact: true }).click();
    await expect(bad.getByRole('button', { name: 'Check original job after repair', exact: true })).not.toHaveAttribute('aria-busy', 'true');
    await expect.poll(() => polls).toBe(2); expect(posts).toBe(1);
    const saved = await page.evaluate(async () => {
      const path = '/src/storage/db.ts', db = await import(path), job = await db.getJob('damaged-proof:accepted');
      return { seeds: job.results.map((image: any) => image.seed), error: job.protocolError,
        damage: job.deliverySeeds.find((row: any) => row.seed === '43') };
    });
    expect(saved).toMatchObject({ seeds: ['42'], damage: { generated: true, returned: false, recovery_saved: false, reason: 'recovery_unavailable' } });
    expect(saved.error).toBeUndefined();
  });
}
