import { DEFAULTS } from './contract';
import type { SavedJob } from './jobs';

/** Legacy submitted jobs predate the explicit flag; their nonempty prompt is retained. */
export function hasKnownRequest(job: SavedJob): boolean {
  return job.metadataKnown !== false && !!job.input?.prompt;
}

/** Only explicitly unknown jobs and the exact old receipt placeholder may be enriched. */
export function canRestoreRequest(job: SavedJob): boolean {
  if (job.metadataKnown !== undefined) return job.metadataKnown === false;
  return !job.model && !job.inpaint && !!job.input &&
    Object.entries(DEFAULTS).every(([key, value]) =>
      JSON.stringify((job.input as any)[key]) === JSON.stringify(value));
}
