import type { DeliveryPolicy, Input } from "../api/contract";
import { MAX_SEED } from "../api/contract";

export const OUTPUT_CAP = 8_000_000;
const ENVELOPE_RESERVE = 4096;

function uncertainMessage(
  lead: string,
  policy: DeliveryPolicy,
  transparent: boolean,
  isPng: boolean,
): string {
  if (policy === "fit") {
    if (transparent) {
      return `${lead} Transparent outputs keep PNG/WebP alpha without falling back to JPEG; the worker may ${isPng ? "resize" : "compress, resize,"} or return fewer images to fit the 8 MB response limit.`;
    }
    return `${lead} The worker may compress, resize, or return fewer images to fit the 8 MB response limit.`;
  }
  const alpha = transparent
    ? " Transparent outputs keep PNG/WebP alpha without falling back to JPEG."
    : "";
  switch (policy) {
    case "strict":
      return `${lead}${alpha} Strict delivery fails with a size-limit error if the response exceeds 8 MB without extra compression, resizing, or partial delivery.`;
    case "lossless_only":
      return `${lead}${alpha} Lossless-only delivery forbids lossy or JPEG fallback; the worker may resize or return fewer images, or fail if the response cannot fit losslessly within 8 MB.`;
    case "no_resize":
      return `${lead}${alpha} No-resize delivery keeps exact requested dimensions without resizing; the worker may compress or return fewer images, or fail if the response cannot fit within 8 MB.`;
    case "no_partial":
      return `${lead}${alpha} No-partial delivery requires all requested images without returning a partial batch; the worker may compress or resize, or fail if all images cannot fit within 8 MB.`;
  }
}

export function pngBound(width: number, height: number): number {
  const source = height * (4 * width + 1);
  const compressed =
    source + Math.ceil(source / 8) + Math.ceil(source / 64) + 11;
  return (
    8 +
    25 +
    12 +
    compressed +
    Math.ceil(compressed / Math.max(65536, width * 4)) * 12
  );
}
export function outputBudget(input: Input) {
  const policy: DeliveryPolicy = input.delivery_policy ?? "fit";
  if (input.output_format !== "png")
    return {
      guaranteedFit: false,
      bound: null,
      message: uncertainMessage(
        "Compressed output size varies by image.",
        policy,
        input.transparent,
        false,
      ),
    };
  const bytes = pngBound(input.width, input.height);
  // Mirrors Python json.dumps default separators; seed length uses the maximum.
  const sample = `{"model": "Qwen/Qwen-Image-2.1", "revision": "790c92633540aa0cb11d9abf19eb46d861714758", "parameters": {"num_inference_steps": ${input.num_inference_steps}, "true_cfg_scale": ${Number.isInteger(input.true_cfg_scale) ? input.true_cfg_scale.toFixed(1) : input.true_cfg_scale}, "output_resolution": ${input.output_resolution}, "use_kv_cache": ${input.use_kv_cache}}, "images": [${Array.from({ length: input.num_images }, () => `{"image_base64": "", "mime_type": "image/png", "width": ${input.width}, "height": ${input.height}, "seed": ${MAX_SEED}}`).join(", ")}], "inference_seconds": 0.0}`;
  const bound =
    new TextEncoder().encode(sample).length +
    input.num_images * 4 * Math.ceil(bytes / 3);
  const guaranteedFit = bound <= OUTPUT_CAP - ENVELOPE_RESERVE;
  return {
    guaranteedFit,
    bound,
    message: guaranteedFit
      ? input.transparent
        ? "PNG transport bound fits the pinned encoder/profile. Transparent outputs keep PNG/WebP alpha without falling back to JPEG."
        : "PNG transport bound fits the pinned encoder/profile."
      : uncertainMessage(
          "Full-size PNG delivery is uncertain.",
          policy,
          input.transparent,
          true,
        ),
  };
}
