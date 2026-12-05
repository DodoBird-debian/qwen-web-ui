import { json } from './json';
import { uid } from '../lib/dom';
import type { SavedJob } from './jobs';

export function captureReceivedResponse(record: SavedJob, output: unknown) {
  const blob = new Blob([json({ id: record.runpodId, status: 'COMPLETED', output })], { type: 'application/json' });
  if (blob.size > 10_064_000) throw new Error('Malformed response exceeds the bounded capture limit. Download available images.');
  record.receivedResponses = [...(record.receivedResponses ?? []), { id: uid(), blob }];
}

export function captureProtocolResponse(record: SavedJob, output: unknown, issues: string[]) {
  captureReceivedResponse(record, output);
  record.protocolError = [...new Set(issues)].join(' ') +
    ' Captured response bytes are available for download. Image identities need inspection before generating again.';
  record.status = 'WORKER_ERROR'; record.error = record.protocolError;
}

/** Move every ambiguous legacy candidate into a capture before canonical seed merging. */
export async function quarantineSavedDuplicates(record: SavedJob) {
  const frames = record.results ?? [];
  const duplicates = new Set(frames.filter((image, i) => frames.findIndex(other => other.seed === image.seed) !== i).map(image => image.seed));
  if (!duplicates.size) return;
  const images = await Promise.all(frames.map(async image => {
    const bytes = new Uint8Array(await image.blob.arrayBuffer()), chunks: string[] = [];
    for (let offset = 0; offset < bytes.length; offset += 16384)
      chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + 16384)));
    return { seed: image.seed, width: image.width, height: image.height, mime_type: image.mime,
      image_base64: btoa(chunks.join('')) };
  }));
  captureProtocolResponse(record, { ...record.outputMeta, images }, ['Saved results contain duplicate image seeds.']);
  record.results = frames.filter(image => !duplicates.has(image.seed));
}
