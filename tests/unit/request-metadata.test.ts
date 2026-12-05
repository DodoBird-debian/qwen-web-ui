import { expect, it } from 'vitest';
import { DEFAULTS } from '../../src/api/contract';
import type { SavedJob } from '../../src/api/jobs';
import { hasKnownRequest, canRestoreRequest } from '../../src/api/request-metadata';
import { planGrid, planSeries, savePlan } from '../../src/generation/plan';
import { linkedJobMetadata } from '../../src/generation/series-checkpoint';
import { mergeJobImages } from '../../src/storage/indexeddb';
import * as db from '../../src/storage/db';

function fixture(grid = false) {
  const input = { ...DEFAULTS, prompt: 'Original request', seed: '42', width: 256, height: 256, num_inference_steps: 8 };
  const plan = grid ? planGrid(input, 'cfg', '1,2', 'none', '', '', 1) : planSeries(input, 2, 2);
  const stored = { plan: savePlan(plan), model: 'turbo' as const };
  const cells = Object.fromEntries(plan.cells.map((cell, i) => [cell.id, { status: 'running' as const,
    job: { id: grid ? `ep:job-${i}` : 'ep:job', runpodId: grid ? `job-${i}` : 'job', status: 'IN_QUEUE',
      created: 1, seed: '42', count: grid ? 1 : 2 } }]));
  const progress = { id: 'series', endpoint: 'ep', title: 'Original', count: 2, started: 1,
    state: 'stopped' as const, error: '', checkedUnknown: [], cells };
  return { plan, stored, progress };
}

it('rebuilds exact batch seed/count, steps and model from accepted links', () => {
  const { plan, stored, progress } = fixture();
  expect(linkedJobMetadata(progress, stored, plan, 'ep', 'job')).toMatchObject({
    id: 'ep:job', model: 'turbo', metadataKnown: true,
    input: { prompt: 'Original request', seed: '42', num_images: 2, num_inference_steps: 8 } });
});

it.each(['endpoint', 'id', 'provider-id', 'count', 'seed', 'cfg', 'cell', 'model'])
  ('refuses mismatched accepted %s instead of attaching edit metadata', mismatch => {
    const { plan, stored, progress } = fixture(), cells = Object.values(progress.cells);
    if (mismatch === 'endpoint') progress.endpoint = 'other';
    if (mismatch === 'id') cells[0].job.id = 'ep:other';
    if (mismatch === 'provider-id') cells[0].job.runpodId = 'other';
    if (mismatch === 'count') cells[0].job.count = 1;
    if (mismatch === 'seed') cells[0].job.seed = '43';
    if (mismatch === 'cfg') plan.cells[1].input.true_cfg_scale = 2;
    if (mismatch === 'cell') { progress.cells['foreign-cell'] = cells[1]; delete progress.cells[plan.cells[1].id]; }
    if (mismatch === 'model') (stored as any).model = 'foreign';
    expect(linkedJobMetadata(progress, stored, plan, 'ep', 'job')).toBeUndefined();
  });

it('distinguishes same-seed comparison jobs and their CFG inputs', () => {
  const { plan, stored, progress } = fixture(true);
  expect(linkedJobMetadata(progress, stored, plan, 'ep', 'job-0')!.input.true_cfg_scale).toBe(1);
  expect(linkedJobMetadata(progress, stored, plan, 'ep', 'job-1')!.input.true_cfg_scale).toBe(2);
});

it('distinguishes explicit unknown metadata and exact legacy placeholders from known requests', () => {
  const unknown = { input: { ...DEFAULTS }, metadataKnown: false } as SavedJob;
  expect(hasKnownRequest(unknown)).toBe(false); expect(canRestoreRequest(unknown)).toBe(true);
  expect(canRestoreRequest({ ...unknown, metadataKnown: undefined })).toBe(true);
  expect(canRestoreRequest({ ...unknown, metadataKnown: undefined, input: { ...DEFAULTS, width: 256 } })).toBe(false);
  expect(canRestoreRequest({ ...unknown, metadataKnown: true })).toBe(false);
});

it('keeps known metadata and every raw/pending byte when a stale placeholder is saved afterward', async () => {
  const { plan, stored, progress } = fixture();
  const metadata = linkedJobMetadata(progress, stored, plan, 'ep', 'job')!;
  const raw = { seed: '42', width: 256, height: 256, mime: 'image/png', blob: new Blob(['raw']) };
  const pending = { ...raw, seed: '43', blob: new Blob(['pending']) };
  const known = { ...metadata, results: [raw], pendingResults: [pending] };
  const stale = { ...known, input: { ...DEFAULTS }, metadataKnown: false, model: undefined };
  const merged = await mergeJobImages(known, stale);
  expect(merged.input).toEqual(metadata.input); expect(merged.model).toBe('turbo'); expect(merged.metadataKnown).toBe(true);
  expect(merged.results![0].blob).toBe(raw.blob); expect(merged.pendingResults![0].blob).toBe(pending.blob);
});

it('persists a metadata-only enrichment even when an older placeholder already owns raw frames', async () => {
  await db.setPersistence(false);
  const { plan, stored, progress } = fixture(), metadata = linkedJobMetadata(progress, stored, plan, 'ep', 'job')!;
  const raw = { seed: '42', width: 256, height: 256, mime: 'image/png', blob: new Blob(['raw']) };
  try {
    await db.put('jobs', { ...metadata, input: { ...DEFAULTS }, model: undefined, metadataKnown: false, results: [raw] });
    await db.put('jobs', metadata);
    const saved = (await db.getJob(metadata.id))!;
    expect(saved.input).toEqual(metadata.input); expect(saved.metadataKnown).toBe(true);
    expect(await saved.results![0].blob.text()).toBe('raw');
  } finally { await db.remove('jobs', metadata.id); }
});

it('retains restored provenance when a legacy known-request writer lacks the new flag/model fields', async () => {
  const { plan, stored, progress } = fixture(), metadata = linkedJobMetadata(progress, stored, plan, 'ep', 'job')!;
  const merged = await mergeJobImages(metadata, { ...metadata, model: undefined, metadataKnown: undefined });
  expect(merged.model).toBe('turbo'); expect(merged.metadataKnown).toBe(true);
});
