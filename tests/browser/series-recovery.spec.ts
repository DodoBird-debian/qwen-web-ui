import { expect, test, type Page } from '@playwright/test';
import { setPersistence } from './_ribbon';

async function configure(page: Page, requests: string[]) {
  await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'series-proof', serverAuth: true } }));
  await page.route('**/api/runpod/**', route => { requests.push(route.request().method()); return route.fulfill({ status: 404, json: {} }); });
  await page.goto('/');
  await expect(page.locator('#connection-dot')).toHaveClass(/connected/);
}

async function fixture(page: Page, stale: string, full: boolean, grid = false) {
  await setPersistence(page, true);
  await expect(page.locator('#storage-mode-note')).toContainText('Saved in this browser');
  return page.evaluate(async ({ stale, full, grid }) => {
    const planPath = '/src/generation/plan.ts', runnerPath = '/src/generation/runner.ts',
      statePath = '/src/generation/series-checkpoint.ts', dbPath = '/src/storage/db.ts', contractPath = '/src/api/contract.ts';
    const { planSeries, planGrid } = await import(planPath), { SeriesRunner } = await import(runnerPath),
      { SeriesCheckpoint } = await import(statePath), db = await import(dbPath), { DEFAULTS } = await import(contractPath);
    const input = { ...DEFAULTS, prompt: 'Saved series proof', seed: '42', width: 256, height: 256 };
    const plan = grid ? planGrid(input, 'cfg', '1,2', 'none', '', '', 1) : planSeries(input, 2, 2);
    const frames = [];
    for (const [index, color] of ['red', 'blue'].entries()) {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      const ctx = canvas.getContext('2d')!; ctx.fillStyle = color; ctx.fillRect(0, 0, 256, 256);
      frames.push({ id: `frame-${index}`, seed: grid ? '42' : String(42 + index), width: 256, height: 256, mime: 'image/png',
        blob: await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!))),
        base64: canvas.toDataURL().split(',')[1] });
    }
    const clean = ({ base64, ...frame }: any) => frame;
    const first = { id: 'series-proof:accepted', endpoint: 'series-proof', runpodId: 'accepted', model: 'base', created: 1,
      status: 'COMPLETED', remoteStatus: 'COMPLETED', input: plan.requests[0].prepared.input,
      returnedSeeds: ['42'], results: [clean(frames[0])] };
    await db.put('jobs', first);
    const runner = new SeriesRunner(plan, async () => { throw new Error('Fixture must not submit'); }, () => {});
    runner.started = 1; runner.state = stale === 'failed' ? 'failed' : 'stopped'; runner.jobs.push(first);
    runner.cells.set(plan.cells[0].id, { job: first, result: first.results[0], status: 'completed' });
    let second = first;
    if (grid) {
      second = { ...first, id: 'series-proof:wrong-cfg', runpodId: 'wrong-cfg', input: { ...plan.requests[1].prepared.input, true_cfg_scale: 3 },
        results: [clean(frames[1])] };
      await db.put('jobs', second);
      runner.jobs.push(second);
    }
    runner.cells.set(plan.cells[1].id, { job: second, status: stale });
    const journal = new SeriesCheckpoint('series-proof-fixture', 'series-proof', 'base', undefined);
    await journal.save(runner);
    if (full && !grid) await db.put('jobs', { ...first, returnedSeeds: ['42', '43'], results: frames.map(clean) });
    return frames[1].base64;
  }, { stale, full, grid });
}

async function reopen(page: Page) {
  const panel = page.locator('#saved-series');
  await expect(panel).toBeVisible();
  if (!await panel.evaluate((details: HTMLDetailsElement) => details.open)) await panel.locator('summary').click();
  await panel.getByRole('button', { name: 'Reopen series', exact: true }).click();
}

async function statuses(page: Page) {
  return page.evaluate(async () => {
    const path = '/src/storage/db.ts', { readCheckpoint } = await import(path);
    const checkpoint = await readCheckpoint('series-state:series-proof-fixture');
    return Object.values(checkpoint.value.cells).map((cell: any) => cell.status);
  });
}

async function recoverInOtherTab(page: Page, base64: string) {
  await page.evaluate(async base64 => {
    const path = '/src/storage/db.ts', db = await import(path);
    await db.setPersistence(true);
    const job = await db.getJob('series-proof:accepted');
    const blob = new Blob([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], { type: 'image/png' });
    await db.put('jobs', { ...job, returnedSeeds: ['42', '43'], results: [...job.results,
      { id: 'recovered-43', seed: '43', width: 256, height: 256, mime: 'image/png', blob }] });
  }, base64);
}

for (const stale of ['omitted', 'failed']) {
  test(`reopens a stale ${stale} checkpoint as complete when newer image bytes are saved`, async ({ page }) => {
    const requests: string[] = []; await configure(page, requests); await fixture(page, stale, true);
    await page.reload(); await reopen(page);
    await expect(page.locator('#run-progress')).toContainText('completed · 2 / 2');
    await expect.poll(() => statuses(page)).toEqual(['completed', 'completed']);
    await expect(page.locator('#series-continue')).toBeHidden(); await expect(page.locator('#series-retry')).toBeHidden();
    expect(requests).toEqual([]);
  });
}

