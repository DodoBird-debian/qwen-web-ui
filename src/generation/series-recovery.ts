import type { ModelVariant } from '../api/endpoints';
import type { SavedJob } from '../api/jobs';
import { hasKnownRequest } from '../api/request-metadata';
import { nextSeed } from '../api/contract';
import { missingImageMessage, missingImageStatus } from '../api/delivery';
import { TERMINAL } from '../api/runpod';
import { getJob } from '../storage/db';
import { sameBlob } from '../storage/indexeddb';
import type { PlanCell, PlannedRequest } from './plan';
import type { AcceptedJobLink, CellResult, SeriesRunner } from './runner';

export function acceptedJob(job: SavedJob): AcceptedJobLink {
  return { id: job.id, runpodId: job.runpodId, seed: job.input?.seed ?? '', count: job.input?.num_images ?? 0 };
}

/** Preserve the accepted attempts of this logical cell, never infer ownership from a seed. */
export function attemptsFor(cell: CellResult): AcceptedJobLink[] {
  const latest = cell.accepted ?? (cell.job && acceptedJob(cell.job));
  const links = [...(cell.attempts ?? []), ...(latest ? [latest] : [])];
  return links.filter((link, i) => links.findIndex(other => other.id === link.id && other.runpodId === link.runpodId &&
    other.seed === link.seed && other.count === link.count) === i);
}

function sameSigmas(a: readonly number[] | undefined, b: readonly number[] | undefined): boolean {
  if (a !== undefined && !Array.isArray(a)) return false;
  if (b !== undefined && !Array.isArray(b)) return false;
  const left = a && a.length > 0 ? a : undefined;
  const right = b && b.length > 0 ? b : undefined;
  if (!left && !right) return true;
  if (!left || !right || left.length !== right.length) return false;
  return left.every((value, i) => value === right[i]);
}

export function sameParameters(job: SavedJob, cell: PlanCell) {
  const a = job.input, b = cell.input;
  const keys = ['prompt', 'width', 'height', 'num_inference_steps', 'output_format', 'quality',
    'transparent', 'true_cfg_scale', 'negative_prompt', 'output_resolution', 'use_kv_cache'] as const;
  return keys.every(key => a[key] === b[key]) &&
    (a.aspect_ratio ?? undefined) === (b.aspect_ratio ?? undefined) &&
    sameSigmas(a.sigmas, b.sigmas) &&
    (a.delivery_policy ?? 'fit') === (b.delivery_policy ?? 'fit') &&
    (a.transparent_prompt_wrap ?? true) === (b.transparent_prompt_wrap ?? true) &&
    Array.isArray(a.images) &&
    a.images.length === b.images.length && a.images.every((image, i) => image === b.images[i]);
}

