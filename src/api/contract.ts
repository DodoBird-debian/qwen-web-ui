import { exactInteger, json, LosslessNumber } from "./json";

export const MAX_REQUEST_BYTES = 10_000_000;
export const MAX_SEED = 9223372036854775807n;
export const MAX_SAFE_JSON_SEED = (1n << 53n) - 1n;
export const DELIVERY_POLICIES = [
  "fit",
  "strict",
  "lossless_only",
  "no_resize",
  "no_partial",
] as const;
export type DeliveryPolicy = (typeof DELIVERY_POLICIES)[number];
const CLIENT_REQUEST_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export const ASPECTS: Record<string, [number, number]> = {
  "1:1": [2048, 2048],
  "4:3": [2400, 1792],
  "3:4": [1792, 2400],
  "3:2": [2528, 1696],
  "2:3": [1696, 2528],
  "16:9": [2752, 1536],
  "9:16": [1536, 2752],
};
export interface Input {
  prompt: string;
  width: number;
  height: number;
  num_inference_steps: number;
  seed: string;
  num_images: number;
  images: string[];
  transparent: boolean;
  output_format: "png" | "webp" | "jpeg";
  quality: number;
  true_cfg_scale: number;
  negative_prompt?: string;
  output_resolution: number;
  use_kv_cache: boolean;
  seeds?: string[];
  sigmas?: number[];
  transparent_prompt_wrap?: boolean;
  delivery_policy?: DeliveryPolicy;
  client_request_id?: string;
  aspect_ratio?: "auto";
}
export const DEFAULTS: Input = {
  prompt: "",
  width: 1024,
  height: 1024,
  num_inference_steps: 8,
  seed: "-1",
  num_images: 1,
  images: [],
  transparent: false,
  output_format: "png",
  quality: 95,
  true_cfg_scale: 1,
  output_resolution: 1024,
  use_kv_cache: true,
};
const DEFAULT_KEYS = Object.keys(DEFAULTS);
const ALLOWED = new Set([
  ...DEFAULT_KEYS,
  "aspect_ratio",
  "negative_prompt",
  "seeds",
  "sigmas",
  "reference_resolution",
  "transparent_prompt_wrap",
  "delivery_policy",
  "client_request_id",
]);
function int(value: unknown, name: string, min: number, max: number): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  )
    throw new Error(`${name} must be an integer from ${min} to ${max}.`);
  return value;
}
// Match Python str.strip(), including NEL and the four ASCII separators.
// JavaScript trim() omits those and additionally strips BOM (which Python keeps).
export function workerTrim(value: string): string {
  return value.replace(
    /^[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+|[\u0009-\u000d\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+$/g,
    "",
  );
}
export function validText(
  value: unknown,
  name: string,
  required = false,
): string {
  if (
    typeof value !== "string" ||
    [...value].length > 20_000 ||
    (required && !workerTrim(value))
  )
    throw new Error(
      `${name} must ${required ? "contain 1–20,000" : "be a string of at most 20,000"} characters.`,
    );
  // TextEncoder replaces lone surrogates. Reject before it can silently repair input.
  if (
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(
      value,
    )
  )
    throw new Error(`${name} contains invalid Unicode.`);
  if (value.includes("<|image_pad|>"))
    throw new Error(`${name} contains a reserved model placeholder.`);
  return value;
}
export function normalizeInput(raw: unknown): Input {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new Error("input must be an object.");
  const data = raw as Record<string, any>;
  const completeInput = DEFAULT_KEYS.every((key) => key in data);
  const unknown = Object.keys(data).filter((key) => !ALLOWED.has(key));
  if (unknown.length)
    throw new Error(`Unknown worker fields: ${unknown.join(", ")}.`);
  const value: Record<string, any> = { ...DEFAULTS, ...data };
  if (
    !Array.isArray(value.images) ||
    value.images.length > 10 ||
    value.images.some((image: unknown) => typeof image !== "string" || !image)
  )
    throw new Error("Supply up to ten non-empty base64 references.");
  if (
    value.images.reduce((sum: number, image: string) => sum + image.length, 0) >
    MAX_REQUEST_BYTES
  )
    throw new Error("Combined base64 references exceed 10,000,000 characters.");

  let autoAspect = false;
  if ("aspect_ratio" in data) {
    const placeholderDims =
      completeInput &&
      data.aspect_ratio === "auto" &&
      data.width === 1024 &&
      data.height === 1024;
    if (("width" in data || "height" in data) && !placeholderDims)
      throw new Error("Use aspect_ratio or width/height, not both.");
    if (data.aspect_ratio === "auto") {
      if (!value.images.length)
        throw new Error('aspect_ratio "auto" requires at least one reference image.');
      autoAspect = true;
      value.width = 1024;
      value.height = 1024;
    } else if (typeof data.aspect_ratio === "string" && ASPECTS[data.aspect_ratio]) {
      [value.width, value.height] = ASPECTS[data.aspect_ratio];
    } else {
      throw new Error("Unknown aspect ratio.");
    }
  } else if ("width" in data !== "height" in data)
    throw new Error("Supply both width and height.");
  value.width = int(value.width, "width", 256, 4096);
  value.height = int(value.height, "height", 256, 4096);
  if (value.width % 32 || value.height % 32)
    throw new Error("Dimensions must be multiples of 32.");
  if (value.width * value.height > 4_500_000)
    throw new Error("Output must total at most 4,500,000 pixels.");
  value.prompt = workerTrim(validText(value.prompt, "prompt", true));
  value.num_inference_steps = int(value.num_inference_steps, "steps", 1, 100);
  value.quality = int(value.quality, "quality", 1, 100);

  const hasOutRes = "output_resolution" in data;
  const hasRefRes = "reference_resolution" in data;
  if (hasOutRes && hasRefRes) {
    const outRes = int(data.output_resolution, "reference resolution", 512, 2048);
    const refRes = int(data.reference_resolution, "reference resolution", 512, 2048);
    if (outRes !== refRes)
      throw new Error("output_resolution and reference_resolution must match.");
    value.output_resolution = outRes;
  } else if (hasRefRes) {
    value.output_resolution = int(data.reference_resolution, "reference resolution", 512, 2048);
  } else {
    value.output_resolution = int(value.output_resolution, "reference resolution", 512, 2048);
  }
  delete value.reference_resolution;
  if (value.output_resolution % 64 !== 0)
    throw new Error("Reference resolution must be a multiple of 64 from 512 to 2048.");

  if (
    typeof value.true_cfg_scale !== "number" ||
    !Number.isFinite(value.true_cfg_scale) ||
    value.true_cfg_scale < 1 ||
    value.true_cfg_scale > 20
  )
    throw new Error("CFG must be between 1 and 20.");
  for (const field of ["transparent", "use_kv_cache"])
    if (typeof value[field] !== "boolean")
      throw new Error(`${field} must be boolean.`);
  if ("transparent_prompt_wrap" in data && data.transparent_prompt_wrap !== undefined) {
    if (typeof data.transparent_prompt_wrap !== "boolean")
      throw new Error("transparent_prompt_wrap must be boolean.");
    value.transparent_prompt_wrap = data.transparent_prompt_wrap;
  } else {
    delete value.transparent_prompt_wrap;
  }
  if (!["png", "webp", "jpeg"].includes(value.output_format))
    throw new Error("Output format must be png, webp or jpeg.");
  if (value.transparent && value.output_format === "jpeg")
    throw new Error("Transparency requires PNG or WebP.");
  if (value.negative_prompt != null) {
    validText(value.negative_prompt, "negative prompt");
    if (value.true_cfg_scale <= 1) {
      if (value.negative_prompt === "") delete value.negative_prompt;
      else throw new Error("Negative prompt requires CFG greater than 1.");
    }
  } else if (value.true_cfg_scale > 1) value.negative_prompt = "";
  else delete value.negative_prompt;

  if ("seeds" in data && data.seeds !== undefined) {
    const placeholderSeed =
      completeInput &&
      Array.isArray(data.seeds) &&
      data.seeds.length > 0 &&
      typeof data.seed === "string" &&
      data.seed === data.seeds[0] &&
      data.num_images === data.seeds.length;
    if ("seed" in data && !placeholderSeed)
      throw new Error("Use seed or seeds, not both.");
    if (!Array.isArray(data.seeds) || data.seeds.length < 1 || data.seeds.length > 4)
      throw new Error("seeds must contain 1 to 4 exact integers.");
    const parsedSeeds = data.seeds.map((item: unknown) => {
      const s = exactInteger(item, "seeds");
      if (BigInt(s) < 0n || BigInt(s) > MAX_SEED)
        throw new Error("Each seed must be 0 through 9223372036854775807.");
      return s;
    });
    if (new Set(parsedSeeds).size !== parsedSeeds.length)
      throw new Error("seeds entries must be unique.");
    if ("num_images" in data) {
      value.num_images = int(data.num_images, "image count", 1, 4);
      if (value.num_images !== parsedSeeds.length)
        throw new Error("num_images must match seeds length.");
    } else {
      value.num_images = parsedSeeds.length;
    }
    value.seeds = parsedSeeds;
    value.seed = parsedSeeds[0];
  } else {
    delete value.seeds;
    value.num_images = int(value.num_images, "image count", 1, 4);
    value.seed = exactInteger(value.seed, "seed");
    if (BigInt(value.seed) < -1n || BigInt(value.seed) > MAX_SEED)
      throw new Error("Seed must be -1 or 0 through 9223372036854775807.");
  }

  if ("sigmas" in data && data.sigmas !== undefined && data.sigmas !== null) {
    if (!Array.isArray(data.sigmas) || data.sigmas.length < 1 || data.sigmas.length > 100)
      throw new Error("sigmas must be an array of 1 to 100 numbers.");
    const sigmas: number[] = [];
    for (const item of data.sigmas) {
      if (typeof item !== "number" || !Number.isFinite(item) || item <= 0 || item > 1)
        throw new Error("sigmas values must be finite numbers in (0, 1].");
      sigmas.push(item);
    }
    for (let i = 0; i < sigmas.length - 1; i++)
      if (sigmas[i] <= sigmas[i + 1])
        throw new Error("sigmas must be strictly decreasing.");
    value.sigmas = sigmas;
  } else {
    delete value.sigmas;
  }

  if ("delivery_policy" in data && data.delivery_policy !== undefined) {
    if (!DELIVERY_POLICIES.includes(data.delivery_policy))
      throw new Error(`delivery_policy must be one of ${DELIVERY_POLICIES.join(", ")}.`);
    value.delivery_policy = data.delivery_policy;
  } else {
    delete value.delivery_policy;
  }

  if ("client_request_id" in data && data.client_request_id !== undefined && data.client_request_id !== null) {
    if (typeof data.client_request_id !== "string" || !CLIENT_REQUEST_ID.test(data.client_request_id))
      throw new Error("client_request_id must be 1–128 characters using letters, digits, or _.:-.");
    value.client_request_id = data.client_request_id;
  } else {
    delete value.client_request_id;
  }

  if (autoAspect) value.aspect_ratio = "auto";
  else delete value.aspect_ratio;
  return value as Input;
}
export function effectivePrompt(input: Input): string {
  return input.transparent && input.transparent_prompt_wrap !== false
    ? `This is an RGBA image with transparency. ${input.prompt} The image has alpha channel and the background is transparent.`
    : input.prompt;
}
export function prepare(input: unknown): {
  body: string;
  bytes: number;
  input: Input;
} {
  const normalized = normalizeInput(input);
  const wire: Record<string, any> = { ...normalized };
  if (normalized.seeds) {
    delete wire.seed;
    wire.seeds = normalized.seeds.map((s) => new LosslessNumber(s));
  } else {
    wire.seed = new LosslessNumber(normalized.seed);
  }
  if (normalized.aspect_ratio === "auto") {
    delete wire.width;
    delete wire.height;
  }
  const body = json({ input: wire });
  const bytes = new TextEncoder().encode(body).length;
  if (bytes > MAX_REQUEST_BYTES)
    throw new Error(
      `Request is ${bytes.toLocaleString()} bytes; maximum is 10,000,000.`,
    );
  return { body, bytes, input: normalized };
}
export function nextSeed(seed: string, offset: number): string {
  return ((BigInt(seed) + BigInt(offset)) % (MAX_SEED + 1n)).toString();
}
export function randomSeed(): string {
  const bytes = crypto.getRandomValues(new Uint32Array(2));
  return (
    ((BigInt(bytes[0]) << 32n) | BigInt(bytes[1])) &
    MAX_SAFE_JSON_SEED
  ).toString();
}