test('a same-seed image from another CFG request is unavailable instead of satisfying the grid cell', async ({ page }) => {
  const requests: string[] = []; await configure(page, requests); await fixture(page, 'omitted', true, true);
  await page.reload(); await reopen(page);
  await expect(page.locator('#run-progress')).toContainText('1 / 2');
  await expect(page.locator('#results')).toContainText('different request');
  await expect.poll(() => statuses(page)).toEqual(['completed', 'unavailable']);
  expect(requests).toEqual([]);
});

test('declared returned output with missing local bytes blocks regeneration', async ({ page }) => {
  const requests: string[] = []; await configure(page, requests); await fixture(page, 'omitted', false);
  await page.evaluate(async () => {
    const path = '/src/storage/db.ts', db = await import(path);
    const job = await db.getJob('series-proof:accepted');
    await db.put('jobs', { ...job, returnedSeeds: ['42', '43'] });
  });
  await page.reload(); await reopen(page);
  await expect.poll(() => statuses(page)).toEqual(['completed', 'unavailable']);
  await expect(page.locator('#series-continue')).toBeHidden();
  expect(requests).toEqual([]);
});

for (const moment of ['before-continue', 'after-checkpoint', 'after-guard', 'stop-after-guard']) {
  const title = moment === 'stop-after-guard' ? 'stopping during the final submission guard wait sends no POST'
    : `another tab recovers the omitted image ${moment} and no new POST occurs`;
  test(title, async ({ page, context }) => {
    const requests: string[] = []; await configure(page, requests); const blue = await fixture(page, 'omitted', false);
    await page.reload(); await reopen(page);
    await expect(page.locator('#series-continue')).toBeEnabled();
    const other = await context.newPage();
    try {
      await configure(other, requests);
      if (moment === 'after-checkpoint') {
        await page.evaluate(async () => {
          const path = '/src/generation/series-checkpoint.ts', { SeriesCheckpoint } = await import(path);
          const original = SeriesCheckpoint.prototype.save; let armed = true, release!: () => void;
          const gate = new Promise<void>(resolve => { release = resolve; });
          (window as any).checkpointRecoveryGate = false;
          SeriesCheckpoint.prototype.save = async function(runner: any) {
            const pause = armed && runner.active && [...runner.cells.values()].some((cell: any) => cell.status === 'running' && !cell.job);
            if (pause) armed = false;
            await original.call(this, runner);
            if (pause) { (window as any).checkpointRecoveryGate = true; await gate; }
          };
          (window as any).releaseCheckpointRecovery = () => { SeriesCheckpoint.prototype.save = original; release(); };
        });
        page.once('dialog', dialog => dialog.accept());
        await page.locator('#series-continue').click();
        await page.waitForFunction(() => (window as any).checkpointRecoveryGate);
        await recoverInOtherTab(other, blue);
        await page.evaluate(() => (window as any).releaseCheckpointRecovery());
      } else if (moment === 'after-guard' || moment === 'stop-after-guard') {
        await page.evaluate(async () => {
          const path = '/src/generation/submission-guard.ts', { SubmissionGuard } = await import(path);
          const original = SubmissionGuard.prototype.beginSubmission;
          let release!: () => void;
          const gate = new Promise<void>(resolve => { release = resolve; });
          (window as any).submissionRecoveryGate = false;
          SubmissionGuard.prototype.beginSubmission = async function(endpoint: string, seriesId?: string) {
            await original.call(this, endpoint, seriesId);
            if (seriesId) { (window as any).submissionRecoveryGate = true; await gate; }
          };
          (window as any).releaseSubmissionRecovery = () => { SubmissionGuard.prototype.beginSubmission = original; release(); };
        });
        page.once('dialog', dialog => dialog.accept());
        await page.locator('#series-continue').click();
        await page.waitForFunction(() => (window as any).submissionRecoveryGate);
        if (moment === 'stop-after-guard') await page.locator('#series-stop').click();
        else await recoverInOtherTab(other, blue);
        await page.evaluate(() => (window as any).releaseSubmissionRecovery());
      } else {
        await recoverInOtherTab(other, blue);
        page.on('dialog', dialog => dialog.dismiss());
        await page.locator('#series-continue').click();
      }
      const stopped = moment === 'stop-after-guard';
      await expect(page.locator('#run-progress')).toContainText(stopped ? 'stopped · 1 / 2' : 'completed · 2 / 2');
      await expect.poll(() => statuses(page)).toEqual(['completed', stopped ? 'omitted' : 'completed']);
      expect(await page.evaluate(() => sessionStorage.getItem('qwen-pending-submission'))).toBeNull();
      expect(requests).toEqual([]);
    } finally { await other.close(); }
  });
}

test('checkpoint write failure restores unsent cells and sends no paid request', async ({ page }) => {
  const requests: string[] = []; await configure(page, requests); await fixture(page, 'omitted', false);
  await page.reload(); await reopen(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, ...rest) {
      if (this.name === 'checkpoints' && value?.value?.cells &&
          Object.values(value.value.cells).some((cell: any) => cell.status === 'running' && !cell.job))
        throw new DOMException('Fixture checkpoint write failed', 'QuotaExceededError');
      return put.call(this, value, ...rest);
    };
    (window as any).restoreCheckpointPut = () => { IDBObjectStore.prototype.put = put; };
  });
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#series-continue').click();
  await expect(page.locator('#run-progress')).toContainText('stopped · 1 / 2');
  await expect(page.locator('#run-message')).toContainText('Fixture checkpoint write failed');
  expect(requests).toEqual([]);
  await page.evaluate(() => (window as any).restoreCheckpointPut());
  expect(await statuses(page)).toEqual(['completed', 'omitted']);
});