/** A seed is proof only within the accepted job and the same generation request. */
export function resolveSavedCell(cell: PlanCell, previous: CellResult, found: SavedJob | undefined,
  endpoint: string, model?: ModelVariant): CellResult {
  const accepted = previous.accepted ?? (previous.job && acceptedJob(previous.job));
  const attempts = attemptsFor(previous);
  if (!accepted) return ['completed', 'omitted'].includes(previous.status)
    ? { ...previous, status: 'unavailable', result: undefined, error: 'The accepted job identity is missing. Reconcile this image before continuing.' }
    : previous;
  const unavailable = (message: string): CellResult => ({ ...previous, accepted, attempts,
    status: 'unavailable', result: undefined, error: message });
  if (!found) return unavailable('The saved job is unavailable. Retrieve its accepted job ID before generating again.');
  let seeds: string[];
  try {
    if (!Number.isInteger(accepted.count) || accepted.count < 1 || accepted.count > 4) throw new Error();
    seeds = Array.from({ length: accepted.count }, (_, i) => nextSeed(accepted.seed, i));
  } catch { return unavailable('The saved request identity is invalid. Reconcile this job before continuing.'); }
  if (!hasKnownRequest(found) || !found.input || found.id !== accepted.id || found.runpodId !== accepted.runpodId || found.endpoint !== endpoint ||
      (model && found.model && found.model !== model) || found.input.seed !== accepted.seed ||
      found.input.num_images !== accepted.count || !seeds.includes(cell.input.seed) || !sameParameters(found, cell))
    return unavailable('The saved result belongs to a different request. Reconcile this job before continuing.');
  const matches = found.results?.filter(image => image.seed === cell.input.seed) ?? [];
  if (!found.protocolError && (new Set(found.results?.map(image => image.seed)).size !== (found.results?.length ?? 0) ||
      found.results?.some(image => !seeds.includes(image.seed))))
    return unavailable('The saved result has conflicting image identities. Inspect it before continuing.');
  const candidate = matches.length === 1 ? matches[0] : undefined;
  const result = candidate && candidate.blob instanceof Blob && candidate.blob.size > 0 &&
    Number.isInteger(candidate.width) && Number.isInteger(candidate.height) &&
    candidate.width > 0 && candidate.height > 0 &&
    (cell.input.aspect_ratio === 'auto' || (candidate.width <= cell.input.width && candidate.height <= cell.input.height)) &&
    ['image/png', 'image/jpeg', 'image/webp'].includes(candidate.mime) ? candidate : undefined;
  const terminal = TERMINAL.has(found.status) || ['WORKER_ERROR', 'EXPIRED'].includes(found.status);
  if (!terminal) return { job: found, accepted, attempts, result, status: 'running', error: found.error };
  if (result) return { job: found, accepted, attempts, result, status: 'completed', error: found.error };
  const missing = missingImageStatus(found, cell.input.seed);
  if (candidate || previous.status === 'completed' || missing !== 'omitted')
    return { job: found, accepted, attempts, status: missing === 'recoverable' ? 'recoverable' : 'unavailable',
      error: candidate ? 'The saved image bytes are unavailable. Retrieve the accepted job before generating again.' : missingImageMessage(found, cell.input.seed) };
  return { job: found, accepted, attempts, status: found.status === 'COMPLETED' ? 'omitted' : found.status === 'CANCELLED' ? 'cancelled' : 'failed',
    error: found.error || missingImageMessage(found, cell.input.seed) };
}

/** Refresh after awaits too; in-flight request markers keep their original job links for this check. */
export async function refreshSeriesResults(runner: SeriesRunner, scope: { endpoint: string; model: ModelVariant },
  inFlight?: { request: PlannedRequest; original: CellResult[] }, read: typeof getJob = getJob) {
  const originals = new Map(inFlight?.request.cells.map((cell, i) => [cell.id, inFlight.original[i]]));
  const jobs = new Map<string, SavedJob | undefined>();
  for (const cell of runner.plan.cells) {
    const previous = originals.get(cell.id) ?? runner.cells.get(cell.id)!;
    const identity = previous.accepted ?? (previous.job && acceptedJob(previous.job));
    if (!identity) {
      const next = resolveSavedCell(cell, previous, undefined, scope.endpoint, scope.model);
      if (next !== previous) runner.cells.set(cell.id, next);
      continue;
    }
    if (!jobs.has(identity.id)) jobs.set(identity.id, await read(identity.id));
    const found = jobs.get(identity.id);
    const next = resolveSavedCell(cell, previous, found, scope.endpoint, scope.model);
    // Storage returns fresh Blob wrappers even for unchanged verified pixels.
    // Preserve preview resources only after checking identity and actual bytes.
    const old = previous.result, result = next.result;
    if (old && result && old.seed === result.seed && old.id === result.id && old.width === result.width &&
        old.height === result.height && old.mime === result.mime && previous.job?.id === next.job?.id) {
      const blob = await sameBlob(old.blob, result.blob) ? old.blob : result.blob;
      const composite = old.composite && result.composite && await sameBlob(old.composite, result.composite)
        ? old.composite : result.composite;
      next.result = { ...result, blob, composite };
    }
    const position = inFlight?.request.cells.findIndex(item => item.id === cell.id) ?? -1;
    if (position >= 0) {
      inFlight!.original[position] = next;
      if (!['completed', 'unavailable', 'recoverable', 'running'].includes(next.status)) continue;
    }
    runner.cells.set(cell.id, next);
    if (next.job && next.job === found) {
      const index = runner.jobs.findIndex(job => job.id === found.id);
      if (index < 0) runner.jobs.push(found); else runner.jobs[index] = found;
    }
  }
  if (!runner.active) {
    if ([...runner.cells.values()].some(cell => cell.job?.protocolError)) runner.state = 'failed';
    else if (runner.completed === runner.plan.cells.length) { runner.state = 'completed'; runner.error = ''; }
  }
}
