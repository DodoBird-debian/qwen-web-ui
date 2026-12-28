import { MAX_SEED, nextSeed } from './contract';
import { parseDelivery, type SeedDelivery } from './delivery';
import { exactInteger } from './json';
import type { SavedJob } from './jobs';
import { hasKnownRequest } from './request-metadata';

/** Diagnose protocol identity separately from pixel decoding so bytes can survive either failure. */
export function inspectOutputIdentity(output: any, job: SavedJob) {
  const issues: string[] = [], counts = new Map<string, number>();
  const seeds: (string | undefined)[] = output.images.map((image: any) => {
    try {
      const seed = exactInteger(image?.seed_str ?? image?.seed, 'returned seed');
      if (BigInt(seed) < 0n || BigInt(seed) > MAX_SEED) throw new Error('Returned seed is outside the worker range.');
      counts.set(seed, (counts.get(seed) ?? 0) + 1);
      return seed;
    } catch (error) { issues.push((error as Error).message); return undefined; }
  });
  const duplicates = new Set([...counts].filter(([, count]) => count > 1).map(([seed]) => seed));
  if (duplicates.size) issues.push('Worker returned duplicate image seeds.');
  const known = hasKnownRequest(job);
  const expectedCount = job.input.seeds?.length || job.input.num_images;
  const expectedOrder = known
    ? (job.input.seeds?.length
        ? job.input.seeds
        : /^\d+$/.test(job.input.seed)
          ? Array.from({ length: job.input.num_images }, (_, i) => nextSeed(job.input.seed, i))
          : undefined)
    : undefined;
  const expected = expectedOrder ? new Set(expectedOrder) : undefined;
  if (expected && seeds.some(seed => seed && !expected.has(seed))) issues.push('Worker returned unexpected image seeds.');
  if (output.images.length > 4 || (known && output.images.length > expectedCount))
    issues.push('Worker returned an unexpected image count.');
  let delivery: SeedDelivery[] | undefined;
  try {
    delivery = parseDelivery(output.delivery?.seeds);
    if (delivery && (delivery.some(row => row.returned !== seeds.includes(row.seed)) ||
        seeds.some(seed => seed && !delivery!.some(row => row.seed === seed && row.returned))))
      issues.push('Returned images do not match delivery metadata.');
    if (delivery && ((known && delivery.length !== expectedCount) ||
        (expectedOrder && (delivery.length !== expectedOrder.length ||
          delivery.some((row, i) => row.seed !== expectedOrder[i])))))
      issues.push('Delivery seeds do not match the submitted request.');
  } catch (error) { issues.push((error as Error).message); }
  const summary = output.delivery;
  if (summary && ['requested_images', 'returned_images', 'partial'].some(key => summary[key] !== undefined)) {
    if (!Number.isInteger(summary.requested_images) || summary.requested_images < 1 || summary.requested_images > 4 ||
        (known && summary.requested_images !== expectedCount) ||
        summary.returned_images !== output.images.length ||
        summary.partial !== (output.images.length < summary.requested_images) ||
        output.images.length > summary.requested_images ||
        (delivery && delivery.length !== summary.requested_images))
      issues.push('Delivery summary counts do not match returned images.');
  }
  return { seeds, duplicates, expected, delivery, issues: [...new Set(issues)] };
}
