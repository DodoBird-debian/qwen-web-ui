import { expect, test, type Page } from '@playwright/test';
import { openJobHistory } from './_ribbon';

async function configure(page: Page) {
  await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'composite-fixture', serverAuth: true } }));
  await page.route('**/api/runpod/**', route => route.abort());
  await page.goto('/');
}

async function installFixture(page: Page) {
  return page.evaluate(async () => {
    const geometryPath = '/src/editor/geometry.ts', { transformFor } = await import(geometryPath);
    const png = async (color: string, mask = false) => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      const ctx = canvas.getContext('2d')!; ctx.fillStyle = color;
      if (mask) ctx.fillRect(64, 64, 128, 128); else ctx.fillRect(0, 0, 256, 256);
      return { blob: await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png')),
        base64: canvas.toDataURL('image/png').split(',')[1] };
    };
    const source = await png('red'), mask = await png('white', true), raw = await png('blue'), sibling = await png('green');
    const record = { id: 'composite-fixture:job', runpodId: 'job', endpoint: 'composite-fixture', created: 1,
      status: 'COMPLETED', input: { prompt: 'Composite fixture', seed: '42', num_images: 2,
        images: [source.base64], width: 256, height: 256, num_inference_steps: 8,
        transparent: false, output_format: 'png', quality: 95, true_cfg_scale: 1, output_resolution: 512, use_kv_cache: true },
      inpaint: { source: source.blob, mask: mask.blob, transform: transformFor(256, 256, 256, 256, null, 0) },
      results: [{ seed: '42', blob: raw.blob, width: 256, height: 256, mime: 'image/png' }],
    };
    (window as any).compositeRecord = record;
    (window as any).compositeSibling = { seed: '43', blob: sibling.blob, width: 256, height: 256, mime: 'image/png' };
    (window as any).compositeRawBase64 = raw.base64;
    return { id: record.id, rawBase64: raw.base64 };
  });
}

async function inspect(page: Page) {
  return page.evaluate(async () => {
    const diskPath = '/src/storage/indexeddb.ts', disk = await import(diskPath);
    const job = await disk.get('jobs', 'composite-fixture:job');
    const frame = job.results.find((image: { seed: string }) => image.seed === '42');
    const pixel = async (blob: Blob, x: number, y: number) => {
      const bitmap = await createImageBitmap(blob), canvas = document.createElement('canvas');
      canvas.width = canvas.height = 256; canvas.getContext('2d')!.drawImage(bitmap, 0, 0); bitmap.close();
      return [...canvas.getContext('2d')!.getImageData(x, y, 1, 1).data];
    };
    return { seeds: job.results.map((image: { seed: string }) => image.seed).sort(),
      raw: await pixel(frame.blob, 128, 128), hasComposite: !!frame.composite,
      center: frame.composite ? await pixel(frame.composite, 128, 128) : undefined,
      corner: frame.composite ? await pixel(frame.composite, 0, 0) : undefined,
      warning: job.warning, error: job.error, references: job.input.images.length,
      exposedStorageRevision: 'storageRevision' in job };
  });
}

