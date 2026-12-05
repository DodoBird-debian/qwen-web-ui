import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/config.json', route => route.fulfill({ json: {} }));
  await page.route('**/api/runpod/**', route => route.abort());
  await page.goto('/');
});

for (const persistent of [false, true]) {
  test(`retention keeps decoded and pending failures before applying its empty-record limit, persistence=${persistent}`, async ({ page }) => {
    const observation = await page.evaluate(async persistent => {
      const storage = '/src/storage/db.ts';
      const db = await import(storage);
      await db.setPersistence(persistent);
      const frame = { seed: '42', blob: new Blob(['received bytes']), width: 1, height: 1, mime: 'image/png' };
      const make = (id: string, created: number, status: string, extra = {}) => ({ id, endpoint: 'retention', runpodId: id,
        created, status, input: { prompt: 'fixture', seed: '42', num_images: 1, images: [] }, ...extra });
      const retained: string[] = [];
      for (const [index, status] of ['FAILED', 'CANCELLED', 'TIMED_OUT', 'EXPIRED'].entries()) {
        for (const [kind, extra] of [['decoded', { results: [frame] }], ['pending', { pendingResults: [frame], decodeFailures: true }]] as const) {
          const id = `${kind}-${status}`; retained.push(id);
          await db.put('jobs', make(id, index, status, extra));
        }
      }
      for (const [index, status] of ['COMPLETED', 'WORKER_ERROR', 'IN_PROGRESS'].entries()) {
        const id = 'empty-protected-' + status; retained.push(id);
        await db.put('jobs', make(id, 100 + index, status));
      }
      for (let n = 1; n <= 3; n++) await db.put('jobs', make('empty-' + n, 10 + n, 'FAILED'));
      if (persistent) {
        // A legacy summary has no pendingCount; the dry-run classifier must
        // discover its pending bytes before counting empty failures.
        await new Promise<void>((resolve, reject) => {
          const open = indexedDB.open('qwen-image-studio');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const database = open.result, tx = database.transaction('job-summaries', 'readwrite');
            const summaries = tx.objectStore('job-summaries'), read = summaries.get('pending-EXPIRED');
            read.onsuccess = () => { const row = read.result; delete row.pendingCount; summaries.put(row); };
            tx.oncomplete = () => { database.close(); resolve(); };
            tx.onabort = () => reject(tx.error);
          };
        });
      }
      await db.trimHistory(2);
      return { retained, survivors: await Promise.all(retained.map(async id => [id, !!await db.getJob(id)])),
        empty: await Promise.all([1, 2, 3].map(async n => !!await db.getJob('empty-' + n))) };
    }, persistent);
    expect(observation.survivors).toEqual(observation.retained.map(id => [id, true]));
    expect(observation.empty).toEqual([false, true, true]);
    if (persistent) {
      await page.reload();
      const surviving = await page.evaluate(async ids => {
        const storage = '/src/storage/db.ts', db = await import(storage);
        await db.setPersistence(true);
        return Promise.all(ids.map(async id => !!await db.getJob(id)));
      }, observation.retained);
      expect(surviving).toEqual(observation.retained.map(() => true));
    }
  });
}

test('a failed new save retains session bytes when trimming finishes deleting the older disk snapshot', async ({ page }) => {
  await page.evaluate(async () => {
    const storage = '/src/storage/db.ts';
    const db = await import(storage);
    (window as any).retentionDb = db;
    await db.setPersistence(true);
    const record = { id: 'old', runpodId: 'old', endpoint: 'fixture', created: 1, status: 'EXPIRED',
      input: { prompt: 'fixture', seed: '42', num_images: 1, images: [] } };
    (window as any).retentionRecord = record;
    await db.put('jobs', record);
    await db.put('jobs', { ...record, id: 'newer', runpodId: 'newer', created: 2 });
    const connection = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('qwen-image-studio'); open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
    });
    const gate = connection.transaction('jobs', 'readwrite'); let holding = true;
    const complete = new Promise<void>((resolve, reject) => { gate.oncomplete = () => resolve(); gate.onabort = () => reject(gate.error); });
    const pump = () => { const read = gate.objectStore('jobs').count(); read.onsuccess = () => { if (holding) pump(); }; }; pump();
    (window as any).releaseRetentionGate = async () => { holding = false; await complete; connection.close(); };
    const original = IDBDatabase.prototype.transaction;
    (window as any).retentionDeleteQueued = false;
    IDBDatabase.prototype.transaction = function(stores, mode, ...rest) {
      const tx = original.call(this, stores, mode, ...rest);
      if (mode === 'readwrite' && typeof stores !== 'string' && Array.from(stores).includes('jobs'))
        (window as any).retentionDeleteQueued = true;
      return tx;
    };
    (window as any).restoreRetentionTransaction = () => { IDBDatabase.prototype.transaction = original; };
    (window as any).retentionTrim = db.trimHistory(1);
  });
  await page.waitForFunction(() => (window as any).retentionDeleteQueued);
  const observation = await page.evaluate(async () => {
    (window as any).restoreRetentionTransaction();
    const original = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function(stores, mode, ...rest) {
      if (typeof stores !== 'string' && Array.from(stores).includes('jobs')) {
        IDBDatabase.prototype.transaction = original;
        throw new DOMException('Fixture storage failure on the new save', 'UnknownError');
      }
      return original.call(this, stores, mode, ...rest);
    };
    const db = (window as any).retentionDb;
    // Mutation serialization now queues this save behind retention. Releasing
    // the native gate must precede awaiting that save's durable outcome.
    const saving = db.put('jobs', { ...(window as any).retentionRecord, pendingResults: [{ seed: '42', width: 1, height: 1,
      mime: 'image/png', blob: new Blob(['new received recovery bytes']) }], decodeFailures: true }).then(() => false, () => true);
    await (window as any).releaseRetentionGate();
    const saveRejected = await saving;
    IDBDatabase.prototype.transaction = original;
    await (window as any).retentionTrim;
    const stored = await db.getJob('old');
    const diskPath = '/src/storage/indexeddb.ts', disk = await import(diskPath);
    return { saveRejected, diskExists: !!await disk.get('jobs', 'old'), localExists: !!stored,
      received: await stored?.pendingResults?.[0].blob.text() };
  });
  expect(observation).toEqual({ saveRejected: true, diskExists: false, localExists: true, received: 'new received recovery bytes' });
});
