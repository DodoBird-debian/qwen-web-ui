import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';
import fixture from '../fixtures/seed-wire.json' with { type: 'json' };
import { openTab, setPersistence } from './_ribbon';

for (const mode of ['series', 'grid']) {
  test(`exact maximum seeds preserve wire, job, pixel and ZIP identity in ${mode}`, async ({ page }, testInfo) => {
    const bodies: string[] = [], jobs = new Map<string, { seeds: string[]; pixels: string[] }>();
    let pictures: string[] = [], reads = 0, position = 0;
    await page.route('**/config.json', route => route.fulfill({ json: { endpointId: 'seed-proof', serverAuth: true } }));
    await page.route('**/api/runpod/**', route => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith('/run')) {
        const body = route.request().postData()!; bodies.push(body);
        const seed = /"seed":\s*(\d+)/.exec(body)![1], count = Number(/"num_images":\s*(\d+)/.exec(body)![1]);
        const seeds = Array.from({ length: count }, (_, i) => String((BigInt(seed) + BigInt(i)) % (1n << 63n)));
        const pixels = pictures.slice(position, position + count); position += count;
        const id = `job-${jobs.size + 1}`; jobs.set(id, { seeds, pixels });
        return route.fulfill({ json: { id, status: 'IN_QUEUE' } });
      }
      const id = path.split('/').at(-1)!, job = jobs.get(id)!; reads++;
      const output = { id, status: 'COMPLETED', output: { images: job.seeds.map((seed, i) => ({
        seed, width: 256, height: 256, mime_type: 'image/png', image_base64: job.pixels[i],
      })) } };
      // Model the worker's integer JSON tokens, including values above JS's safe range.
      return route.fulfill({ body: JSON.stringify(output).replace(/"seed":"(\d+)"/g, '"seed":$1'), contentType: 'application/json' });
    });
    await page.goto('/');
    await setPersistence(page, true);
    await expect(page.locator('#storage-mode-note')).toContainText('Saved in this browser');
    pictures = await page.evaluate(() => Array.from({ length: 6 }, (_, i) => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
      const ctx = canvas.getContext('2d')!; ctx.fillStyle = `rgb(${i * 30},20,${255 - i * 30})`; ctx.fillRect(0, 0, 256, 256);
      return canvas.toDataURL().split(',')[1];
    }));
    await openTab(page, 'generation');
    await page.locator('#prompt').fill('Exact identity fixture');
    await page.locator('#seed').fill(mode === 'series' ? '9223372036854775806' : '9223372036854775807');
    await page.locator('#width').fill('256'); await page.locator('#height').fill('256');
    await openTab(page, 'grid'); await page.locator('#run-kind').selectOption(mode);
    if (mode === 'series') {
      await openTab(page, 'generation');
      await page.locator('#series-total').fill('6'); await page.locator('#series-batch').selectOption('4');
    } else {
      await page.locator('#grid-x').selectOption('steps'); await page.locator('#grid-x-values').fill('20,40');
      await page.locator('#grid-y').selectOption('cfg'); await page.locator('#grid-y-values').fill('1,2');
      await page.locator('#grid-batch').selectOption('1');
    }
    await expect(page.locator('#generate')).toBeEnabled(); await page.locator('#generate').click();
    const count = mode === 'series' ? 6 : 4;
    await expect(page.locator('#run-progress')).toContainText(`completed · ${count} / ${count}`);
    const expected = mode === 'series' ? fixture.cases.slice(0, 2) : fixture.cases.slice(2);
    expect(bodies).toEqual(expected.map(entry => entry.body)); expect(reads).toBe(expected.length);
    await testInfo.attach('exact-worker-wire', { body: JSON.stringify(bodies), contentType: 'application/json' });
    const stored = await page.evaluate(async ids => {
      const path = '/src/storage/db.ts', { getJob } = await import(path);
      return Promise.all(ids.map(async id => {
        const job = await getJob(`seed-proof:${id}`);
        return { id: job.runpodId, seed: job.input.seed, frames: await Promise.all(job.results.map(async (image: any) => ({
          seed: image.seed, base64: btoa(String.fromCharCode(...new Uint8Array(await image.blob.arrayBuffer()))),
        }))) };
      }));
    }, [...jobs.keys()]);
    stored.forEach((job: any, i: number) => {
      expect(job.seed).toBe(expected[i].expectedSeeds[0]);
      expect(job.frames.map((frame: any) => frame.seed)).toEqual(expected[i].expectedSeeds);
      expect(job.frames.map((frame: any) => frame.base64)).toEqual(jobs.get(job.id)!.pixels);
    });
    const downloading = page.waitForEvent('download');
    await page.locator('#results').getByRole('button', { name: 'Download selected ZIP', exact: true }).click();
    const file = await downloading, archive = unzipSync(await readFile((await file.path())!));
    const manifest = JSON.parse(strFromU8(archive['manifest.json']));
    expect(manifest.images).toHaveLength(count);
    expect(new Set(manifest.images.map((item: any) => item.file)).size).toBe(count);
    manifest.images.forEach((item: any, i: number) => {
      expect(Buffer.from(archive[item.file])).toEqual(Buffer.from(pictures[i], 'base64'));
      expect(item.metadata.seed).toBe(mode === 'series'
        ? ['9223372036854775806', '9223372036854775807', '0', '1', '2', '3'][i] : '9223372036854775807');
      expect(item.metadata.jobId).toBe(mode === 'grid' ? `job-${i + 1}` : i < 4 ? 'job-1' : 'job-2');
    });
  });
}
