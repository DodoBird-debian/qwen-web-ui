import { expect, test, type Page } from '@playwright/test';
import { openSavedProjects, openTab, saveProjectLocally, selectEditMode } from './_ribbon';

async function workspace(page: Page, fault: string) {
  await page.route('**/config.json', route => route.fulfill({ json: {} }));
  await page.route('**/api/runpod/**', route => route.abort());
  await page.goto('/');
  const files = await page.evaluate(async fault => {
    const storagePath = '/src/storage/db.ts', contractPath = '/src/api/contract.ts';
    const { put, setPersistence } = await import(storagePath), { DEFAULTS } = await import(contractPath);
    await setPersistence(true);
    const png = async (color: string) => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      const ctx = canvas.getContext('2d')!; ctx.fillStyle = color; ctx.fillRect(0, 0, 256, 256);
      return { blob: await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!))),
        base64: canvas.toDataURL().split(',')[1] };
    };
    const red = await png('red'), blue = await png('blue'), white = await png('white'),
      green = await png('green'), yellow = await png('yellow');
    const bad = new Blob(['invalid saved image'], { type: 'image/png' });
    const region = { id: 'first', name: 'First', colour: '#ff304b', instruction: '', enabled: true, blob: white.blob };
    await put('projects', { id: 'candidate', created: 1, title: 'Candidate project', mode: 'inpaint',
      input: { ...DEFAULTS, width: fault === 'settings' ? 'bad-width' : 256, height: 256, seed: '42', prompt: 'Candidate prompt' },
      references: [{ id: 'candidate-ref', name: 'Candidate reference', blob: green.blob },
        ...(fault === 'reference' ? [{ id: 'bad-ref', name: 'Bad reference', blob: bad }] : [])],
      source: fault === 'source' ? bad : blue.blob, mask: fault === 'mask' ? bad : white.blob,
      regions: [region, { ...region, id: 'second', colour: '#168bff', blob: fault === 'region' ? bad : white.blob }],
      crop: false, padding: '0', feather: '0', instruction: 'Candidate instruction' });
    (window as any).candidateSource = blue.base64;
    return { source: red.base64, style: green.base64, yellow: yellow.base64 };
  }, fault);
  await selectEditMode(page, 'inpaint');
  await page.locator('#source-upload').setInputFiles({ name: 'Old source.png', mimeType: 'image/png', buffer: Buffer.from(files.source, 'base64') });
  await expect(page.locator('.mask-layer')).toBeVisible();
  await page.locator('#reference-upload').setInputFiles({ name: 'Old style.png', mimeType: 'image/png', buffer: Buffer.from(files.style, 'base64') });
  await expect(page.locator('#references .reference-card:not(.guide-card)')).toHaveCount(1);
  await page.locator('#prompt').fill('Unsaved original prompt');
  await openTab(page, 'generation');
  await page.locator('#width').fill('384');
  await openTab(page, 'edit');
  await page.locator('#mask-invert').click();
  await expect(page.locator('#inpaint-guides .guide-card')).toHaveCount(2);
  const old = await state(page);
  await page.evaluate(() => {
    const create = URL.createObjectURL, revoke = URL.revokeObjectURL;
    (window as any).restoreURLs = []; (window as any).restoreRevoked = [];
    URL.createObjectURL = value => { const url = create(value); (window as any).restoreURLs.push(url); return url; };
    URL.revokeObjectURL = value => { (window as any).restoreRevoked.push(value); revoke(value); };
  });
  return { old, files };
}

async function state(page: Page) {
  return page.evaluate(() => {
    const source = document.querySelector<HTMLCanvasElement>('.canvas-stage > canvas'),
      mask = document.querySelector<HTMLCanvasElement>('.mask-layer');
    return { source: source ? [...source.getContext('2d')!.getImageData(0, 0, 1, 1).data] : null,
      alpha: mask ? mask.getContext('2d')!.getImageData(0, 0, 1, 1).data[3] : null,
      prompt: (document.querySelector('#prompt') as HTMLTextAreaElement).value,
      width: (document.querySelector('#width') as HTMLInputElement).value,
      references: [...document.querySelectorAll<HTMLImageElement>('#references .reference-card:not(.guide-card) img')].map(image => image.src),
      regionCount: document.querySelectorAll('.region-row').length };
  });
}

async function openCandidate(page: Page) {
  await openSavedProjects(page);
  await page.locator('#content-dialog .history-item').filter({ hasText: 'Candidate project' }).getByRole('button', { name: 'Open', exact: true }).click();
}

