import { expect, test, type Page } from '@playwright/test';

async function setup(page: Page) {
  await page.route('**/config.json', route => route.fulfill({ json: {} }));
  await page.goto('/');
}

test('plain trim and equivalent center focus export the same opaque JPEG without flattening', async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const path = '/src/export/encode.ts', { encodeExport } = await import(path);
    const source = document.createElement('canvas'); source.width = source.height = 32;
    const ctx = source.getContext('2d')!; ctx.fillStyle = 'red'; ctx.fillRect(8, 8, 16, 16);
    const blob = await new Promise<Blob>(resolve => source.toBlob(value => resolve(value!)));
    const plain = await encodeExport(blob, { format: 'jpeg', quality: 95, trim: true });
    const focused = await encodeExport(blob, { format: 'jpeg', quality: 95, trim: true, focus: { x: .5, y: .5 } });
    const bitmap = await createImageBitmap(plain.blob);
    const size = [bitmap.width, bitmap.height]; bitmap.close();
    return { alpha: plain.hasAlpha, focusedAlpha: focused.hasAlpha, crop: plain.trimmed, focusedCrop: focused.trimmed,
      size, mime: plain.blob.type, identical: [...new Uint8Array(await plain.blob.arrayBuffer())]
        .join(',') === [...new Uint8Array(await focused.blob.arrayBuffer())].join(',') };
  });
  expect(result).toEqual({ alpha: false, focusedAlpha: false, crop: { x: 8, y: 8, width: 16, height: 16 },
    focusedCrop: { x: 8, y: 8, width: 16, height: 16 }, size: [16, 16], mime: 'image/jpeg', identical: true });
});

for (const format of ['png', 'webp', 'jpeg']) {
  test(`internal transparency survives trim and requires explicit JPEG flattening: ${format}`, async ({ page }) => {
    await setup(page);
    const result = await page.evaluate(async format => {
      const path = '/src/export/encode.ts', { encodeExport } = await import(path);
      const source = document.createElement('canvas'); source.width = source.height = 32;
      const ctx = source.getContext('2d')!; ctx.fillStyle = 'red'; ctx.fillRect(8, 8, 16, 16); ctx.clearRect(13, 13, 6, 6);
      const blob = await new Promise<Blob>(resolve => source.toBlob(value => resolve(value!)));
      let message = '';
      if (format === 'jpeg') {
        try { await encodeExport(blob, { format, quality: 100, trim: true }); }
        catch (error) { message = (error as Error).message; }
      }
      const encoded = await encodeExport(blob, { format, quality: 100, trim: true,
        ...(format === 'jpeg' ? { background: '#0000ff' } : {}) });
      const bitmap = await createImageBitmap(encoded.blob), output = document.createElement('canvas');
      output.width = output.height = 16; output.getContext('2d')!.drawImage(bitmap, 0, 0); bitmap.close();
      return { alpha: encoded.hasAlpha, crop: encoded.trimmed, mime: encoded.blob.type, message,
        pixel: [...output.getContext('2d')!.getImageData(8, 8, 1, 1).data] };
    }, format);
    expect(result.alpha).toBe(true);
    expect(result.crop).toEqual({ x: 8, y: 8, width: 16, height: 16 });
    expect(result.mime).toBe(`image/${format}`);
    if (format === 'jpeg') {
      expect(result.message).toContain('JPEG removes transparency');
      expect(result.pixel[3]).toBe(255); expect(result.pixel[2]).toBeGreaterThan(120);
      expect(result.pixel[0]).toBeLessThan(80);
    } else { expect(result.message).toBe(''); expect(result.pixel[3]).toBe(0); }
  });
}

