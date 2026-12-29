import { expect, test, type Page } from '@playwright/test';
import { openTab } from './_ribbon';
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

test('corrupted IndexedDB referenceKeys load cleanly, preserve frames, attach warning, and allow put/remove (P1-1)', async ({ page }) => {
  await initialize(page);
  const outcome = await page.evaluate(async () => {
    const w = window as any;
    const baseInput = w.base.input;
    const jobs = [
      { ...w.base, id: 'fixture:corrupt-undef', runpodId: 'corrupt-undef', status: 'COMPLETED',
        input: { ...baseInput, images: ['data:image/png;base64,VALID_REF_A'] }, results: [{ ...w.frame, seed: '42' }] },
      { ...w.base, id: 'fixture:corrupt-nonarray', runpodId: 'corrupt-nonarray', status: 'COMPLETED',
        input: { ...baseInput, images: ['data:image/png;base64,VALID_REF_B'] }, results: [{ ...w.frame, seed: '43' }] },
      { ...w.base, id: 'fixture:corrupt-orphan', runpodId: 'corrupt-orphan', status: 'COMPLETED',
        input: { ...baseInput, images: ['data:image/png;base64,VALID_REF_C'] }, results: [{ ...w.frame, seed: '44' }] },
    ];
    for (const job of jobs) await w.disk.put('jobs', job);

    const conn = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('qwen-image-studio'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
    });
    const tx = conn.transaction('jobs', 'readwrite');
    const store = tx.objectStore('jobs');
    const readReq = <T,>(req: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    });
    const rawA = await readReq(store.get('fixture:corrupt-undef'));
    delete rawA.referenceKeys;
    rawA.input.images = ['data:image/png;base64,INLINE_VALID', 123, null];
    await readReq(store.put(rawA));

    const rawB = await readReq(store.get('fixture:corrupt-nonarray'));
    rawB.referenceKeys = 'corrupt';
    await readReq(store.put(rawB));

    const rawC = await readReq(store.get('fixture:corrupt-orphan'));
    const validKeyC = rawC.referenceKeys[0];
    rawC.referenceKeys = ['orphaned-missing-key', validKeyC, 42];
    await readReq(store.put(rawC));

    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); tx.onerror = () => reject(tx.error);
    });
    conn.close();

    const loadedA = await w.disk.get('jobs', 'fixture:corrupt-undef');
    const loadedB = await w.disk.get('jobs', 'fixture:corrupt-nonarray');
    const loadedC = await w.disk.get('jobs', 'fixture:corrupt-orphan');

    // Verify subsequent put() and remove() succeed without throwing on all corrupted records
    for (const [job, extraSeed] of [[loadedA, '142'], [loadedB, '143'], [loadedC, '144']] as const) {
      await w.disk.put('jobs', { ...job, results: [...job.results, { ...w.frame, seed: extraSeed }] });
    }
    const afterPutCounts = await Promise.all([
      w.disk.get('jobs', 'fixture:corrupt-undef').then((j: any) => j.results.length),
      w.disk.get('jobs', 'fixture:corrupt-nonarray').then((j: any) => j.results.length),
      w.disk.get('jobs', 'fixture:corrupt-orphan').then((j: any) => j.results.length),
    ]);

    for (const id of ['fixture:corrupt-undef', 'fixture:corrupt-nonarray', 'fixture:corrupt-orphan']) {
      await w.disk.remove('jobs', id);
    }
    const afterRemove = await Promise.all([
      w.disk.get('jobs', 'fixture:corrupt-undef'),
      w.disk.get('jobs', 'fixture:corrupt-nonarray'),
      w.disk.get('jobs', 'fixture:corrupt-orphan'),
    ]);

    return {
      a: { seeds: loadedA.results.map((r: any) => r.seed), images: loadedA.input.images, warning: loadedA.warning },
      b: { seeds: loadedB.results.map((r: any) => r.seed), images: loadedB.input.images, warning: loadedB.warning },
      c: { seeds: loadedC.results.map((r: any) => r.seed), images: loadedC.input.images, warning: loadedC.warning },
      afterPutCounts,
      afterRemove,
    };
  });

  const expectedWarning = 'Some saved reference images could not be loaded from browser storage.';
  expect(outcome.a).toEqual({ seeds: ['42'], images: ['data:image/png;base64,INLINE_VALID'], warning: undefined });
  expect(outcome.b).toEqual({ seeds: ['43'], images: [], warning: expectedWarning });
  expect(outcome.c).toEqual({ seeds: ['44'], images: ['data:image/png;base64,VALID_REF_C'], warning: expectedWarning });
  expect(outcome.afterPutCounts).toEqual([2, 2, 2]);
  expect(outcome.afterRemove).toEqual([undefined, undefined, undefined]);
});

