import { expect, test, type Page } from '@playwright/test';
import defaults from '../../public/config.json' with { type: 'json' };
import { openTab, setPersistence } from './_ribbon';

async function setup(page: Page) {
  const calls: string[] = [];
  await page.route('**/config.json', route => route.fulfill({ json: {
    ...defaults, endpointId: 'base-profile', serverAuth: true, gpuGiB: 96,
    models: { turbo: { ...defaults.models.turbo, serverAuth: true } },
  } }));
  await page.route('**/api/runpod/**', route => { calls.push(route.request().url()); return route.abort(); });
  await page.goto('/');
  await expect(page.locator('#connection-dot')).toHaveClass(/connected/);
  return calls;
}

async function turbo(page: Page) {
  await page.locator('#connection-open').click();
  await page.locator('#endpoint-model').selectOption('turbo');
  await page.locator('#connection-form button[type=submit]').click();
}

test('Turbo uses its dated 48 GiB profile while Base and custom endpoints stay independent', async ({ page }) => {
  const calls = await setup(page);
  await openTab(page, 'vram');
  await expect(page.locator('#gpu-inline-capacity')).toHaveValue('48');
  await expect(page.locator('#gpu-profile-note')).toContainText('AMPERE_48');
  await expect(page.locator('#gpu-profile-note')).toContainText('2026-12-01');
  await page.locator('#connection-open').click();
  await page.locator('#endpoint-model').selectOption('base');
  await page.locator('#connection-form button[type=submit]').click();
  await expect(page.locator('#gpu-inline-capacity')).toHaveValue('96');
  await page.locator('#connection-open').click();
  await page.locator('#endpoint-id').fill('custom-profile');
  await page.locator('#api-key').fill('fixture');
  await page.locator('#connection-form button[type=submit]').click();
  await expect(page.locator('#gpu-profile-note')).toContainText('Unverified fallback');
  await expect(page.locator('#gpu-profile-note')).not.toContainText('AMPERE_48');
  expect(calls).toEqual([]);
});

test('saved browser capacity is visible as an override after reload beside the corrected default', async ({ page }) => {
  const calls = await setup(page); await turbo(page);
  await setPersistence(page, true);
  await expect(page.locator('#storage-mode-note')).toContainText('Saved in this browser');
  await openTab(page, 'vram');
  await page.locator('#gpu-inline-capacity').fill('80');
  await expect(page.locator('#gpu-profile-note')).toContainText('Browser override: 80 GiB');
  await page.reload();
  await openTab(page, 'vram');
  await expect(page.locator('#gpu-inline-capacity')).toHaveValue('80');
  await expect(page.locator('#gpu-profile-note')).toContainText('Browser override: 80 GiB');
  await expect(page.locator('#gpu-profile-note')).toContainText('Endpoint default: 48 GiB');
  expect(calls).toEqual([]);
});

test('built Base default uses its own verified 48 GiB pool and visibly preserves a saved override', async ({ page }) => {
  const calls: string[] = [];
  await page.route('**/config.json', route => route.fulfill({ json: { ...defaults,
    endpointId: defaults.models.base.endpointId, serverAuth: true,
    models: { base: { ...defaults.models.base, serverAuth: true }, turbo: defaults.models.turbo } } }));
  await page.route('**/api/runpod/**', route => { calls.push(route.request().url()); return route.abort(); });
  await page.goto('/');
  await openTab(page, 'vram');
  await expect(page.locator('#gpu-inline-capacity')).toHaveValue('48');
  await expect(page.locator('#gpu-profile-note')).toContainText(defaults.models.base.profileCheckedAt);
  await expect(page.locator('#gpu-profile-note')).toContainText('AMPERE_48');
  await setPersistence(page, true);
  await expect(page.locator('#storage-mode-note')).toContainText('Saved in this browser');
  await openTab(page, 'vram');
  await page.locator('#gpu-inline-capacity').fill('80');
  await expect(page.locator('#gpu-profile-note')).toContainText('Browser override: 80 GiB');
  await page.reload();
  await openTab(page, 'vram');
  await expect(page.locator('#gpu-inline-capacity')).toHaveValue('80');
  await expect(page.locator('#gpu-profile-note')).toContainText('Endpoint default: 48 GiB');
  expect(calls).toEqual([]);
});
