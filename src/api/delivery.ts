import { exactInteger } from './json';
import { MAX_SEED } from './contract';
import type { SavedJob } from './jobs';

export interface SeedDelivery {
  seed: string;
  generated: boolean;
  returned: boolean;
  recovery_saved: boolean;
  reason: 'returned' | 'encoding_failed' | 'size_limit' | 'not_generated' | 'recovery_unavailable';
}

export function parseDelivery(value: unknown): SeedDelivery[] | undefined {
  if (!Array.isArray(value)) return undefined;
  if (!value.length || value.length > 4) throw new Error('Invalid per-image delivery metadata.');
  const seeds = new Set<string>();
  return value.map(row => {
    if (!row || typeof row !== 'object') throw new Error('Invalid image delivery entry.');
    const seed = exactInteger(row.seed_str ?? row.seed, 'delivery seed');
    if (BigInt(seed) < 0n || BigInt(seed) > MAX_SEED || seeds.has(seed)) throw new Error('Invalid or duplicate delivery seed.');
    seeds.add(seed);
    if (['generated', 'returned', 'recovery_saved'].some(key => typeof row[key] !== 'boolean') ||
        !['returned', 'encoding_failed', 'size_limit', 'not_generated', 'recovery_unavailable'].includes(row.reason) ||
        (row.reason === 'recovery_unavailable' && row.recovery_saved) ||
        (row.returned && !row.generated) || (row.recovery_saved && !row.generated) ||
        ((row.reason === 'not_generated') === row.generated) ||
        (row.returned !== (row.reason === 'returned'))) throw new Error('Inconsistent image delivery metadata.');
    return { ...row, seed } as SeedDelivery;
  });
}

export function missingImageMessage(job: SavedJob, seed: string): string {
  if (job.protocolError) return 'Returned image identities conflict. Download the captured response to inspect the received bytes before generating again.';
  const entry = job.deliverySeeds?.find(row => row.seed === seed);
  const saved = entry?.recovery_saved
    ? ' The original is also saved on the worker recovery volume; recover it by job ID before generating again.' : '';
  if (job.pendingResults?.some(image => image.seed === seed))
    return `Seed ${seed} was generated and received, but could not be decoded locally. Retry recovery or download the received bytes.${saved}`;
  if (entry?.returned || job.returnedSeeds?.includes(seed))
    return `Seed ${seed} was generated and returned, but its received bytes are unavailable locally. Retrieve the result by its accepted job ID.${saved}`;
  if (!entry) return 'This image was not returned. It was not automatically retried.';
  if (entry.reason === 'recovery_unavailable')
    return `Seed ${seed} was generated, but its saved original is unavailable. Repair or recover the original job storage; it was not regenerated.`;
  if (entry.recovery_saved) return `Seed ${seed} was generated and saved on the worker recovery volume. Recover the original by job ID before generating again.`;
  if (entry.reason === 'encoding_failed') return `Seed ${seed} was generated, but encoding failed.`;
  if (entry.reason === 'size_limit') return `Seed ${seed} was generated, but did not fit in the response.`;
  return `Seed ${seed} was not generated.`;
}

export function missingImageStatus(job: SavedJob, seed: string): 'recoverable' | 'unavailable' | 'omitted' {
  if (job.protocolError) return 'unavailable';
  if (job.pendingResults?.some(image => image.seed === seed)) return 'recoverable';
  if (job.deliverySeeds?.some(row => row.seed === seed && row.reason === 'recovery_unavailable')) return 'unavailable';
  if (job.returnedSeeds?.includes(seed) || job.deliverySeeds?.some(row => row.seed === seed && row.returned)) return 'unavailable';
  return 'omitted';
}