test('opening a corrupted saved job in the Studio UI displays its saved image result and reference warning (P1-1)', async ({ page }) => {
  const runpodCalls: string[] = [];
  await page.route('**/config.json', route => route.fulfill({ json: { historyLimit: 10 } }));
  await page.route('**/api/runpod/**', route => { runpodCalls.push(route.request().url()); return route.abort(); });

  await initialize(page);
  await page.evaluate(async () => {
    const w = window as any;
    await w.disk.put('jobs', {
      ...w.base,
      id: 'fixture:corrupt-ui',
      runpodId: 'corrupt-ui',
      status: 'COMPLETED',
      input: { ...w.base.input, prompt: 'Corrupted reference UI check', images: ['data:image/png;base64,VALID_UI_REF'] },
      results: [{ ...w.frame, seed: '42' }],
    });
    const conn = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('qwen-image-studio'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
    });
    const tx = conn.transaction('jobs', 'readwrite');
    const store = tx.objectStore('jobs');
    const raw = await new Promise<any>((resolve, reject) => {
      const r = store.get('fixture:corrupt-ui'); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error);
    });
    raw.referenceKeys = ['orphaned-ui-ref', ...(raw.referenceKeys || [])];
    await new Promise<void>((resolve, reject) => {
      const r = store.put(raw); r.onsuccess = () => resolve(); r.onerror = () => reject(r.error);
    });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error); tx.onerror = () => reject(tx.error);
    });
    conn.close();
    localStorage.setItem('qwen-storage-enabled', 'true');
  });

  await page.goto('/');
  await openTab(page, 'projects');
  const card = page.locator('[data-history-job="corrupt-ui"]');
  await expect(card).toBeVisible();
  await card.click();

  await expect(page.locator('.result-seed')).toHaveText('Seed 42');
  const img = page.locator('.raw-variant img').first();
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth)).toBe(256);

  const notice = page.locator('.delivery-notice[role="status"]');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('Some saved reference images could not be loaded from browser storage.');
  expect(runpodCalls).toEqual([]);
});

test('enabling browser storage succeeds and persists jobs/frames when localStorage.setItem throws QuotaExceededError (P1-2)', async ({ page }) => {
  await initialize(page);
  const result = await page.evaluate(async () => {
    const w = window as any;
    w.api.saveProfile('fixture', { gpuGiB: 80 });
    await w.api.put('jobs', { ...w.base, status: 'COMPLETED', results: [w.frame] });

    const originalSetItem = Storage.prototype.setItem;
    let quotaThrown = false;
    Storage.prototype.setItem = function() {
      quotaThrown = true;
      throw new DOMException('Fixture quota exceeded', 'QuotaExceededError');
    };
    try {
      const status = await w.api.setPersistence(true).then(() => 'ok', (error: Error) => error.message);
      return {
        status,
        quotaThrown,
        enabled: w.api.persistenceEnabled(),
        profile: w.api.loadProfile('fixture'),
      };
    } finally {
      Storage.prototype.setItem = originalSetItem;
    }
  });

  expect(result).toEqual({
    status: 'ok',
    quotaThrown: true,
    enabled: true,
    profile: { gpuGiB: 80 },
  });

  const beforeReload = await diskState(page, 'fixture:existing');
  expect(beforeReload).toMatchObject({ status: 'COMPLETED' });
  expect(beforeReload.results).toHaveLength(1);
  expect(beforeReload.results[0].seed).toBe('42');

  await page.reload();
  expect(await diskState(page, 'fixture:existing')).toEqual(beforeReload);
});

