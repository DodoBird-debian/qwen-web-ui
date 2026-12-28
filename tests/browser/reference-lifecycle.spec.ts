import { expect, test } from '@playwright/test';
import { selectEditMode } from './_ribbon';

for (const failure of ['error', 'abort', 'throw', 'bitmap', 'none']) {
  test(`reference URL ownership survives preparation ${failure}`, async ({ page }) => {
    await page.route('**/config.json', route => route.fulfill({ json: {} }));
    await page.goto('/');
    const result = await page.evaluate(async failure => {
      const path = '/src/references/images.ts', { loadReference, releaseReference } = await import(path);
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 32;
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!)));
      const originalReader = window.FileReader, originalBitmap = window.createImageBitmap,
        create = URL.createObjectURL, revoke = URL.revokeObjectURL;
      let created = 0, revoked = 0, message = '', loaded = false;
      URL.createObjectURL = value => { created++; return create(value); };
      URL.revokeObjectURL = value => { revoked++; revoke(value); };
      if (failure === 'bitmap') window.createImageBitmap = async () => { throw new Error('Fixture bitmap failure'); };
      else if (failure !== 'none') {
        window.FileReader = class extends originalReader {
          readAsDataURL() {
            if (failure === 'throw') throw new DOMException('Fixture synchronous read failure', 'NotReadableError');
            queueMicrotask(() => this.dispatchEvent(new ProgressEvent(failure)));
          }
        };
      }
      try {
        const reference = await loadReference(blob, 'fixture');
        loaded = !!reference.base64 && reference.width === 32;
        releaseReference(reference);
      } catch (error) { message = (error as Error).message; }
      finally { window.FileReader = originalReader; window.createImageBitmap = originalBitmap;
        URL.createObjectURL = create; URL.revokeObjectURL = revoke; }
      return { created, revoked, loaded, message };
    }, failure);
    if (failure === 'none') expect(result).toEqual({ created: 1, revoked: 1, loaded: true, message: '' });
    else {
      expect(result.loaded).toBe(false);
      // A valid implementation may allocate then clean up, or allocate only
      // after preparation succeeds. Failures must leave no owned URL behind.
      expect(result.created).toBe(result.revoked);
      expect(result.message).not.toBe('');
    }
  });
}

test('concurrent reference drops cannot exceed the 8-reference inpaint cap', async ({ page }) => {
  await page.route('**/config.json', route => route.fulfill({ json: {} }));
  await page.goto('/');
  // Switch to inpaint mode (2 reserved slots -> max 8 user references).
  await selectEditMode(page, 'inpaint');
  const result = await page.evaluate(async () => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = 16;
    const blob = await new Promise<Blob>(resolve => canvas.toBlob(value => resolve(value!)));
    const makeBatch = (prefix: string, count: number) => {
      const dt = new DataTransfer();
      for (let i = 0; i < count; i++) dt.items.add(new File([blob], `${prefix}-${i}.png`, { type: 'image/png' }));
      return dt;
    };
    const dropZone = document.querySelector<HTMLElement>('#drop-zone')!;
    // Fire two concurrent drops of 5 files each (5 <= 8 individually, 10 > 8 combined).
    const drop1 = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: makeBatch('a', 5) });
    const drop2 = new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: makeBatch('b', 5) });
    dropZone.dispatchEvent(drop1);
    dropZone.dispatchEvent(drop2);
    await new Promise(resolve => setTimeout(resolve, 400));
    const cards = document.querySelectorAll('#references .reference-card').length;
    const toastText = document.querySelector('#toast')?.textContent || '';
    return { cards, toastText };
  });
  expect(result.cards).toBe(5);
  expect(result.toastText).toMatch(/At most ten references/i);
});
