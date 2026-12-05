import { describe, expect, it } from 'vitest';
import { mergeJobImages } from '../../src/storage/indexeddb';
import * as db from '../../src/storage/db';
import { DEFAULTS } from '../../src/api/contract';
import { transformFor } from '../../src/editor/geometry';
import type { InpaintSnapshot } from '../../src/editor/inpaint';
import type { ResultImage, SavedJob } from '../../src/api/jobs';

const frame = (text = 'raw!'): ResultImage => ({ seed: '42', width: 256, height: 256,
  mime: 'image/png', blob: new Blob([text], { type: 'image/png' }) });
const edit = (): InpaintSnapshot => ({ source: new Blob(['source']), mask: new Blob(['mask']),
  transform: transformFor(256, 256, 256, 256, null, 0) });
const job = (results: ResultImage[], inpaint: InpaintSnapshot | undefined = edit()): SavedJob => ({
  id: 'ep:composite', endpoint: 'ep', runpodId: 'composite', created: 1, status: 'COMPLETED',
  input: { ...DEFAULTS, prompt: 'fixture', seed: '42' }, results, inpaint,
});
const composite = () => new Blob(['valid composite'], { type: 'image/png' });

describe('same-seed composite ownership', () => {
  it('enriches an identical raw frame after all blobs and snapshot geometry were cloned', async () => {
    const raw = frame(), before = job([raw]);
    before.error = 'Local composite failed. Raw output is available.';
    const next = structuredClone(before); next.error = undefined; next.results![0].composite = composite();
    expect(next.results![0].blob).not.toBe(raw.blob);
    const merged = await mergeJobImages(before, next);
    expect(merged.results![0].blob).toBe(raw.blob);
    expect(merged.results![0].composite).toBeDefined();
    expect(await merged.results![0].composite!.text()).toBe('valid composite');
    expect(merged.error).toBeUndefined();
    const stale = await mergeJobImages(merged, before);
    expect(stale.results![0].composite).toBe(merged.results![0].composite);
    expect(stale.error).toBeUndefined();
  });

  it.each(['raw', 'mime', 'dimensions', 'source', 'mask', 'transform', 'placement'] as const)(
    'rejects composite enrichment for conflicting %s identity', async conflict => {
      const before = job([frame()]), next = structuredClone(before);
      next.results![0].composite = composite();
      if (conflict === 'raw') next.results![0].blob = new Blob(['else'], { type: 'image/png' }); // Same size.
      if (conflict === 'mime') next.results![0].mime = 'image/webp';
      if (conflict === 'dimensions') next.results![0].width = 512;
      if (conflict === 'source') next.inpaint!.source = new Blob(['other!']);
      if (conflict === 'mask') next.inpaint!.mask = new Blob(['else']);
      if (conflict === 'transform') next.inpaint!.transform.padX = 1;
      if (conflict === 'placement') next.inpaint!.placement = { x: 1, y: 0, width: 256, height: 256 };
      const merged = await mergeJobImages(before, next);
      expect(merged.results![0].blob).toBe(before.results![0].blob);
      expect(merged.results![0].composite).toBeUndefined();
      expect(merged.inpaint).toBe(before.inpaint);
      expect(merged.warning).toContain('different raw pixels or edit settings');
    });

  it('retains distinct seeds during concurrent session saves and a subsequent read', async () => {
    await db.setPersistence(false);
    const before = job([frame()]);
    const enriched = structuredClone(before); enriched.results![0].composite = composite();
    const sibling = { ...structuredClone(before), results: [{ ...frame('next'), seed: '43' }] };
    await db.put('jobs', before);
    try {
      await Promise.all([db.put('jobs', enriched), db.put('jobs', sibling)]);
      const stored = await db.getJob(before.id);
      expect(stored!.results!.map(image => image.seed).sort()).toEqual(['42', '43']);
      expect(await stored!.results!.find(image => image.seed === '42')!.composite!.text()).toBe('valid composite');
    } finally { await db.remove('jobs', before.id); }
  });

  it('reads large matching blobs in bounded chunks and detects a changed final chunk', async () => {
    const bytes = new Uint8Array(2 * 1024 * 1024 + 1); bytes[bytes.length - 1] = 1;
    const before = job([{ ...frame(), blob: new Blob([bytes], { type: 'image/png' }) }]);
    const next = structuredClone(before); next.results![0].composite = composite();
    expect((await mergeJobImages(before, next)).results![0].composite).toBeDefined();
    bytes[bytes.length - 1] = 2; next.results![0].blob = new Blob([bytes], { type: 'image/png' });
    expect((await mergeJobImages(before, next)).results![0].composite).toBeUndefined();
  });

  it('does not replace an already stored composite with another writer\'s version', async () => {
    const before = job([{ ...frame(), composite: composite() }]), next = structuredClone(before);
    next.results![0].composite = new Blob(['different composite']);
    const merged = await mergeJobImages(before, next);
    expect(merged.results![0].composite).toBe(before.results![0].composite);
  });

  it('does not assign a new edit context to a stored composite whose provenance is unknown', async () => {
    const before = { ...job([{ ...frame(), composite: composite() }]), inpaint: undefined };
    const next = { ...structuredClone(before), inpaint: edit() };
    const merged = await mergeJobImages(before, next);
    expect(merged.inpaint).toBeUndefined();
    expect(merged.results![0].composite).toBe(before.results![0].composite);
  });
});
