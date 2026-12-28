import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AUTO_FIT_THRESHOLD_BYTES,
  AutoFitFormat,
  autoFitReferences,
  detectReferenceAlpha,
} from "../../src/references/auto-fit";
import type { Reference } from "../../src/references/images";

function makeRef(
  id: string,
  base64Length: number,
  options: {
    name?: string;
    alias?: string;
    role?: string;
    mime?: string;
    width?: number;
    height?: number;
    url?: string;
  } = {},
): Reference {
  const mime = options.mime ?? "image/png";
  return {
    id,
    name: options.name ?? `${id}.png`,
    alias: options.alias,
    role: options.role,
    blob: new Blob(["x"], { type: mime }),
    url: options.url ?? `blob:orig-${id}`,
    width: options.width ?? 2048,
    height: options.height ?? 2048,
    base64: "A".repeat(base64Length),
  };
}

function sumBytes(references: Reference[], overhead = 0): number {
  return (
    overhead + references.reduce((total, ref) => total + ref.base64.length, 0)
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("batch auto-fit references", () => {
  it("exports the expected 8.5 MB threshold constant", () => {
    expect(AUTO_FIT_THRESHOLD_BYTES).toBe(8_500_000);
  });

  it("is a no-op when already under budget or when references are empty", async () => {
    const refA = makeRef("a", 300);
    const refB = makeRef("b", 400);
    const encode = vi.fn();
    const hasAlpha = vi.fn();
    const release = vi.fn();

    const under = await autoFitReferences([refA, refB], {
      outputResolution: 1024,
      targetBytes: 1000,
      measureBytes: (refs) => sumBytes(refs),
      encode,
      hasAlpha,
      release,
    });
    expect(under).toEqual({
      references: [refA, refB],
      beforeBytes: 700,
      afterBytes: 700,
      changedCount: 0,
      fitted: true,
    });
    expect(encode).not.toHaveBeenCalled();
    expect(hasAlpha).not.toHaveBeenCalled();
    expect(release).not.toHaveBeenCalled();

    const emptyOver = await autoFitReferences([], {
      outputResolution: 1024,
      targetBytes: 100,
      measureBytes: (refs) => sumBytes(refs, 250),
      encode,
      hasAlpha,
      release,
    });
    expect(emptyOver).toEqual({
      references: [],
      beforeBytes: 250,
      afterBytes: 250,
      changedCount: 0,
      fitted: false,
    });
    expect(encode).not.toHaveBeenCalled();
  });

  it("caps starting side at outputResolution, processes largest reference first, and stops early", async () => {
    const small = makeRef("small", 2_000);
    const large = makeRef("large", 9_000);
    const calls: Array<{
      id: string;
      maxSide: number;
      format: AutoFitFormat;
      quality: number;
    }> = [];
    const release = vi.fn();

    const result = await autoFitReferences([small, large], {
      outputResolution: 1024,
      targetBytes: 8_000,
      measureBytes: (refs) => sumBytes(refs),
      hasAlpha: async () => false,
      release,
      encode: async (ref, maxSide, format, quality) => {
        calls.push({ id: ref.id, maxSide, format, quality });
        return makeRef(ref.id, 5_000, {
          url: `blob:cand-${ref.id}-${maxSide}-${quality}`,
          mime: `image/${format}`,
          width: maxSide,
          height: maxSide,
        });
      },
    });

    expect(calls).toEqual([
      { id: "large", maxSide: 1024, format: "webp", quality: 88 },
    ]);
    expect(result.fitted).toBe(true);
    expect(result.beforeBytes).toBe(11_000);
    expect(result.afterBytes).toBe(7_000);
    expect(result.changedCount).toBe(1);
    expect(result.references[0]).toBe(small);
    expect(result.references[1].url).toBe("blob:cand-large-1024-88");
    expect(release).not.toHaveBeenCalled();
  });

  it("clamps outputResolution into [512, 2048] and always encodes from original references", async () => {
    const orig = makeRef("only", 10_000, { url: "blob:orig-only" });
    const seenInputs: Reference[] = [];
    const seenSides: number[] = [];

    const result = await autoFitReferences([orig], {
      outputResolution: 4096,
      targetBytes: 1_000,
      measureBytes: (refs) => sumBytes(refs),
      hasAlpha: async () => false,
      release: vi.fn(),
      encode: async (ref, maxSide, format, quality) => {
        seenInputs.push(ref);
        seenSides.push(maxSide);
        const nextLen = Math.max(2_000, ref.base64.length - seenSides.length * 100);
        return makeRef(ref.id, nextLen, {
          url: `blob:cand-${seenSides.length}`,
          mime: `image/${format}`,
          width: maxSide,
          height: maxSide,
        });
      },
    });

    expect(result.fitted).toBe(false);
    expect(seenSides).toEqual([
      2048, 2048, 1536, 1536, 1024, 1024, 768, 768, 512, 512, 384, 384, 256,
      256,
    ]);
    expect(seenInputs.every((input) => input === orig)).toBe(true);

    const lowSides: number[] = [];
    await autoFitReferences([orig], {
      outputResolution: 256,
      targetBytes: 1_000,
      measureBytes: (refs) => sumBytes(refs),
      hasAlpha: async () => false,
      release: vi.fn(),
      encode: async (ref, maxSide, format) => {
        lowSides.push(maxSide);
        return makeRef(ref.id, ref.base64.length, {
          url: `blob:low-${lowSides.length}`,
          mime: `image/${format}`,
        });
      },
    });
    expect(lowSides).toEqual([512, 512, 384, 384, 256, 256]);
  });

  it("falls back to a valid default starting side when outputResolution is NaN", async () => {
    const largeRef = makeRef("large-nan", 10_500_000, {
      url: "blob:orig-large-nan",
    });
    const encode = vi.fn(
      async (
        ref: Reference,
        maxSide: number,
        format: AutoFitFormat,
        quality: number,
      ) =>
        makeRef(ref.id, 4_000_000, {
          url: `blob:cand-${ref.id}-${maxSide}-${quality}`,
          mime: `image/${format}`,
          width: maxSide,
          height: maxSide,
        }),
    );
    const hasAlpha = vi.fn(async () => false);
    const release = vi.fn();

    const result = await autoFitReferences([largeRef], {
      outputResolution: Number.NaN,
      targetBytes: 10_000_000,
      measureBytes: (refs) => sumBytes(refs),
      encode,
      hasAlpha,
      release,
    });

    expect(result.fitted).toBe(true);
    expect(result.changedCount).toBe(1);
    expect(encode).toHaveBeenCalled();
    const calledMaxSides = encode.mock.calls.map(([, maxSide]) => maxSide);
    expect(calledMaxSides.every((maxSide) => Number.isFinite(maxSide) && maxSide <= 1024)).toBe(true);
  });

  it("preserves alpha (uses alpha qualities, falls back WebP -> PNG, never JPEG)", async () => {
    const alphaRef = makeRef("sprite", 10_000);
    const attempts: Array<{
      maxSide: number;
      format: AutoFitFormat;
      quality: number;
    }> = [];

    const result = await autoFitReferences([alphaRef], {
      outputResolution: 1024,
      targetBytes: 4_000,
      measureBytes: (refs) => sumBytes(refs),
      hasAlpha: async () => true,
      release: vi.fn(),
      encode: async (ref, maxSide, format, quality) => {
        attempts.push({ maxSide, format, quality });
        if (format === "webp") {
          throw new Error("WebP unsupported");
        }
        const size = maxSide === 1024 ? 7_000 : 3_500;
        return makeRef(ref.id, size, {
          url: `blob:png-${maxSide}-${quality}`,
          mime: "image/png",
          width: maxSide,
          height: maxSide,
        });
      },
    });

    expect(result.fitted).toBe(true);
    expect(result.afterBytes).toBe(3_500);
    expect(attempts.some((a) => a.format === "jpeg")).toBe(false);
    expect(attempts).toEqual([
      { maxSide: 1024, format: "webp", quality: 90 },
      { maxSide: 1024, format: "png", quality: 90 },
      { maxSide: 1024, format: "webp", quality: 80 },
      { maxSide: 1024, format: "png", quality: 80 },
      { maxSide: 768, format: "webp", quality: 82 },
      { maxSide: 768, format: "png", quality: 82 },
    ]);
  });

  it("falls back from WebP to JPEG for opaque references", async () => {
    const opaqueRef = makeRef("photo", 10_000, { mime: "image/png" });
    const attempts: Array<{
      maxSide: number;
      format: AutoFitFormat;
      quality: number;
    }> = [];

    const result = await autoFitReferences([opaqueRef], {
      outputResolution: 1024,
      targetBytes: 5_000,
      measureBytes: (refs) => sumBytes(refs),
      hasAlpha: async () => false,
      release: vi.fn(),
      encode: async (ref, maxSide, format, quality) => {
        attempts.push({ maxSide, format, quality });
        if (format === "webp") {
          throw new Error("WebP unavailable");
        }
        return makeRef(ref.id, 4_200, {
          url: `blob:jpeg-${maxSide}-${quality}`,
          mime: "image/jpeg",
          width: maxSide,
          height: maxSide,
        });
      },
    });

    expect(result.fitted).toBe(true);
    expect(result.afterBytes).toBe(4_200);
    expect(attempts).toEqual([
      { maxSide: 1024, format: "webp", quality: 88 },
      { maxSide: 1024, format: "jpeg", quality: 88 },
    ]);
  });

  it("preserves metadata and releases superseded/rejected candidates without ever releasing originals", async () => {
    const orig = makeRef("ref-1", 10_000, {
      name: "hero.png",
      alias: "hero",
      role: "subject",
      url: "blob:orig-hero",
    });
    const releasedUrls: string[] = [];
    let step = 0;

    const result = await autoFitReferences([orig], {
      outputResolution: 1024,
      targetBytes: 5_000,
      measureBytes: (refs) => sumBytes(refs),
      hasAlpha: async () => false,
      release: (ref) => releasedUrls.push(ref.url),
      encode: async (_ref, maxSide, format, quality) => {
        step += 1;
        // Rung 1: improves to 8000 (adopted)
        // Rung 2: worsens to 8500 (rejected & released)
        // Rung 3: improves to 4500 (adopted, supersedes rung 1 which is released)
        const lengths = [8_000, 8_500, 4_500];
        const length = lengths[step - 1] ?? 4_500;
        return {
          id: "wrong-id",
          name: "wrong-name.webp",
          alias: undefined,
          role: undefined,
          blob: new Blob(["y"], { type: `image/${format}` }),
          url: `blob:step-${step}-${maxSide}-${quality}`,
          width: maxSide,
          height: maxSide,
          base64: "B".repeat(length),
        };
      },
    });

    expect(result.fitted).toBe(true);
    expect(result.changedCount).toBe(1);
    expect(result.references[0]).toMatchObject({
      id: "ref-1",
      name: "hero.png",
      alias: "hero",
      role: "subject",
      url: "blob:step-3-768-82",
    });
    expect(releasedUrls).toEqual([
      "blob:step-2-1024-76",
      "blob:step-1-1024-88",
    ]);
    expect(releasedUrls).not.toContain("blob:orig-hero");
    expect(releasedUrls).not.toContain("blob:step-3-768-82");
  });

  it("never worsens size when all encoded candidates are equal or larger", async () => {
    const orig = makeRef("tiny-jpeg", 5_000, {
      mime: "image/jpeg",
      url: "blob:orig-tiny",
    });
    const releasedUrls: string[] = [];
    let counter = 0;

    const result = await autoFitReferences([orig], {
      outputResolution: 512,
      targetBytes: 2_000,
      measureBytes: (refs) => sumBytes(refs),
      hasAlpha: async () => false,
      release: (ref) => releasedUrls.push(ref.url),
      encode: async (ref, maxSide, format) => {
        counter += 1;
        return makeRef(ref.id, counter % 2 === 0 ? 5_000 : 6_200, {
          url: `blob:worse-${counter}`,
          mime: `image/${format}`,
          width: maxSide,
          height: maxSide,
        });
      },
    });

    expect(result.fitted).toBe(false);
    expect(result.changedCount).toBe(0);
    expect(result.afterBytes).toBe(5_000);
    expect(result.references[0]).toBe(orig);
    expect(releasedUrls).toHaveLength(6);
    expect(releasedUrls).not.toContain("blob:orig-tiny");
  });

  it("releases all intermediate candidates and rethrows on unexpected error", async () => {
    const refA = makeRef("a", 8_000, { url: "blob:orig-a" });
    const refB = makeRef("b", 6_000, { url: "blob:orig-b" });
    const releasedUrls: string[] = [];
    let callCount = 0;

    await expect(
      autoFitReferences([refA, refB], {
        outputResolution: 1024,
        targetBytes: 5_000,
        measureBytes: (refs) => sumBytes(refs),
        hasAlpha: async () => false,
        release: (ref) => releasedUrls.push(ref.url),
        encode: async (ref, maxSide, format) => {
          callCount += 1;
          if (ref.id === "a") {
            return makeRef(ref.id, 6_500, {
              url: `blob:cand-a-${callCount}`,
              mime: `image/${format}`,
              width: maxSide,
              height: maxSide,
            });
          }
          throw new Error(`boom-${format}`);
        },
      }),
    ).rejects.toThrow("boom-jpeg");

    expect(releasedUrls).toEqual(["blob:cand-a-1"]);
    expect(releasedUrls).not.toContain("blob:orig-a");
    expect(releasedUrls).not.toContain("blob:orig-b");
  });

  it("detectReferenceAlpha fast-paths JPEG and scans/cleans up non-JPEG bitmaps", async () => {
    const createImageBitmapMock = vi.fn();
    vi.stubGlobal("createImageBitmap", createImageBitmapMock);

    const jpegRef = makeRef("jpg", 100, { mime: "image/jpeg" });
    await expect(detectReferenceAlpha(jpegRef)).resolves.toBe(false);
    expect(createImageBitmapMock).not.toHaveBeenCalled();

    const closeMock = vi.fn();
    createImageBitmapMock.mockResolvedValue({
      width: 2048,
      height: 1536,
      close: closeMock,
    });

    const canvasState = { width: 0, height: 0 };
    const drawImageMock = vi.fn();
    const getImageDataMock = vi.fn(() => ({
      data: new Uint8ClampedArray([
        255, 0, 0, 255,
        0, 255, 0, 128,
      ]),
    }));
    const fakeCanvas = {
      get width() {
        return canvasState.width;
      },
      set width(value: number) {
        canvasState.width = value;
      },
      get height() {
        return canvasState.height;
      },
      set height(value: number) {
        canvasState.height = value;
      },
      getContext: vi.fn(() => ({
        drawImage: drawImageMock,
        getImageData: getImageDataMock,
      })),
    };
    vi.stubGlobal("document", {
      createElement: vi.fn(() => fakeCanvas),
    });

    const pngRef = makeRef("png", 100, { mime: "image/png" });
    await expect(detectReferenceAlpha(pngRef)).resolves.toBe(true);
    expect(createImageBitmapMock).toHaveBeenCalledWith(pngRef.blob, {
      imageOrientation: "from-image",
    });
    // 2048 * 1536 > 2_000_000 -> capped at maxSide 1024 -> 1024 x 768
    expect(drawImageMock).toHaveBeenCalledWith(
      expect.objectContaining({ width: 2048, height: 1536 }),
      0,
      0,
      1024,
      768,
    );
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(canvasState).toEqual({ width: 1, height: 1 });
  });
});
