import { expect, test, type Page } from '@playwright/test';
import { openTab, setPersistence } from './_ribbon';

async function reopen(page: Page) {
  const panel = page.locator('#saved-series');
  await expect(panel).toBeVisible();
  if (!await panel.evaluate((details: HTMLDetailsElement) => details.open)) await panel.locator('summary').click();
  await panel.getByRole('button', { name: 'Reopen series', exact: true }).click();
}
async function decline(page: Page, button: string) {
  const message = new Promise<string>(resolve => page.once('dialog', async dialog => {
    const text = dialog.message(); await dialog.dismiss(); resolve(text);
  }));
  await page.locator(button).click(); return message;
}
for (const failed of [false, true]) {
  test(`saved-original advisory ${failed ? 'retains an older attempt of the same cell' : 'excludes completed and unrelated comparison cells'} after reload`, async ({ page }) => {
    const inputs: any[] = [], dialogs: string[] = []; let png = '';
    await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'warning-proof', serverAuth: true } }));
    await page.route('**/api/runpod/**', route => {
      if (route.request().url().endsWith('/run')) {
        inputs.push(route.request().postDataJSON().input);
        return route.fulfill({ json: { id: `attempt-${inputs.length}`, status: 'IN_QUEUE' } });
      }
      const id = route.request().url().split('/').pop()!, n = Number(id.split('-')[1]), input = inputs[n - 1];
      if (!input) return route.fulfill({ status: 404, json: {} });
      if (n === 2 && failed) return route.fulfill({ json: { id, status: 'FAILED', error: 'Fixture failure' } });
      const partial = n === 1 || n === 3;
      const seeds = Array.from({ length: input.num_images }, (_, i) => String(Number(input.seed) + i));
      return route.fulfill({ json: { id, status: 'COMPLETED', output: {
        images: (partial ? seeds.slice(0, 1) : seeds).map(seed => ({ seed: Number(seed), width: 256, height: 256,
          mime_type: 'image/png', image_base64: png })),
        ...(partial && { delivery: { requested_images: seeds.length, returned_images: 1, partial: true, warnings: ['Fixture partial'],
          seeds: seeds.map((seed, i) => ({ seed, generated: !i || n === 1, returned: !i, recovery_saved: !i || n === 1,
            reason: !i ? 'returned' : n === 1 ? 'encoding_failed' : 'not_generated' })) } }),
      } } });
    });
    await page.goto('/'); await setPersistence(page, true);
    await expect(page.locator('#storage-mode-note')).toContainText('Saved in this browser');
    png = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = c.height = 256;
      c.getContext('2d')!.fillRect(0, 0, 256, 256); return c.toDataURL().split(',')[1];
    });
    await openTab(page, 'generation');
    await page.locator('#prompt').fill('Saved original comparison'); await page.locator('#seed').fill('42');
    await page.locator('#width').fill('256'); await page.locator('#height').fill('256');
    await openTab(page, 'grid'); await page.locator('#run-kind').selectOption('grid');
    await page.locator('#grid-x').selectOption('seed'); await page.locator('#grid-x-values').fill('42,43');
    await page.locator('#grid-y').selectOption('cfg'); await page.locator('#grid-y-values').fill('1,2,3');
    await page.locator('#grid-batch').selectOption('4'); await page.locator('#generate').click();
    await expect(page.locator('#run-progress')).toContainText('1 / 6');
    const first = await decline(page, '#series-continue');
    expect(first).toContain('original job attempt-1'); expect(first).toContain('CFG 1'); expect(first).toContain('seed 43');
    expect(inputs).toHaveLength(1);
    const accept = async (dialog: any) => { dialogs.push(dialog.message()); await dialog.accept(); };
    page.on('dialog', accept); await page.locator('#series-continue').click();
    await expect(page.locator('#run-progress')).toContainText(failed ? 'failed · 1 / 6' : 'stopped · 3 / 6');
    page.off('dialog', accept);
    expect(dialogs).toHaveLength(2); expect(dialogs[1]).toContain('new RunPod job');
    expect(inputs).toHaveLength(failed ? 2 : 3);
    await page.reload(); await reopen(page);
    const next = await decline(page, failed ? '#series-retry' : '#series-continue');
    if (failed) { expect(next).toContain('original job attempt-1'); expect(next).toContain('CFG 1'); }
    else { expect(next).toContain('new RunPod job'); expect(next).not.toContain('saved originals'); }
    expect(inputs).toHaveLength(failed ? 2 : 3);
    const original = await page.evaluate(async () => {
      const path = '/src/storage/db.ts', db = await import(path);
      return (await db.getJob('warning-proof:attempt-1')).deliverySeeds;
    });
    expect(original[1]).toMatchObject({ seed: '43', generated: true, returned: false, recovery_saved: true });
  });
}
