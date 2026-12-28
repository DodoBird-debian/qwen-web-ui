import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { openReferenceOptions } from './_ribbon';

for (const scenario of ['png', 'webp', 'jpeg', 'mime-fallback', 'null', 'invalid-header', 'header-mime', 'header-size', 'draw-error', 'close']) {
  test(`reference preparation honors encoding and ownership: ${scenario}`, async ({ page }) => {
    await page.route('**/config.json', route => route.fulfill({ json: {} }));
    await page.route('**/api/runpod/**', route => route.abort());
    await page.goto('/');
    const bytes = await readFile(new URL('../fixtures/worker-result.png', import.meta.url));
    await page.locator('#reference-upload').setInputFiles({ name: 'portrait.png', mimeType: 'image/png', buffer: bytes });
    const card = page.locator('#references .reference-card'); await expect(card).toHaveCount(1);
    await openReferenceOptions(page, 0);
    await page.getByLabel('Reference 1 alias', { exact: true }).fill('Main person');
    await page.getByLabel('Reference 1 alias', { exact: true }).press('Tab');
    await page.getByLabel('Reference 1 role', { exact: true }).selectOption('person');
    const original = await card.evaluate(element => ({ id: (element as HTMLElement).dataset.referenceId,
      url: element.querySelector<HTMLImageElement>('img')!.src }));
    await page.evaluate(async ({ scenario, originalURL }) => {
      const originalBlob = await (await fetch(originalURL)).blob();
      const native = window.createImageBitmap, close = ImageBitmap.prototype.close, encode = HTMLCanvasElement.prototype.toBlob,
        draw = CanvasRenderingContext2D.prototype.drawImage, createURL = URL.createObjectURL, revokeURL = URL.revokeObjectURL;
      const owned = new WeakSet<ImageBitmap>();
      let opened = 0, closed = 0;
      const urls: string[] = [], revoked: string[] = [], canvases: HTMLCanvasElement[] = [];
      window.createImageBitmap = (async (...args: any[]) => {
        const bitmap = await Reflect.apply(native, window, args); owned.add(bitmap); opened++; return bitmap;
      }) as typeof createImageBitmap;
      ImageBitmap.prototype.close = function() { if (owned.delete(this)) closed++; close.call(this); };
      URL.createObjectURL = blob => { const url = createURL(blob); urls.push(url); return url; };
      URL.revokeObjectURL = url => { revoked.push(url); revokeURL(url); };
      CanvasRenderingContext2D.prototype.drawImage = function(...args: any[]) {
        if (this.canvas.width === 128) {
          canvases.push(this.canvas);
          if (scenario === 'draw-error') throw new Error('Fixture draw failure');
        }
        return Reflect.apply(draw, this, args);
      };
      HTMLCanvasElement.prototype.toBlob = function(callback, mime, quality) {
        if (this.width !== 128) return encode.call(this, callback, mime, quality);
        if (scenario === 'null') { callback(null); return; }
        if (scenario === 'invalid-header') { callback(new Blob(['invalid image'], { type: mime })); return; }
        if (scenario === 'header-size') { callback(originalBlob); return; }
        const requested = scenario === 'mime-fallback' || scenario === 'header-mime' ? 'image/png' : mime;
        encode.call(this, blob => callback(blob && scenario === 'header-mime' ? new Blob([blob], { type: mime }) : blob), requested, quality);
      };
      (window as any).encodingOwnership = () => ({ opened, closed, urls, revoked,
        canvasesReleased: canvases.every(canvas => canvas.width === 1 && canvas.height === 1) });
    }, { scenario, originalURL: original.url });
    const modal = page.locator('#content-dialog');
    await modal.getByRole('button', { name: 'Resize / encode', exact: true }).click();
    await page.locator('#compress-size').fill('128');
    const format = ['webp', 'mime-fallback', 'header-mime'].includes(scenario) ? 'webp' : scenario === 'jpeg' ? 'jpeg' : 'png';
    await page.locator('#compress-format').selectOption(format);
    const apply = modal.getByRole('button', { name: 'Apply prepared image', exact: true });
    await modal.getByRole('button', { name: 'Preview encoding', exact: true }).click();
    const success = ['png', 'webp', 'jpeg', 'close'].includes(scenario);
    if (success) {
      await expect(apply).toBeEnabled();
      await expect(modal).toContainText(`${format.toUpperCase()} · 256×256 → 128×128`);
      if (scenario === 'close') await modal.locator('[data-close]').click();
      else {
        await apply.click(); await expect(modal).toBeHidden();
        const accepted = await card.evaluate(async element => {
          const path = '/src/references/images.ts', { inspectImage } = await import(path);
          const url = element.querySelector<HTMLImageElement>('img')!.src;
          const blob = await (await fetch(url)).blob();
          return { id: (element as HTMLElement).dataset.referenceId, url, mime: blob.type, header: inspectImage(await blob.arrayBuffer()) };
        });
        expect(accepted.id).toBe(original.id); expect(accepted.url).not.toBe(original.url);
        expect(accepted.mime).toBe(`image/${format}`); expect(accepted.header).toMatchObject({ mime: accepted.mime, width: 128, height: 128 });
        await openReferenceOptions(page, 0);
        await expect(page.getByLabel('Reference 1 alias', { exact: true })).toHaveValue('Main person');
        await expect(page.getByLabel('Reference 1 role', { exact: true })).toHaveValue('person');
        await modal.locator('[data-close]').click();
        await expect(modal).toBeHidden();
        const ownership = await page.evaluate(() => (window as any).encodingOwnership());
        expect(ownership.revoked).toContain(original.url); expect(ownership.revoked).not.toContain(accepted.url);
        await page.getByRole('button', { name: 'Remove reference 1', exact: true }).click();
        expect((await page.evaluate(() => (window as any).encodingOwnership())).revoked).toContain(accepted.url);
      }
    } else {
      await expect(modal.locator('.notice')).toContainText(scenario === 'mime-fallback' ? /cannot encode WEBP|header does not match/
        : scenario === 'null' ? 'Image encoding failed' : scenario === 'invalid-header' ? 'incomplete'
        : scenario === 'draw-error' ? 'Fixture draw failure' : 'header does not match');
      await expect(apply).toBeDisabled(); await modal.locator('[data-close]').click();
    }
    await expect.poll(async () => {
      const value = await page.evaluate(() => (window as any).encodingOwnership());
      return value.urls.every((url: string) => value.revoked.includes(url));
    }).toBe(true); // Native dialog close cleanup runs in its queued close event.
    const ownership = await page.evaluate(() => (window as any).encodingOwnership());
    expect(ownership.opened).toBeGreaterThan(0); expect(ownership.closed).toBe(ownership.opened);
    expect(ownership.canvasesReleased).toBe(true);
    expect(ownership.urls.every((url: string) => ownership.revoked.includes(url))).toBe(true);
    if (!success || scenario === 'close') {
      expect(ownership.revoked).not.toContain(original.url);
      const preserved = await page.evaluate(async url => Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer())), original.url);
      expect(Buffer.from(preserved)).toEqual(bytes);
      await expect(card).toHaveAttribute('data-reference-id', original.id!);
      await openReferenceOptions(page, 0);
      await expect(page.getByLabel('Reference 1 alias', { exact: true })).toHaveValue('Main person');
    }
  });
}
