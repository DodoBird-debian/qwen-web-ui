import { MAX_REQUEST_BYTES } from "../api/contract";
import { Reference, releaseReference, resizeReference } from "./images";

export const AUTO_FIT_THRESHOLD_BYTES = 8_500_000;

export type AutoFitFormat = "png" | "jpeg" | "webp";

export interface AutoFitOptions {
  outputResolution: number;
  measureBytes: (references: Reference[]) => number;
  targetBytes?: number;
  encode?: (
    reference: Reference,
    maxSide: number,
    format: AutoFitFormat,
    quality: number,
  ) => Promise<Reference>;
  hasAlpha?: (reference: Reference) => Promise<boolean>;
  release?: (reference: Reference) => void;
}

export interface AutoFitResult {
  references: Reference[];
  beforeBytes: number;
  afterBytes: number;
  changedCount: number;
  fitted: boolean;
}

export async function detectReferenceAlpha(
  reference: Reference,
): Promise<boolean> {
  if (reference.blob.type === "image/jpeg") return false;
  const bitmap = await createImageBitmap(reference.blob, {
    imageOrientation: "from-image",
  });
  let canvas: HTMLCanvasElement | undefined;
  try {
    const { width, height } = bitmap;
    const scale =
      width * height > 2_000_000
        ? Math.min(1, 1024 / Math.max(width, height))
        : 1;
    const sampleWidth = Math.max(1, Math.round(width * scale));
    const sampleHeight = Math.max(1, Math.round(height * scale));
    canvas = document.createElement("canvas");
    canvas.width = sampleWidth;
    canvas.height = sampleHeight;
    const ctx =
      canvas.getContext("2d", { willReadFrequently: true }) ??
      canvas.getContext("2d");
    if (!ctx) return false;
    ctx.drawImage(bitmap, 0, 0, sampleWidth, sampleHeight);
    const { data } = ctx.getImageData(0, 0, sampleWidth, sampleHeight);
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 255) return true;
    }
    return false;
  } finally {
    bitmap.close();
    if (canvas) {
      canvas.width = 1;
      canvas.height = 1;
    }
  }
}

export async function autoFitReferences(
  references: Reference[],
  options: AutoFitOptions,
): Promise<AutoFitResult> {
  const targetBytes = options.targetBytes ?? MAX_REQUEST_BYTES;
  const encode = options.encode ?? resizeReference;
  const hasAlpha = options.hasAlpha ?? detectReferenceAlpha;
  const release = options.release ?? releaseReference;
  const { measureBytes, outputResolution } = options;

  const beforeBytes = measureBytes(references);
  if (references.length === 0 || beforeBytes <= targetBytes) {
    return {
      references: [...references],
      beforeBytes,
      afterBytes: beforeBytes,
      changedCount: 0,
      fitted: beforeBytes <= targetBytes,
    };
  }

  const safeResolution = Number.isFinite(outputResolution) ? outputResolution : 1024;
  const startSide = Math.max(512, Math.min(2048, Math.round(safeResolution)));
  const sides = [startSide, 1536, 1024, 768, 512, 384, 256].filter(
    (side, index, list) => side <= startSide && list.indexOf(side) === index,
  );
  const rungs: Array<{
    maxSide: number;
    opaqueQuality: number;
    alphaQuality: number;
  }> = [];
  for (const side of sides) {
    if (side === startSide) {
      rungs.push({ maxSide: side, opaqueQuality: 88, alphaQuality: 90 });
      rungs.push({ maxSide: side, opaqueQuality: 76, alphaQuality: 80 });
    } else {
      rungs.push({ maxSide: side, opaqueQuality: 82, alphaQuality: 82 });
      rungs.push({ maxSide: side, opaqueQuality: 68, alphaQuality: 68 });
    }
  }

  const alphaFlags = await Promise.all(
    references.map((reference) => hasAlpha(reference)),
  );
  const current = [...references];
  let currentBytes = beforeBytes;

  try {
    outer: for (const rung of rungs) {
      const order = current
        .map((_, index) => index)
        .sort((a, b) => current[b].base64.length - current[a].base64.length);

      for (const index of order) {
        const original = references[index];
        const isAlpha = alphaFlags[index];
        const quality = isAlpha ? rung.alphaQuality : rung.opaqueQuality;

        let encoded: Reference;
        try {
          encoded = await encode(original, rung.maxSide, "webp", quality);
        } catch {
          const fallbackFormat: AutoFitFormat = isAlpha ? "png" : "jpeg";
          encoded = await encode(
            original,
            rung.maxSide,
            fallbackFormat,
            quality,
          );
        }

        const candidate: Reference = {
          ...encoded,
          id: original.id,
          name: original.name,
          alias: original.alias,
          role: original.role,
        };

        if (candidate.base64.length < current[index].base64.length) {
          const previous = current[index];
          current[index] = candidate;
          if (previous !== original) {
            release(previous);
          }
          currentBytes = measureBytes(current);
          if (currentBytes <= targetBytes) {
            break outer;
          }
        } else {
          release(candidate);
        }
      }
    }
  } catch (error) {
    for (let i = 0; i < current.length; i++) {
      if (current[i] !== references[i]) {
        release(current[i]);
      }
    }
    throw error;
  }

  const changedCount = current.reduce(
    (count, ref, index) => count + (ref !== references[index] ? 1 : 0),
    0,
  );

  return {
    references: current,
    beforeBytes,
    afterBytes: currentBytes,
    changedCount,
    fitted: currentBytes <= targetBytes,
  };
}