test('all-transparent trim remains a transparent pixel and JPEG needs its selected background', async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const path = '/src/export/encode.ts', { encodeExport } = await import(path);
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 32;
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!)));
    const png = await encodeExport(blob, { format: 'png', quality: 100, trim: true });
    let message = '';
    try { await encodeExport(blob, { format: 'jpeg', quality: 100, trim: true }); }
    catch (error) { message = (error as Error).message; }
    const jpeg = await encodeExport(blob, { format: 'jpeg', quality: 100, trim: true, background: '#123456' });
    const image = await createImageBitmap(jpeg.blob); canvas.width = canvas.height = 1;
    canvas.getContext('2d')!.drawImage(image, 0, 0); image.close();
    return { crop: png.trimmed, alpha: png.hasAlpha, jpegAlpha: jpeg.hasAlpha, message,
      pixel: [...canvas.getContext('2d')!.getImageData(0, 0, 1, 1).data] };
  });
  expect(result.crop).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  expect(result.alpha).toBe(true); expect(result.jpegAlpha).toBe(true);
  expect(result.message).toContain('JPEG removes transparency');
  expect(result.pixel[3]).toBe(255);
  for (const [index, channel] of [18, 52, 86].entries()) expect(Math.abs(result.pixel[index] - channel)).toBeLessThanOrEqual(3);
});

test('fractional focus and resizing report actual rendered alpha consistently across formats', async ({ page }) => {
  await setup(page);
  const rows = await page.evaluate(async () => {
    const path = '/src/export/encode.ts', { encodeExport } = await import(path);
    const source = document.createElement('canvas'); source.width = source.height = 32;
    const ctx = source.getContext('2d')!; ctx.fillStyle = 'red'; ctx.fillRect(8, 8, 16, 16);
    const blob = await new Promise<Blob>(resolve => source.toBlob(value => resolve(value!)));
    const rows = [];
    for (const [width, height] of [[7, 11], [64, 37]]) {
      const options = { quality: 95, trim: true, width, height, focus: { x: .37, y: .61 } };
      const png = await encodeExport(blob, { ...options, format: 'png' });
      const bitmap = await createImageBitmap(png.blob), output = document.createElement('canvas');
      output.width = width; output.height = height; output.getContext('2d')!.drawImage(bitmap, 0, 0); bitmap.close();
      const pixels = output.getContext('2d')!.getImageData(0, 0, width, height).data;
      const transparent = pixels.some((value, index) => index % 4 === 3 && value < 255);
      let message = '', jpegAlpha: boolean | undefined;
      try { jpegAlpha = (await encodeExport(blob, { ...options, format: 'jpeg' })).hasAlpha; }
      catch (error) { message = (error as Error).message; }
      rows.push({ transparent, reported: png.hasAlpha, jpegAlpha, message, crop: png.trimmed,
        width: png.width, height: png.height });
    }
    return rows;
  });
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.reported).toBe(row.transparent);
    if (row.transparent) expect(row.message).toContain('JPEG removes transparency');
    else { expect(row.message).toBe(''); expect(row.jpegAlpha).toBe(false); }
    expect(Number.isInteger(row.crop.width) && Number.isInteger(row.crop.height)).toBe(false);
  }
});

test('untrimmed margins still require flattening and rejected JPEG closes its bitmap', async ({ page }) => {
  await setup(page);
  const result = await page.evaluate(async () => {
    const path = '/src/export/encode.ts', { encodeExport } = await import(path);
    const source = document.createElement('canvas'); source.width = source.height = 32;
    source.getContext('2d')!.fillRect(8, 8, 16, 16);
    const blob = await new Promise<Blob>(resolve => source.toBlob(value => resolve(value!)));
    const nativeClose = ImageBitmap.prototype.close; let closes = 0, message = '';
    ImageBitmap.prototype.close = function() { closes++; nativeClose.call(this); };
    try { await encodeExport(blob, { format: 'jpeg', quality: 95, trim: false }); }
    catch (error) { message = (error as Error).message; }
    finally { ImageBitmap.prototype.close = nativeClose; }
    return { closes, message };
  });
  expect(result.closes).toBe(1); expect(result.message).toContain('JPEG removes transparency');
});