test('collects raw output after a composite failure, retries locally from history and reopens the saved composite', async ({ page }) => {
  await configure(page); await installFixture(page);
  const first = await page.evaluate(async () => {
    const dbPath = '/src/storage/db.ts', jobsPath = '/src/api/jobs.ts', clientPath = '/src/api/runpod.ts';
    const db = await import(dbPath), { JobManager } = await import(jobsPath), { RunpodClient } = await import(clientPath);
    await db.setPersistence(true);
    const record = (window as any).compositeRecord;
    record.input.num_images = 1; record.status = 'IN_QUEUE'; record.results = [];
    let polls = 0;
    const client = new RunpodClient('composite-fixture', 'fixture-key', async () => {
      polls++;
      return new Response(JSON.stringify({ id: 'job', status: 'COMPLETED', output: { images: [{
        seed: 42, width: 256, height: 256, mime_type: 'image/png', image_base64: (window as any).compositeRawBase64,
      }] } }));
    });
    const manager = new JobManager({ update() {}, storageError() { throw new Error('Unexpected storage failure'); } }, 12,
      { async save(value: unknown) { await db.put('jobs', value); } }, async () => { throw new Error('Fixture first compositor failure'); });
    await manager.follow(client, record);
    const stored = await db.getJob(record.id);
    return { polls, hasComposite: !!stored.results[0].composite, error: stored.error };
  });
  expect(first.polls).toBe(1); expect(first.hasComposite).toBe(false); expect(first.error).toContain('Local composite failed');
  const unexpectedRequests: string[] = [];
  await page.route('**/api/runpod/**', route => { unexpectedRequests.push(route.request().url()); return route.abort(); });
  await openJobHistory(page);
  await page.locator('.history-item').filter({ hasText: 'composite-fixture' }).getByRole('button', { name: 'View results' }).click();
  await page.getByRole('button', { name: 'Retry local composite', exact: true }).click();
  await expect(page.locator('.result-heading strong')).toHaveText('Local composite');
  const recovered = await inspect(page);
  expect(recovered).toMatchObject({ hasComposite: true, raw: [0, 0, 255, 255], center: [0, 0, 255, 255],
    corner: [255, 0, 0, 255], error: undefined, exposedStorageRevision: false });
  await page.reload();
  // The preference is set by the real toggle in normal use. The module fixture
  // enabled storage directly, so enable its public mode again after reloading.
  await page.evaluate(async () => { const path = '/src/storage/db.ts'; await (await import(path)).setPersistence(true); });
  await openJobHistory(page);
  await page.locator('.history-item').filter({ hasText: 'composite-fixture' }).getByRole('button', { name: 'View results' }).click();
  await expect(page.locator('.result-heading strong')).toHaveText('Local composite');
  expect(await inspect(page)).toEqual(recovered);
  expect(unexpectedRequests).toEqual([]);
});

test('a competing tab cannot overwrite a new sibling while composite byte verification is delayed', async ({ page, context }) => {
  await configure(page); await installFixture(page);
  await page.evaluate(async () => {
    const path = '/src/storage/indexeddb.ts', compositionPath = '/src/editor/inpaint.ts';
    const disk = await import(path), { composite } = await import(compositionPath);
    const record = (window as any).compositeRecord;
    await disk.put('jobs', record);
    const incoming = structuredClone(record);
    incoming.results[0].composite = await composite(incoming.inpaint, incoming.results[0].blob);
    const originalRead = Blob.prototype.arrayBuffer, originalTransaction = IDBDatabase.prototype.transaction;
    let first = true, release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    (window as any).compositeReadStarted = false; (window as any).compositeWriteTransactions = 0;
    Blob.prototype.arrayBuffer = function() {
      if (first) { first = false; (window as any).compositeReadStarted = true; return gate.then(() => originalRead.call(this)); }
      return originalRead.call(this);
    };
    IDBDatabase.prototype.transaction = function(stores, mode, ...rest) {
      if (mode === 'readwrite' && typeof stores !== 'string' && Array.from(stores).includes('jobs'))
        (window as any).compositeWriteTransactions++;
      return originalTransaction.call(this, stores, mode, ...rest);
    };
    (window as any).releaseCompositeRead = () => { Blob.prototype.arrayBuffer = originalRead; release(); };
    (window as any).restoreCompositeTransaction = () => { IDBDatabase.prototype.transaction = originalTransaction; };
    (window as any).compositeSaving = disk.put('jobs', incoming);
  });
  await page.waitForFunction(() => (window as any).compositeReadStarted);
  const other = await context.newPage();
  try {
    await configure(other); await installFixture(other);
    await other.evaluate(async () => {
      const path = '/src/storage/indexeddb.ts', disk = await import(path);
      const record = (window as any).compositeRecord;
      await disk.put('jobs', { ...record, results: [(window as any).compositeSibling] });
    });
    const transactions = await page.evaluate(async () => {
      (window as any).releaseCompositeRead();
      try { await (window as any).compositeSaving; }
      finally { (window as any).restoreCompositeTransaction(); }
      return (window as any).compositeWriteTransactions;
    });
    expect(transactions).toBe(2); // First snapshot loses the CAS; the fresh snapshot commits.
    expect(await inspect(page)).toMatchObject({ seeds: ['42', '43'], hasComposite: true, center: [0, 0, 255, 255], corner: [255, 0, 0, 255] });
  } finally { await other.close(); }
});