for (const fault of ['source', 'mask', 'region', 'reference', 'settings']) {
  test(`failed ${fault} preparation keeps the unsaved workspace and undo history`, async ({ page }) => {
    const { old } = await workspace(page, fault);
    await openCandidate(page);
    await expect(page.locator('#toast')).toHaveClass(/error/);
    expect(await state(page)).toEqual(old);
    const ownership = await page.evaluate(() => ({ created: (window as any).restoreURLs as string[], revoked: (window as any).restoreRevoked as string[] }));
    expect(ownership.created).toHaveLength(fault === 'settings' ? 0 : 1);
    if (fault !== 'settings') expect(ownership.revoked.filter(url => url === ownership.created[0])).toHaveLength(1);
    expect(ownership.revoked).not.toContain(old.references[0]);
    await page.locator('#content-dialog [data-close]').click();
    await openTab(page, 'edit');
    await page.locator('#mask-undo').click();
    expect((await state(page)).alpha).toBe(0);
    await page.locator('#mask-redo').click();
    expect(await state(page)).toEqual(old);
    const readable = await page.evaluate(async url => (await fetch(url)).ok, old.references[0]);
    expect(readable).toBe(true);
  });
}

test('successful project restore commits staged pixels, replaces references and resets prior undo', async ({ page }) => {
  const { old } = await workspace(page, 'none');
  await openCandidate(page);
  await expect(page.locator('#content-dialog')).not.toBeVisible();
  const restored = await state(page);
  expect(restored).toMatchObject({ source: [0, 0, 255, 255], alpha: 255, prompt: 'Candidate prompt', width: '256', regionCount: 2 });
  expect(restored.references).toHaveLength(1);
  expect(restored.references).not.toEqual(old.references);
  const ownership = await page.evaluate(() => ({ created: (window as any).restoreURLs as string[], revoked: (window as any).restoreRevoked as string[] }));
  expect(ownership.revoked.filter(url => url === old.references[0])).toHaveLength(1);
  expect(ownership.revoked).not.toContain(ownership.created[0]);
  await openTab(page, 'edit');
  await page.locator('#mask-undo').click();
  expect(await state(page)).toEqual(restored);
  // Prepared masks must bind pointer events to the live editor, too.
  await page.locator('#mask-clear').click();
  const box = (await page.locator('.mask-layer').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  expect(await page.locator('.mask-layer').evaluate((mask: HTMLCanvasElement) =>
    mask.getContext('2d')!.getImageData(128, 128, 1, 1).data[3])).toBeGreaterThan(0);
  await page.locator('#mask-undo').click();
  expect(await page.locator('.mask-layer').evaluate((mask: HTMLCanvasElement) =>
    mask.getContext('2d')!.getImageData(128, 128, 1, 1).data[3])).toBe(0);
  await page.locator('#mask-undo').click();
  expect(await state(page)).toEqual(restored);
  await saveProjectLocally(page);
  await expect(page.locator('#toast')).toContainText('Project saved');
  const stored = await page.evaluate(async () => {
    const path = '/src/storage/indexeddb.ts', { get } = await import(path);
    const job = await get('projects', 'candidate');
    return { prompt: job.input.prompt, regions: job.regions.length, name: job.references[0].name, source: job.source.size };
  });
  expect(stored).toMatchObject({ prompt: 'Candidate prompt', regions: 2, name: 'Candidate reference' });
  expect(stored.source).toBeGreaterThan(0);
});

for (const change of ['source', 'prompt']) {
  test(`a pending restore cannot overwrite a newer ${change} choice`, async ({ page }) => {
    const { old, files } = await workspace(page, 'none');
    await page.evaluate(() => {
      const read = Blob.prototype.arrayBuffer;
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      (window as any).restoreBlocked = false;
      Blob.prototype.arrayBuffer = async function() {
        const buffer = await read.call(this);
        const encoded = btoa(String.fromCharCode(...new Uint8Array(buffer)));
        if (encoded === (window as any).candidateSource) { (window as any).restoreBlocked = true; await gate; }
        return buffer;
      };
      (window as any).releaseRestore = () => { Blob.prototype.arrayBuffer = read; release(); };
    });
    await openCandidate(page);
    await page.waitForFunction(() => (window as any).restoreBlocked);
    await page.locator('#content-dialog [data-close]').click();
    if (change === 'source') {
      await page.locator('#source-upload').setInputFiles({ name: 'Newer source.png', mimeType: 'image/png', buffer: Buffer.from(files.yellow, 'base64') });
      await expect.poll(async () => (await state(page)).source).toEqual([255, 255, 0, 255]);
    } else await page.locator('#prompt').fill('Newer user edit');
    await page.evaluate(() => (window as any).releaseRestore());
    await expect(page.locator('#toast')).toContainText('superseded');
    const current = await state(page);
    expect(current).toMatchObject(change === 'source' ? { source: [255, 255, 0, 255], prompt: old.prompt, alpha: 0 }
      : { source: old.source, prompt: 'Newer user edit', alpha: old.alpha });
    expect(current.references).toEqual(old.references);
    const ownership = await page.evaluate(() => ({ created: (window as any).restoreURLs as string[], revoked: (window as any).restoreRevoked as string[] }));
    expect(ownership.revoked.filter(url => url === ownership.created[0])).toHaveLength(1);
    expect(ownership.revoked).not.toContain(old.references[0]);
  });
}
