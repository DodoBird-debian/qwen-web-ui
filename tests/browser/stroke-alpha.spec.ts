import { expect, test } from '@playwright/test';

for (const tool of ['rectangle', 'ellipse', 'brush', 'erase']) {
  for (const finish of ['up', 'cancel']) {
    test(`${tool} alpha stays current through a held stroke, ${finish}, preparation and undo/redo`, async ({ page }) => {
      await page.route('**/config.json', route => route.fulfill({ json: {} }));
      await page.route('**/api/runpod/**', route => route.abort());
      await page.goto('/');
      await page.evaluate(async tool => {
        const editorPath = '/src/editor/mask-editor.ts', inpaintPath = '/src/editor/inpaint.ts',
          preparePath = '/src/editor/prepare-edit.ts';
        const { MaskEditor } = await import(editorPath), { alphaOf } = await import(inpaintPath),
          { prepareEdit, regionInstructions } = await import(preparePath);
        const viewport = document.createElement('div');
        viewport.id = 'stroke-proof';
        viewport.style.cssText = 'position:fixed;left:0;top:0;width:400px;height:400px;z-index:99999;background:white';
        document.body.append(viewport);
        const editor = new MaskEditor(viewport, () => {});
        const source = document.createElement('canvas'); source.width = source.height = 256;
        const blob: Blob = await new Promise(resolve => source.toBlob(value => resolve(value!)));
        await editor.load(blob);
        editor.invert(); editor.regions[0].instruction = 'First region';
        editor.add(false); editor.regions[1].instruction = 'Second region';
        if (tool === 'erase') editor.invert();
        editor.tool = tool; editor.brushSize = 20;
        const count = (values: Uint8Array) => values.reduce((sum, value) => sum + Number(value > 0), 0);
        const options = { width: 256, height: 256, crop: false, padding: 0, feather: 0 };
        const first = editor.alpha(editor.regions[0].mask), baseline = editor.alpha(editor.mask);
        const proof: any = { editor, alphaOf, count, first, baseline, options, prepareEdit, regionInstructions,
          initial: undefined, middle: undefined, timerRead: false, timerFinished: false };
        editor.mask.addEventListener('pointerdown', (event: PointerEvent) => {
          proof.pointerId = event.pointerId;
          // Model the application's already-scheduled 250 ms preparation timer.
          setTimeout(async () => {
            proof.initial = editor.alpha(editor.mask); proof.initialCopy = [...proof.initial];
            proof.timerRead = editor.drawing;
            try { await prepareEdit(editor, options); } catch (error) { proof.initialError = String(error); }
            proof.timerFinished = true;
          }, 250);
        });
        (window as any).strokeProof = proof;
      }, tool);
      const mask = page.locator('#stroke-proof canvas.mask-layer');
      const box = (await mask.boundingBox())!;
      const point = (fraction: number) => ({ x: box.x + box.width * fraction, y: box.y + box.height * fraction });
      const start = point(.15); await page.mouse.move(start.x, start.y); await page.mouse.down();
      await page.waitForFunction(() => (window as any).strokeProof.timerFinished);
      const middle = point(.35); await page.mouse.move(middle.x, middle.y);
      await page.evaluate(() => {
        const p = (window as any).strokeProof;
        p.middle = p.editor.alpha(p.editor.mask); p.middleCopy = [...p.middle];
      });
      const end = point(.75); await page.mouse.move(end.x, end.y);
      if (finish === 'cancel') await mask.evaluate(element => {
        element.dispatchEvent(new PointerEvent('pointercancel', { pointerId: (window as any).strokeProof.pointerId }));
      });
      await page.mouse.up();
      const result = await page.evaluate(async () => {
        const p = (window as any).strokeProof, e = p.editor;
        const actual = p.alphaOf(e.mask), final = e.alpha(e.mask);
        const same = (a: Uint8Array, b: Uint8Array | number[]) => a.every((value, i) => value === b[i]);
        const prepared = await p.prepareEdit(e, p.options);
        const instructions = p.regionInstructions(e, false);
        const counts = { initial: p.count(p.initial), middle: p.count(p.middle), final: p.count(final) };
        const immutable = same(p.initial, p.initialCopy) && same(p.middle, p.middleCopy);
        e.clear(); const cleared = p.count(e.alpha(e.mask));
        e.undo(); const clearUndo = same(e.alpha(e.mask), final);
        e.redo(); const clearRedo = p.count(e.alpha(e.mask));
        e.undo(); e.invert(); const inverted = e.alpha(e.mask).every((value: number, i: number) => value === 255 - final[i]);
        e.undo(); const invertUndo = same(e.alpha(e.mask), final);
        e.undo(); const strokeUndo = same(e.alpha(e.mask), p.baseline);
        return { counts, immutable, matchesPixels: same(final, actual), cleared, clearUndo, clearRedo,
          inverted, invertUndo, strokeUndo, otherRegion: same(e.alpha(e.regions[0].mask), p.first),
          drawing: e.drawing, timerRead: p.timerRead, instructions, preparedBytes: prepared.snapshot.mask.size };
      });
      expect(result.timerRead).toBe(true); expect(result.drawing).toBe(false);
      expect(result.immutable).toBe(true); expect(result.matchesPixels).toBe(true);
      expect(result.counts.final).toBeGreaterThan(0);
      if (tool === 'erase') expect(result.counts.final).toBeLessThan(result.counts.middle);
      else expect(result.counts.final).toBeGreaterThan(result.counts.middle);
      expect(result.cleared).toBe(0); expect(result.clearUndo).toBe(true); expect(result.clearRedo).toBe(0);
      expect(result.inverted).toBe(true); expect(result.invertUndo).toBe(true); expect(result.strokeUndo).toBe(true);
      expect(result.otherRegion).toBe(true); expect(result.instructions).toContain('Second region');
      expect(result.preparedBytes).toBeGreaterThan(0);
    });
  }
}
