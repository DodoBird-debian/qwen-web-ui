// Explicit read-only deployment check. Provider calls are blocked; no inference.
// node tests/packaging/live_profile.mjs https://192.168.2.5 ../cycles
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
const [origin, destination] = process.argv.slice(2);
if (!origin || !destination) throw new Error('Supply the deployed origin and an evidence directory.');
const target = new URL(origin);
assert.ok(['http:', 'https:'].includes(target.protocol));
const root = resolve(destination); await mkdir(root, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const evidence = { checked_utc: new Date().toISOString(), origin: target.origin, defaults: {}, overrides: [], routes: [], providerCalls: [] };
async function fresh(model) {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  await page.route('**/api/runpod/**', route => {
    evidence.providerCalls.push({ method: route.request().method(), path: new URL(route.request().url()).pathname });
    return route.abort();
  });
  await page.goto(target.origin);
  await expect(page.locator('#connection-dot')).toHaveClass(/connected/);
  await page.locator('#connection-open').click();
  await page.locator('#endpoint-model').selectOption(model);
  await page.locator('#connection-form button[type=submit]').click();
  await page.locator('.office-tab[data-tab="vram"]').click();
  await expect(page.locator('#gpu-inline-capacity')).toHaveValue('48');
  await expect(page.locator('#gpu-profile-note')).toContainText('AMPERE_48');
  return { context, page };
}
try {
  for (const model of ['base', 'turbo']) {
    const { context, page } = await fresh(model);
    try {
      const response = await context.request.get(target.origin + '/config.json'); assert.equal(response.status(), 200);
      const config = await response.json();
      if (model === 'base') await writeFile(resolve(root, 'fix-ui-live-config-final.json'), JSON.stringify(config, null, 2) + '\n');
      evidence.defaults[model] = { endpoint: await page.locator('#connection-label').textContent(), capacity: 48,
        note: await page.locator('#gpu-profile-note').textContent() };
      await page.locator('#panel-vram').screenshot({ path: resolve(root, `fix-ui-live-${model}.png`) });
      await page.locator('.office-tab[data-tab="projects"]').click();
      await page.locator('#persist-browser').check();
      await expect(page.locator('#storage-mode-note')).toContainText('Saved in this browser');
      await page.locator('.office-tab[data-tab="vram"]').click();
      await page.locator('#gpu-inline-capacity').fill('80');
      await expect(page.locator('#gpu-profile-note')).toContainText('Browser override: 80 GiB');
      await page.reload();
      await page.locator('.office-tab[data-tab="vram"]').click();
      await expect(page.locator('#gpu-inline-capacity')).toHaveValue('80');
      await expect(page.locator('#gpu-profile-note')).toContainText('Endpoint default: 48 GiB');
      evidence.overrides.push({ model, capacity: 80, note: await page.locator('#gpu-profile-note').textContent() });
      await page.locator('#gpu-inline-capacity').fill('48'); await page.reload();
      await page.locator('.office-tab[data-tab="vram"]').click();
      await expect(page.locator('#gpu-inline-capacity')).toHaveValue('48');
    } finally { await context.close(); }
  }
  for (const model of ['base', 'turbo']) for (const fixture of [
    { references: 0, resolution: 512, count: 1, width: 512, route: 'single' },
    { references: 10, resolution: 512, count: 4, width: 1024, route: 'sequential-memory' },
    { references: 4, resolution: 1024, count: 4, width: 1024, route: 'sequential-memory' },
  ]) {
    const { context, page } = await fresh(model);
    try {
      await page.locator('#prompt').fill('Read-only deployed capacity fixture');
      await page.locator('.office-tab[data-tab="generation"]').click();
      await page.locator('#seed').fill('43000');
      await page.locator('#width').fill(String(fixture.width)); await page.locator('#height').fill(String(fixture.width));
      await page.locator('#image-count').selectOption(String(fixture.count));
      await page.locator('.office-tab[data-tab="technicals"]').click();
      await page.locator('#ref-resolution').selectOption(String(fixture.resolution));
      await page.locator('.office-tab[data-tab="vram"]').click();
      if (fixture.references) {
        const png = await page.evaluate(() => {
          const c = document.createElement('canvas'); c.width = c.height = 1024;
          c.getContext('2d').fillRect(0, 0, 1024, 1024); return c.toDataURL().split(',')[1];
        });
        await page.locator('#reference-upload').setInputFiles(Array.from({ length: fixture.references }, (_, i) => ({
          name: `capacity-${i}.png`, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })));
        await expect(page.locator('.reference-card')).toHaveCount(fixture.references);
      }
      await expect(page.locator('.actual-route')).toHaveAttribute('data-route', fixture.route);
      evidence.routes.push({ model, ...fixture, displayed: await page.locator('.actual-route').textContent(),
        caption: await page.locator('.vram-big-num').textContent() });
    } finally { await context.close(); }
  }
  assert.equal(evidence.providerCalls.length, 0, 'This check must never call the provider.');
  await writeFile(resolve(root, 'fix-ui-live-browser.json'), JSON.stringify(evidence, null, 2) + '\n');
  console.log('PASS: deployed Base/Turbo 48 GiB defaults, dated provenance, explicit persisted overrides, six route fixtures; zero provider calls.');
} finally { await browser.close(); }
