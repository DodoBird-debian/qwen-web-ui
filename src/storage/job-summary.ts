import type { SavedJob } from "../api/jobs";

/** Requested omissions are terminal; only captured returned seeds need local recovery. */
export function hasAllDeliveredImages(job: SavedJob): boolean {
  if (job.protocolError) return false;
  const available = new Set(job.results?.map(image => image.seed));
  const returned = job.returnedSeeds ?? job.deliverySeeds?.filter(row => row.returned).map(row => row.seed);
  return returned ? returned.length > 0 && returned.every(seed => available.has(seed))
    : available.size >= job.input.num_images;
}

/** Decoding failures cannot justify refetching bytes already owned by this browser. */
export function hasAllReceivedImages(job: SavedJob): boolean {
  if (job.protocolError) return false;
  const available = new Set([...(job.results ?? []), ...(job.pendingResults ?? [])]
    .filter(image => image.blob instanceof Blob && image.blob.size > 0).map(image => image.seed));
  const returned = job.returnedSeeds ?? job.deliverySeeds?.filter(row => row.returned).map(row => row.seed);
  return returned ? returned.length > 0 && returned.every(seed => available.has(seed))
    : available.size >= job.input.num_images;
}

export function isEmptyFailure(job: Pick<SavedJob, 'status' | 'results' | 'pendingResults' | 'receivedResponses'> | undefined): boolean {
  return !!job && ['FAILED', 'CANCELLED', 'TIMED_OUT', 'EXPIRED'].includes(job.status) &&
    !job.results?.length && !job.pendingResults?.length && !job.receivedResponses?.length;
}

export function hasReceivedOutput(job: SavedJob | undefined): boolean {
  return !!(job?.results?.length || job?.pendingResults?.length || job?.receivedResponses?.length || job?.returnedSeeds?.length ||
    job?.deliverySeeds?.some(row => row.returned));
}

export function jobSummary(job: SavedJob) {
  return {
    id: job.id, runpodId: job.runpodId, endpoint: job.endpoint,
    created: job.created, status: job.status, error: job.error,
    title: job.input?.prompt?.slice(0, 120) || "Generation",
    count: job.results?.length || 0,
    pendingCount: (job.pendingResults?.length || 0) + (job.receivedResponses?.length || 0),
    decodePendingCount: job.protocolError ? 0 : job.pendingResults?.length || 0,
  };
}
// Summaries written before pending-byte retention was added lack pendingCount.
export type JobSummary = Omit<ReturnType<typeof jobSummary>, 'pendingCount' | 'decodePendingCount'> & {
  pendingCount?: number; decodePendingCount?: number;
};
