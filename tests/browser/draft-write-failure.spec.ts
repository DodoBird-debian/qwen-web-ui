import { expect, test, type Page } from '@playwright/test';
async function initialize(page: Page) {
  await page.route('**/__draft-fixture', r => r.fulfill({ contentType: 'text/html', body:
    '<!doctype html><textarea id="draft-text"></textarea><div id="draft-proof"></div><div id="toast"></div>' }));
  await page.goto('/__draft-fixture'); await bind(page);
}
async function bind(page: Page) {
  await page.evaluate(async () => {
    const facade = '/src/storage/db.ts', diskPath = '/src/storage/indexeddb.ts', controller = '/src/components/draft-recovery.ts';
    const w = window as any; w.api = await import(facade); w.disk = await import(diskPath);
    await w.api.setPersistence(true);
    const area = document.querySelector('#draft-text') as HTMLTextAreaElement;
    w.captures = []; w.abortCount = 0;
    w.drafts = (await import(controller)).bindDraftRecovery(document.querySelector('#draft-proof'), {
      signature: () => area.value,
      capture: async () => {
        const text = area.value; w.captures.push(text);
        if (w.captureGate) await w.captureGate;
        if (w.failCapture === text) throw new Error('Fixture capture failure');
        return { text };
      },
      restore: async (draft: any) => { area.value = draft.text; area.dispatchEvent(new Event('input', { bubbles: true })); },
    });
    area.addEventListener('input', () => w.drafts.queue()); await w.drafts.sync();
  });
}
async function saved(page: Page, text: string | null) {
  await expect.poll(() => page.evaluate(async () => (await (window as any).disk.readCheckpoint('editor-draft'))?.value.text ?? null)).toBe(text);
}
async function baseline(page: Page) {
  await initialize(page); await page.locator('#draft-text').fill('Baseline saved'); await saved(page, 'Baseline saved');
}
async function holdWrite(page: Page, external = false) {
  await page.evaluate(async external => {
    const w = window as any;
    const c = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('qwen-image-studio'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
    });
    const tx = c.transaction('checkpoints', 'readwrite'); let holding = true;
    const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
    const pump = () => { const r = tx.objectStore('checkpoints').count(); r.onsuccess = () => { if (holding) pump(); }; }; pump();
    w.releaseGate = async () => { holding = false; await done; c.close(); };
    if (external) c.transaction('checkpoints', 'readwrite').objectStore('checkpoints')
      .put({ revision: 'other-tab', value: { text: 'Other tab draft' } }, 'editor-draft');
    const original = IDBDatabase.prototype.transaction;
    w.writeQueued = false;
    IDBDatabase.prototype.transaction = function(this: IDBDatabase, stores: any, mode?: any, options?: any) {
      if (stores === 'checkpoints' && mode === 'readwrite') w.writeQueued = true;
      return original.call(this, stores, mode, options);
    } as any;
    w.restoreTransaction = () => { IDBDatabase.prototype.transaction = original; };
  }, external);
  await page.locator('#draft-text').fill('Draft A');
  await page.waitForFunction(() => (window as any).writeQueued);
}
async function release(page: Page, failures: string[] = []) {
  await page.evaluate(async failures => {
    const w = window as any, original = IDBObjectStore.prototype.put;
    if (failures.length) IDBObjectStore.prototype.put = function(value, ...rest) {
      const r = original.call(this, value, ...rest);
      if (this.name === 'checkpoints' && failures.includes(value?.value?.text)) { w.abortCount++; this.transaction.abort(); }
      return r;
    };
    w.restorePut = () => { IDBObjectStore.prototype.put = original; };
    w.restoreTransaction(); await w.releaseGate();
  }, failures);
}
async function restoreAfterReload(page: Page, expected: string) {
  await page.reload(); await bind(page);
  await page.getByRole('button', { name: 'Restore draft', exact: true }).click();
  await expect(page.locator('#draft-text')).toHaveValue(expected);
}
for (const abort of [false, true]) {
  test(`newer edit is saved and restored when the older native transaction ${abort ? 'aborts' : 'commits'}`, async ({ page }) => {
    await baseline(page); await holdWrite(page); await page.locator('#draft-text').fill('Draft B');
    await release(page, abort ? ['Draft A'] : []); await saved(page, 'Draft B');
    expect(await page.evaluate(() => (window as any).captures)).toEqual(['Baseline saved', 'Draft A', 'Draft B']);
    expect(await page.evaluate(() => (window as any).abortCount)).toBe(abort ? 1 : 0);
    await restoreAfterReload(page, 'Draft B');
  });
}
test('unchanged failing draft does not hot-loop and offers an explicit retry', async ({ page }) => {
  await baseline(page); await holdWrite(page); await release(page, ['Draft A']);
  const retry = page.getByRole('button', { name: 'Retry saving draft', exact: true }); await expect(retry).toBeEnabled();
  await page.waitForTimeout(1200);
  expect(await page.evaluate(() => (window as any).captures)).toEqual(['Baseline saved', 'Draft A']);
  await saved(page, 'Baseline saved'); await page.evaluate(() => (window as any).restorePut());
  await retry.click(); await saved(page, 'Draft A'); await expect(retry).toBeHidden();
  await restoreAfterReload(page, 'Draft A');
});
test('repeated failures attempt newer work once and retain the durable baseline', async ({ page }) => {
  await baseline(page); await holdWrite(page); await page.locator('#draft-text').fill('Draft B');
  await release(page, ['Draft A', 'Draft B']);
  await expect.poll(() => page.evaluate(() => (window as any).abortCount)).toBe(2);
  await page.waitForTimeout(1200);
  expect(await page.evaluate(() => (window as any).captures)).toEqual(['Baseline saved', 'Draft A', 'Draft B']);
  await saved(page, 'Baseline saved'); await expect(page.locator('#draft-text')).toHaveValue('Draft B');
  await expect(page.getByRole('button', { name: 'Retry saving draft', exact: true })).toBeEnabled();
});
test('reverting to the durable clean draft does not schedule another save after failure', async ({ page }) => {
  await baseline(page); await holdWrite(page); await page.locator('#draft-text').fill('Baseline saved');
  await release(page, ['Draft A']); await expect(page.locator('#toast')).toContainText('could not be saved');
  await page.waitForTimeout(900);
  expect(await page.evaluate(() => (window as any).captures)).toEqual(['Baseline saved', 'Draft A']);
  await expect(page.locator('#draft-proof')).toBeHidden(); await saved(page, 'Baseline saved');
});
for (const fail of [false, true]) {
  test(`latest of several edits survives an older ${fail ? 'failed' : 'superseded'} capture`, async ({ page }) => {
    await baseline(page); await page.evaluate(fail => {
      const w = window as any; w.captureGate = new Promise(resolve => { w.finishCapture = resolve; });
      if (fail) w.failCapture = 'Draft A';
    }, fail);
    await page.locator('#draft-text').fill('Draft A');
    await expect.poll(() => page.evaluate(() => (window as any).captures.length)).toBe(2);
    await page.locator('#draft-text').fill('Draft B'); await page.locator('#draft-text').fill('Draft C');
    await page.evaluate(() => { const w = window as any; w.finishCapture(); w.captureGate = undefined; });
    await saved(page, 'Draft C'); await restoreAfterReload(page, 'Draft C');
  });
}
test('another tab checkpoint wins CAS and is offered instead of overwritten', async ({ page }) => {
  await baseline(page); await holdWrite(page, true); await page.locator('#draft-text').fill('Draft B'); await release(page);
  await expect(page.getByRole('button', { name: 'Restore draft', exact: true })).toBeVisible();
  await saved(page, 'Other tab draft'); await page.waitForTimeout(900); await saved(page, 'Other tab draft');
  await restoreAfterReload(page, 'Other tab draft');
});
test('submission during an in-flight older write clears the checkpoint without resurrecting it', async ({ page }) => {
  await baseline(page); await holdWrite(page); await page.locator('#draft-text').fill('Draft B');
  await page.evaluate(() => { const w = window as any; w.submitted = w.drafts.submitted('Draft B'); });
  await release(page); await page.evaluate(async () => { await (window as any).submitted; });
  await saved(page, null); await page.waitForTimeout(900); await saved(page, null);
  await page.reload(); await bind(page); await expect(page.locator('#draft-proof')).toBeHidden();
});
test('storage mode changes during a pending write do not strand newer text', async ({ page }) => {
  await baseline(page); await holdWrite(page); await page.locator('#draft-text').fill('Draft B');
  await page.evaluate(async () => {
    const w = window as any; await w.api.setPersistence(false); w.syncing = w.drafts.sync();
  });
  await release(page); await page.evaluate(async () => {
    const w = window as any; await w.syncing; await w.api.setPersistence(true); await w.drafts.sync();
  });
  await saved(page, 'Draft B'); await restoreAfterReload(page, 'Draft B');
});
