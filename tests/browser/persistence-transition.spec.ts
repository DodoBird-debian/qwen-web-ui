import { expect, test, type Page } from '@playwright/test';
async function initialize(page: Page) {
  await page.route('**/__storage-fixture', r => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Storage fixture</title>' }));
  await page.goto('/__storage-fixture');
  await page.evaluate(async () => {
    const facade = '/src/storage/db.ts', diskPath = '/src/storage/indexeddb.ts', defaults = '/src/api/contract.ts';
    const w = window as any; w.api = await import(facade); w.disk = await import(diskPath);
    await w.disk.jobSummaries();
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
    canvas.getContext('2d')!.fillRect(0, 0, 256, 256);
    w.frame = { seed: '42', width: 256, height: 256, mime: 'image/png',
      blob: await new Promise(resolve => canvas.toBlob(resolve)) };
    w.base = { id: 'fixture:existing', endpoint: 'fixture', runpodId: 'existing', created: 1, status: 'IN_PROGRESS',
      input: { ...(await import(defaults)).DEFAULTS, prompt: 'Migration fixture', seed: '42', width: 256, height: 256 } };
    await w.api.put('jobs', w.base);
  });
}
async function gate(page: Page, store = 'jobs') {
  await page.evaluate(async store => {
    const w = window as any;
    const connection = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('qwen-image-studio'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
    });
    const tx = connection.transaction(store, 'readwrite'); let holding = true;
    const done = new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); });
    const pump = () => { const r = tx.objectStore(store).count(); r.onsuccess = () => { if (holding) pump(); }; }; pump();
    w.releaseGate = async () => { holding = false; await done; connection.close(); };
    const original = IDBDatabase.prototype.transaction;
    w.migrationQueued = false;
    IDBDatabase.prototype.transaction = function(this: IDBDatabase, stores: any, mode?: any, options?: any) {
      if ((Array.isArray(stores) ? stores : [stores]).includes(store)) w.migrationQueued = true;
      return original.call(this, stores, mode, options);
    } as any;
    w.restoreTransaction = () => { IDBDatabase.prototype.transaction = original; };
    w.enable = w.api.setPersistence(true).then(() => 'ok', (error: Error) => error.message);
  }, store);
  await page.waitForFunction(() => (window as any).migrationQueued);
}
async function diskState(page: Page, id: string) {
  return page.evaluate(async id => {
    const path = '/src/storage/indexeddb.ts', disk = await import(path), job = await disk.get('jobs', id);
    const frames = async (rows: any[] = []) => Promise.all(rows.map(async row => ({ seed: row.seed,
      hash: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await row.blob.arrayBuffer()))).join(',') })));
    return job && { status: job.status, results: await frames(job.results), pending: await frames(job.pendingResults) };
  }, id);
}
for (const kind of ['before', 'completed', 'pending', 'new']) {
  test(`persistence transition commits ${kind} received images before save promises resolve and survives reload`, async ({ page }) => {
    await initialize(page);
    if (kind === 'before') await page.evaluate(async () => {
      const w = window as any; await w.api.put('jobs', { ...w.base, status: 'COMPLETED', results: [w.frame] });
    });
    await gate(page);
    const id = kind === 'new' ? 'fixture:new' : 'fixture:existing';
    const early = await page.evaluate(({ kind, id }) => {
      const w = window as any; w.saved = false;
      const value = { ...w.base, id, runpodId: id.split(':')[1], status: kind === 'pending' ? 'WORKER_ERROR' : 'COMPLETED',
        [kind === 'pending' ? 'pendingResults' : 'results']: [w.frame] };
      w.save = w.api.put('jobs', value).then(() => { w.saved = true; return 'ok'; });
      return { enabled: w.api.persistenceEnabled(), saved: w.saved };
    }, { kind, id });
    expect(early).toEqual({ enabled: false, saved: false });
    await page.evaluate(async () => {
      const w = window as any; w.restoreTransaction(); await w.releaseGate(); await w.enable; await w.save;
    });
    const before = await diskState(page, id);
    expect(before).toMatchObject({ status: kind === 'pending' ? 'WORKER_ERROR' : 'COMPLETED' });
    expect(kind === 'pending' ? before.pending : before.results).toHaveLength(1);
    await page.reload(); expect(await diskState(page, id)).toEqual(before);
  });
}
test('several writes, new IDs, projects and deletes retain their invocation order through enable/disable', async ({ page }) => {
  await initialize(page); await gate(page);
  await page.evaluate(() => {
    const w = window as any;
    w.operations = [
      w.api.put('jobs', { ...w.base, status: 'COMPLETED', results: [w.frame] }),
      w.api.put('jobs', { ...w.base, status: 'COMPLETED', results: [{ ...w.frame, seed: '43' }] }),
      w.api.put('projects', { id: 'project', created: 1, title: 'older' }),
      w.api.put('projects', { id: 'project', created: 2, title: 'latest' }),
      w.api.put('jobs', { ...w.base, id: 'fixture:deleted', runpodId: 'deleted' }),
      w.api.remove('jobs', 'fixture:deleted'),
      w.api.setPersistence(false),
      w.api.put('jobs', { ...w.base, id: 'fixture:session', runpodId: 'session', results: [w.frame] }),
    ];
  });
  const summary = await page.evaluate(async () => {
    const w = window as any; w.restoreTransaction(); await w.releaseGate(); await Promise.all([w.enable, ...w.operations]);
    return { enabled: w.api.persistenceEnabled(), project: await w.disk.get('projects', 'project'),
      deleted: await w.disk.get('jobs', 'fixture:deleted'), session: await w.disk.get('jobs', 'fixture:session') };
  });
  expect(summary).toMatchObject({ enabled: false, project: { title: 'latest' } });
  expect(summary.deleted).toBeUndefined(); expect(summary.session).toBeUndefined();
  expect((await diskState(page, 'fixture:existing')).results.map((r: any) => r.seed)).toEqual(['42', '43']);
  await page.evaluate(async () => { const w = window as any; await w.api.setPersistence(true); });
  expect((await diskState(page, 'fixture:session')).results).toHaveLength(1);
});
for (const failure of ['abort', 'quota']) test(`a ${failure} migration failure retains concurrent newest bytes and rejects their durable saves, then retry succeeds`, async ({ page }) => {
  await initialize(page); await gate(page);
  await page.evaluate(failure => {
    const w = window as any; const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, ...rest) {
      const request = original.call(this, value, ...rest);
      if (this.name === 'jobs') {
        IDBObjectStore.prototype.put = original;
        if (failure === 'quota') throw new DOMException('Fixture quota exceeded', 'QuotaExceededError');
        this.transaction.abort();
      }
      return request;
    };
    w.save = w.api.put('jobs', { ...w.base, status: 'COMPLETED', results: [w.frame] }).then(() => 'ok', () => 'failed');
  }, failure);
  const failed = await page.evaluate(async () => {
    const w = window as any; w.restoreTransaction(); await w.releaseGate();
    return { enabling: await w.enable, saving: await w.save, enabled: w.api.persistenceEnabled(),
      received: (await w.api.getJob(w.base.id)).results.length };
  });
  expect(failed.enabling).not.toBe('ok'); expect(failed.saving).toBe('failed');
  expect(failed).toMatchObject({ enabled: false, received: 1 });
  await page.evaluate(async () => { const w = window as any; await w.api.setPersistence(true); });
  const saved = await diskState(page, 'fixture:existing'); await page.reload();
  expect(await diskState(page, 'fixture:existing')).toEqual(saved); expect(saved.results).toHaveLength(1);
});
test('migration merges images already committed by another tab instead of overwriting them', async ({ page }) => {
  await initialize(page);
  await page.evaluate(async () => {
    const w = window as any;
    await w.disk.put('jobs', { ...w.base, status: 'COMPLETED', results: [{ ...w.frame, seed: '43' }] });
    await w.api.put('jobs', { ...w.base, status: 'COMPLETED', results: [w.frame] });
    await w.api.setPersistence(true);
  });
  const saved = await diskState(page, 'fixture:existing'); expect(saved.results.map((r: any) => r.seed)).toEqual(['43', '42']);
  await page.reload(); expect(await diskState(page, 'fixture:existing')).toEqual(saved);
});
