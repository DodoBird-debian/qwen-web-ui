import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

for (const scenario of ['matching', 'over-limit', 'mismatch', 'rotated', 'animated', 'malformed', 'postdecode-mismatch', 'stale-source']) {
  test(`mask admission preserves ownership and bounds decoding: ${scenario}`, async ({ page }) => {
    const filename = scenario === 'over-limit' ? 'oversized-mask.png' : scenario === 'rotated' ? 'oriented-mask.jpg'
      : scenario === 'animated' ? 'animated-mask.png' : undefined;
    const base64 = filename ? (await readFile(new URL(`../fixtures/${filename}`, import.meta.url))).toString('base64') : '';
    await page.route('**/config.json', route => route.fulfill({ json: {} }));
    await page.goto('/');
    const result = await page.evaluate(async ({ scenario, base64 }) => {
      const editorPath = '/src/editor/mask-editor.ts', inpaintPath = '/src/editor/inpaint.ts', imagePath = '/src/references/images.ts';
      const { MaskEditor } = await import(editorPath), { alphaOf } = await import(inpaintPath), { inspectImage } = await import(imagePath);
      const viewport = document.createElement('div'); document.body.append(viewport);
      let changes = 0;
      const editor = new MaskEditor(viewport, () => changes++);
      const png = async (width: number, height: number, gray = 128) => {
        const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
        const ctx = canvas.getContext('2d')!; ctx.fillStyle = `rgb(${gray},${gray},${gray})`; ctx.fillRect(0, 0, width, height);
        return new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
      };
      const source = await png(256, scenario === 'rotated' ? 128 : 256);
      const alternate = await png(128, 128);
      await editor.load(source); editor.invert();
      let blob = base64 ? new Blob([Uint8Array.from(atob(base64), char => char.charCodeAt(0))]) : await png(256, 256);
      if (scenario === 'mismatch') blob = alternate;
      if (scenario === 'malformed') blob = new Blob(['invalid image']);
      const header = scenario === 'malformed' || scenario === 'animated' ? undefined : inspectImage(await blob.arrayBuffer());
      const before = changes, revision = editor.pixelRevision;
      const native = window.createImageBitmap, close = ImageBitmap.prototype.close, create = document.createElement;
      let calls = 0, closed = 0, canvases = 0, error = '';
      const owned = new WeakSet<ImageBitmap>();
      window.createImageBitmap = (async (...args: any[]) => {
        if (args[0] === blob) {
          calls++;
          if (scenario === 'over-limit') throw new Error('Oversized native decode must never start');
          const bitmap = await Reflect.apply(native, window, scenario === 'postdecode-mismatch' ? [alternate] : args);
          owned.add(bitmap); return bitmap;
        }
        return Reflect.apply(native, window, args);
      }) as typeof createImageBitmap;
      ImageBitmap.prototype.close = function() { if (owned.delete(this)) closed++; close.call(this); };
      document.createElement = ((...args: any[]) => {
        if (args[0] === 'canvas') canvases++;
        return Reflect.apply(create, document, args);
      }) as typeof document.createElement;
      let extraChanges = 0;
      try {
        if (scenario === 'stale-source') {
          const read = blob.arrayBuffer.bind(blob); let release!: () => void, started!: () => void;
          const gate = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { started = resolve; });
          blob.arrayBuffer = async () => { started(); await gate; return read(); };
          const pending = editor.importMask(blob);
          await ready; await editor.load(source); const afterSource = changes;
          release(); await pending; extraChanges = changes - afterSource;
        } else await editor.importMask(blob);
      } catch (failure) { error = (failure as Error).message; }
      finally { window.createImageBitmap = native; ImageBitmap.prototype.close = close; document.createElement = create; }
      const values = alphaOf(editor.mask);
      return { calls, closed, canvases, error, header, changes: changes - before,
        revision: editor.pixelRevision - revision, alpha: values[0], uniform: values.every((value: number) => value === values[0]), extraChanges };
    }, { scenario, base64 });
    const success = ['matching', 'rotated'].includes(scenario);
    expect(result.calls).toBe(success || scenario === 'postdecode-mismatch' ? 1 : 0);
    expect(result.closed).toBe(result.calls);
    expect(result.uniform).toBe(true);
    if (success) {
      expect(result.error).toBe(''); expect(result.changes).toBe(1); expect(result.revision).toBe(1);
      expect(result.alpha).toBe(scenario === 'matching' ? 128 : 255);
      expect(result.canvases).toBe(1);
    } else if (scenario === 'stale-source') {
      expect(result.error).toBe(''); expect(result.extraChanges).toBe(0); expect(result.alpha).toBe(0);
    } else {
      expect(result.changes).toBe(0); expect(result.revision).toBe(0); expect(result.alpha).toBe(255);
      expect(result.canvases).toBe(0);
      expect(result.error).toMatch(scenario === 'over-limit' ? /20 million pixels/ : scenario === 'animated' ? /Animated/ : scenario === 'malformed' ? /incomplete|single-frame/ : /dimensions must match/);
    }
  });
}