for (const conflict of ['raw', 'mask']) {
  test(`a ${conflict} conflict cannot attach an unrelated composite to stored raw pixels`, async ({ page }) => {
    await configure(page); await installFixture(page);
    await page.evaluate(async conflict => {
      const path = '/src/storage/indexeddb.ts', compositionPath = '/src/editor/inpaint.ts';
      const disk = await import(path), { composite } = await import(compositionPath);
      const before = (window as any).compositeRecord;
      await disk.put('jobs', before);
      const incoming = structuredClone(before);
      if (conflict === 'raw') incoming.results[0].blob = (window as any).compositeSibling.blob;
      else incoming.inpaint.mask = incoming.inpaint.source;
      incoming.results[0].composite = await composite(incoming.inpaint, incoming.results[0].blob);
      await disk.put('jobs', incoming);
    }, conflict);
    expect(await inspect(page)).toMatchObject({ raw: [0, 0, 255, 255], hasComposite: false });
    expect((await inspect(page)).warning).toContain('different raw pixels or edit settings');
  });
}

test('upgrades version-four media without losing checkpoints or allowing old-version writers', async ({ page }) => {
  await configure(page); await installFixture(page);
  const migration = await page.evaluate(async () => {
    const record = (window as any).compositeRecord;
    let versionChanged = false;
    const oldDatabase = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('qwen-image-studio', 4);
      open.onupgradeneeded = () => {
        const database = open.result;
        database.createObjectStore('checkpoints'); database.createObjectStore('projects', { keyPath: 'id' });
        const jobs = database.createObjectStore('jobs', { keyPath: 'id' });
        jobs.createIndex('status-created', ['status', 'created']); jobs.createIndex('reference-keys', 'referenceKeys', { multiEntry: true });
        database.createObjectStore('job-frames'); database.createObjectStore('job-summaries', { keyPath: 'id' });
        database.createObjectStore('references', { keyPath: 'id' }).createIndex('bucket', 'bucket');
      };
      open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = oldDatabase.transaction(['jobs', 'job-frames', 'job-summaries', 'references', 'checkpoints'], 'readwrite');
      const { results, ...metadata } = record;
      tx.objectStore('jobs').put({ ...metadata, input: { ...metadata.input, images: [] }, referenceKeys: ['legacy-reference'] });
      tx.objectStore('job-frames').put(results, record.id);
      tx.objectStore('job-summaries').put({ id: record.id, created: 1, status: 'COMPLETED', title: 'Composite fixture', count: 1 });
      tx.objectStore('references').put({ id: 'legacy-reference', bucket: 'legacy', value: record.input.images[0] });
      tx.objectStore('checkpoints').put({ revision: 'keep-me', value: { preserved: true } }, 'legacy-checkpoint');
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
    });
    oldDatabase.onversionchange = () => { versionChanged = true; oldDatabase.close(); };
    const path = '/src/storage/indexeddb.ts', compositionPath = '/src/editor/inpaint.ts';
    const disk = await import(path), { composite } = await import(compositionPath);
    const restored = await disk.get('jobs', record.id);
    restored.results[0].composite = await composite(restored.inpaint, restored.results[0].blob);
    await disk.put('jobs', restored);
    const checkpoint = await disk.readCheckpoint('legacy-checkpoint');
    const oldVersionError = await new Promise<string>((resolve, reject) => {
      const open = indexedDB.open('qwen-image-studio', 4);
      open.onerror = () => resolve(open.error!.name); open.onsuccess = () => { open.result.close(); reject(new Error('Old writer opened the newer schema')); };
    });
    return { versionChanged, checkpoint, oldVersionError };
  });
  expect(migration).toEqual({ versionChanged: true, checkpoint: { revision: 'keep-me', value: { preserved: true } }, oldVersionError: 'VersionError' });
  expect(await inspect(page)).toMatchObject({ hasComposite: true, references: 1, center: [0, 0, 255, 255], corner: [255, 0, 0, 255] });
});