test('toggling #persist-browser on and off succeeds and loads IndexedDB history when localStorage.setItem throws QuotaExceededError (Bug 1)', async ({ page }) => {
  await page.route('**/config.json', route =>
    route.fulfill({ json: { endpointId: 'fixture', serverAuth: true, historyLimit: 10 } }),
  );
  await page.route('**/api/runpod/**', route =>
    route.fulfill({ json: { workers: { ready: 1 } } }),
  );

  await initialize(page);
  await page.evaluate(async () => {
    const w = window as any;
    await w.disk.put('jobs', {
      ...w.base,
      id: 'fixture:quota-toggle-job',
      runpodId: 'quota-toggle-job',
      status: 'COMPLETED',
      input: { ...w.base.input, prompt: 'Saved history under quota' },
      results: [{ ...w.frame, seed: '42' }],
    });
    localStorage.removeItem('qwen-storage-enabled');
  });

  await page.goto('/');
  await openTab(page, 'projects');
  const toggle = page.locator('#persist-browser');
  await expect(toggle).toBeVisible();
  await expect(toggle).not.toBeChecked();
  await expect(page.locator('#image-history [data-history-job="quota-toggle-job"]')).toHaveCount(0);

  await page.evaluate(() => {
    Storage.prototype.setItem = function() {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    };
  });

  await toggle.click();

  await expect(toggle).toBeEnabled();
  await expect(toggle).toBeChecked();
  await expect(page.locator('#toast')).not.toHaveClass(/\berror\b/);
  await expect(page.locator('#toast')).not.toHaveAttribute('role', 'alert');
  await expect(page.locator('#storage-mode-note')).toContainText('Saved in this browser');
  const enabledAfterOn = await page.evaluate(async () => {
    const dbPath = '/src/storage/db.ts';
    const db = await import(/* @vite-ignore */ dbPath);
    return db.persistenceEnabled();
  });
  expect(enabledAfterOn).toBe(true);
  await expect(page.locator('#image-history [data-history-job="quota-toggle-job"]')).toBeVisible();

  await toggle.click();

  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await expect(page.locator('#toast')).not.toHaveClass(/\berror\b/);
  await expect(page.locator('#toast')).not.toHaveAttribute('role', 'alert');
  await expect(page.locator('#storage-mode-note')).toContainText('Session only');
  const enabledAfterOff = await page.evaluate(async () => {
    const dbPath = '/src/storage/db.ts';
    const db = await import(/* @vite-ignore */ dbPath);
    return db.persistenceEnabled();
  });
  expect(enabledAfterOff).toBe(false);
});

test('reading IndexedDB jobs with null or primitive input does not throw TypeError (Bug 4)', async ({ page }) => {
  await initialize(page);
  const outcome = await page.evaluate(async () => {
    const w = window as any;
    await w.disk.put('jobs', {
      ...w.base,
      id: 'fixture:null-input',
      runpodId: 'null-input',
      status: 'COMPLETED',
      results: [],
    });
    await w.disk.put('jobs', {
      ...w.base,
      id: 'fixture:prim-input',
      runpodId: 'prim-input',
      status: 'COMPLETED',
      results: [],
    });

    const conn = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('qwen-image-studio');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const tx = conn.transaction('jobs', 'readwrite');
    const store = tx.objectStore('jobs');
    const readReq = <T,>(req: IDBRequest<T>) =>
      new Promise<T>((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });

    const rawNull = await readReq(store.get('fixture:null-input'));
    rawNull.input = null;
    await readReq(store.put(rawNull));

    const rawPrim = await readReq(store.get('fixture:prim-input'));
    rawPrim.input = 'corrupt';
    await readReq(store.put(rawPrim));

    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      tx.onerror = () => reject(tx.error);
    });
    conn.close();

    await w.api.setPersistence(true);

    const tryRead = async (fn: () => Promise<any>) => {
      try {
        const value = await fn();
        return { ok: true, id: value?.id, input: value?.input };
      } catch (error) {
        return { ok: false, error: String(error) };
      }
    };

    return {
      enabled: w.api.persistenceEnabled(),
      diskNull: await tryRead(() => w.disk.get('jobs', 'fixture:null-input')),
      dbNull: await tryRead(() => w.api.getJob('fixture:null-input')),
      diskPrim: await tryRead(() => w.disk.get('jobs', 'fixture:prim-input')),
      dbPrim: await tryRead(() => w.api.getJob('fixture:prim-input')),
    };
  });

  expect(outcome.enabled).toBe(true);
  expect(outcome.diskNull).toEqual({ ok: true, id: 'fixture:null-input', input: null });
  expect(outcome.dbNull).toEqual({ ok: true, id: 'fixture:null-input', input: null });
  expect(outcome.diskPrim).toEqual({ ok: true, id: 'fixture:prim-input', input: 'corrupt' });
  expect(outcome.dbPrim).toEqual({ ok: true, id: 'fixture:prim-input', input: 'corrupt' });
});
