import { expect, test } from '@playwright/test';

for (const scenario of ['read', 'decode', 'reverse', 'regions', 'removed', 'source', 'newer-fails', 'stale-read-fails']) {
  test(`mask imports keep the latest region owner: ${scenario}`, async ({ page }) => {
    await page.route('**/config.json', route => route.fulfill({ json: {} }));
    await page.goto('/');
    const result = await page.evaluate(async scenario => {
      const editorPath = '/src/editor/mask-editor.ts', inpaintPath = '/src/editor/inpaint.ts';
      const { MaskEditor } = await import(editorPath), { alphaOf } = await import(inpaintPath);
      const viewport = document.createElement('div'); document.body.append(viewport);
      let changes = 0;
      const editor = new MaskEditor(viewport, () => { changes++; });
      const png = async (value: number) => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 32;
        const ctx = canvas.getContext('2d')!; ctx.fillStyle = `rgb(${value},${value},${value})`; ctx.fillRect(0, 0, 32, 32);
        return new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
      };
      const old = await png(40), newer = await png(200);
      await editor.load(await png(0)); changes = 0;
      const alpha = (mask: HTMLCanvasElement) => alphaOf(mask)[0];
      if (scenario === 'reverse') {
        await editor.importMask(old); await editor.importMask(newer);
        const latest = alpha(editor.mask); editor.undo(); const undone = alpha(editor.mask);
        editor.redo(); return { latest, undone, redone: alpha(editor.mask) };
      }
      let release!: () => void, started!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { started = resolve; });
      const originalRead = old.arrayBuffer.bind(old), originalDecode = window.createImageBitmap,
        originalClose = ImageBitmap.prototype.close;
      let delayedBitmap: ImageBitmap | undefined, staleClosed = 0, olderError = '', newerError = '';
      ImageBitmap.prototype.close = function() { if (this === delayedBitmap) staleClosed++; originalClose.call(this); };
      if (scenario === 'decode') {
        window.createImageBitmap = (async (...args: unknown[]) => {
          const bitmap = await Reflect.apply(originalDecode, window, args);
          if (args[0] === old) { delayedBitmap = bitmap; started(); await gate; }
          return bitmap;
        }) as typeof createImageBitmap;
      } else {
        old.arrayBuffer = async () => {
          started(); await gate;
          if (scenario === 'stale-read-fails') throw new Error('Fixture stale read failure');
          return originalRead();
        };
      }
      const firstTarget = editor.regions[0].id;
      const pending = editor.importMask(old).catch((error: Error) => { olderError = error.message; });
      try {
        await ready;
        if (scenario === 'regions' || scenario === 'removed') editor.add(false);
        if (scenario === 'removed') editor.remove(firstTarget);
        else if (scenario === 'source') await editor.load(await png(0));
        else {
          try { await editor.importMask(scenario === 'newer-fails' ? new Blob(['invalid']) : newer); }
          catch (error) { newerError = (error as Error).message; }
        }
        const before = changes;
        release(); await pending;
        const values = editor.regions.map((region: { mask: HTMLCanvasElement }) => alpha(region.mask));
        const commitsByOlder = changes - before;
        const beforeUndo = alpha(editor.mask); editor.undo(); const undone = alpha(editor.mask);
        return { values, commitsByOlder, staleClosed, olderError, newerError, beforeUndo, undone };
      } finally {
        release(); await pending;
        window.createImageBitmap = originalDecode; ImageBitmap.prototype.close = originalClose;
        viewport.remove();
      }
    }, scenario);
    if (scenario === 'reverse') expect(result).toEqual({ latest: 200, undone: 40, redone: 200 });
    else {
      expect(result.olderError).toBe('');
      expect(result.commitsByOlder).toBe(scenario === 'regions' ? 1 : 0);
      expect(result.staleClosed).toBe(scenario === 'decode' ? 1 : 0);
      expect(result.values).toEqual(scenario === 'regions' ? [40, 200]
        : ['removed', 'source', 'newer-fails'].includes(scenario) ? [0] : [200]);
      if (scenario === 'newer-fails') expect(result.newerError).not.toBe('');
      else expect(result.newerError).toBe('');
      if (scenario === 'read' || scenario === 'decode') expect(result.undone).toBe(0);
    }
  });
}

test('mask import cannot race with or overwrite an active pointer stroke', async ({ page }) => {
  await page.route('**/config.json', route => route.fulfill({ json: {} }));
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const editorPath = '/src/editor/mask-editor.ts', inpaintPath = '/src/editor/inpaint.ts';
    const { MaskEditor } = await import(editorPath), { alphaOf } = await import(inpaintPath);
    const viewport = document.createElement('div');
    viewport.style.width = viewport.style.height = '256px';
    document.body.append(viewport);
    const editor = new MaskEditor(viewport, () => {});
    const png = async (value: number) => {
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 32;
      const ctx = canvas.getContext('2d')!; ctx.fillStyle = `rgb(${value},${value},${value})`; ctx.fillRect(0, 0, 32, 32);
      return new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
    };
    await editor.load(await png(0));
    const imported = await png(120);
    let release!: () => void, started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { started = resolve; });
    const originalDecode = window.createImageBitmap, originalClose = ImageBitmap.prototype.close;
    let delayedBitmap: ImageBitmap | undefined, closed = 0;
    ImageBitmap.prototype.close = function() { if (this === delayedBitmap) closed++; originalClose.call(this); };
    window.createImageBitmap = (async (...args: unknown[]) => {
      const bitmap = await Reflect.apply(originalDecode, window, args);
      if (args[0] === imported) { delayedBitmap = bitmap; started(); await gate; }
      return bitmap;
    }) as typeof createImageBitmap;
    let duringStrokeError = '';
    const pending = editor.importMask(imported);
    try {
      await ready;
      const mask = editor.mask;
      const rect = mask.getBoundingClientRect();
      mask.setPointerCapture = () => {};
      mask.hasPointerCapture = () => false;
      mask.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 1, clientX: rect.left + 8, clientY: rect.top + 8 }));
      try { await editor.importMask(await png(80)); }
      catch (error) { duringStrokeError = (error as Error).message; }
      release();
      await pending;
      mask.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 1, clientX: rect.left + 8, clientY: rect.top + 8 }));
      const afterStroke = alphaOf(editor.mask)[0];
      editor.undo();
      const afterUndo = alphaOf(editor.mask)[0];
      return { duringStrokeError, closed, afterStroke, afterUndo };
    } finally {
      release();
      await pending.catch(() => {});
      window.createImageBitmap = originalDecode;
      ImageBitmap.prototype.close = originalClose;
      viewport.remove();
    }
  });
  expect(result.duringStrokeError).toMatch(/Finish drawing/i);
  expect(result.closed).toBe(1);
  // Brush stroke painted 255 (not overwritten by imported 120), and undo restores 0.
  expect(result.afterStroke).toBe(255);
  expect(result.afterUndo).toBe(0);
});
