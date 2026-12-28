import { expect, test, type Page } from "@playwright/test";
import { openReferenceOptions } from "./_ribbon";

async function generateNoisyPng(
  page: Page,
  options: { width: number; height: number; transparent: boolean; seed: number },
): Promise<Buffer> {
  const base64 = await page.evaluate(async ({ width, height, transparent, seed }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    let state = (seed >>> 0) || 1;
    for (let i = 0; i < data.length; i += 4) {
      // Xorshift32 PRNG produces incompressible high-entropy RGB noise for PNG.
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      data[i] = state & 0xff;
      data[i + 1] = (state >>> 8) & 0xff;
      data[i + 2] = (state >>> 16) & 0xff;
      data[i + 3] = transparent && ((i >> 2) & 1) === 0 ? 128 : 255;
    }
    ctx.putImageData(imageData, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error("toBlob failed"))), "image/png"),
    );
    canvas.width = 1;
    canvas.height = 1;
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
      reader.readAsDataURL(blob);
    });
    return dataUrl.slice(dataUrl.indexOf(",") + 1);
  }, options);
  return Buffer.from(base64, "base64");
}

async function generateTinyPng(page: Page, color: string): Promise<Buffer> {
  const base64 = await page.evaluate(async (fill) => {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, 64, 64);
    const dataUrl = canvas.toDataURL("image/png");
    canvas.width = 1;
    canvas.height = 1;
    return dataUrl.slice(dataUrl.indexOf(",") + 1);
  }, color);
  return Buffer.from(base64, "base64");
}

test("P2-1: batch auto-fit reduces oversized references under 10 MB while preserving alpha and metadata", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const runRequests: string[] = [];

  await page.route("**/config.json", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/runpod/**", async (route) => {
    const url = route.request().url();
    if (url.endsWith("/run")) {
      runRequests.push(route.request().postData() ?? "");
      return route.fulfill({ json: { id: "autofit-job", status: "COMPLETED", output: { images: [] } } });
    }
    if (url.includes("/status/")) {
      return route.fulfill({ json: { id: "autofit-job", status: "COMPLETED", output: { images: [] } } });
    }
    return route.abort();
  });

  await page.goto("/");

  // Connect to a mocked RunPod endpoint so #generate can become enabled after auto-fit.
  await page.locator("#connection-open").click();
  await page.locator("#endpoint-id").fill("autofit-endpoint");
  await page.locator("#api-key").fill("fixture-key");
  await page.locator("#connection-form button[type=submit]").click();
  await expect(page.locator("#connection-dot")).toHaveClass(/connected/);

  await page.locator("#prompt").fill("Composite <image1> into <image2>");

  // Generate two high-entropy PNGs (transparent larger than opaque) so serialized JSON exceeds 10 MB
  // and auto-fit is guaranteed to re-encode the transparent reference first.
  const transparentPng = await generateNoisyPng(page, {
    width: 1500,
    height: 1500,
    transparent: true,
    seed: 0x12345678,
  });
  const opaquePng = await generateNoisyPng(page, {
    width: 1350,
    height: 1350,
    transparent: false,
    seed: 0x87654321,
  });

  await page.locator("#reference-upload").setInputFiles([
    { name: "alpha-hero.png", mimeType: "image/png", buffer: transparentPng },
    { name: "opaque-bg.png", mimeType: "image/png", buffer: opaquePng },
  ]);

  const cards = page.locator("#references .reference-card");
  await expect(cards).toHaveCount(2);

  // Oversized payload triggers 10 MB validation blocker, disables #generate, and reveals auto-fit helpers.
  await expect(page.locator("#reference-budget-helper")).toBeVisible();
  await expect(page.locator("#auto-fit-references")).toBeVisible();
  await expect(page.locator("#validation-auto-fit")).toBeVisible();
  await expect(page.locator("#reference-budget-status")).toContainText("exceeds 10.00 MB");
  await expect(page.locator("#validation")).not.toBeEmpty();
  await expect(page.locator("#generate")).toBeDisabled();

  // Set custom alias and role on the transparent reference (index 0) via the options modal.
  await openReferenceOptions(page, 0);
  const aliasInput = page.getByLabel("Reference 1 alias", { exact: true });
  await aliasInput.fill("hero");
  await aliasInput.press("Tab");
  await page.getByLabel("Reference 1 role", { exact: true }).selectOption("person");
  await expect(aliasInput).toHaveValue("hero");
  await expect(page.getByLabel("Reference 1 role", { exact: true })).toHaveValue("person");
  await page.locator("#content-dialog [data-close]").click();
  await expect(page.locator("#content-dialog")).toBeHidden();

  // Run batch auto-fit.
  await page.locator("#auto-fit-references").click();

  await expect(page.locator("#toast")).toContainText(/Auto-fit complete: .+ → .+ \(\d+ of 2 references updated\)\./);
  await expect(page.locator("#validation")).toHaveText("");
  await expect(page.locator("#generate")).toBeEnabled();

  // Custom alias and role remain intact after auto-fit.
  await openReferenceOptions(page, 0);
  await expect(page.getByLabel("Reference 1 alias", { exact: true })).toHaveValue("hero");
  await expect(page.getByLabel("Reference 1 role", { exact: true })).toHaveValue("person");
  await page.locator("#content-dialog [data-close]").click();
  await expect(page.locator("#content-dialog")).toBeHidden();

  // Submit to mocked /run endpoint and inspect the real UTF-8 serialized request body.
  await page.locator("#generate").click();
  await expect.poll(() => runRequests.length).toBe(1);

  const rawBody = runRequests[0];
  const utf8Bytes = Buffer.byteLength(rawBody, "utf8");
  expect(utf8Bytes).toBeLessThanOrEqual(10_000_000);

  const payload = JSON.parse(rawBody) as { input: { images: string[] } };
  expect(payload.input.images).toHaveLength(2);
  const transparentRaw = payload.input.images[0];
  const transparentBase64 = transparentRaw.startsWith("data:")
    ? transparentRaw.slice(transparentRaw.indexOf(",") + 1)
    : transparentRaw;
  const header = Buffer.from(transparentBase64.slice(0, 32), "base64");
  const isPng =
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a;
  const isWebp =
    header.length >= 12 &&
    header.subarray(0, 4).toString("ascii") === "RIFF" &&
    header.subarray(8, 12).toString("ascii") === "WEBP";
  const isJpeg = header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
  expect(isPng || isWebp).toBe(true);
  expect(isJpeg).toBe(false);

  const transparentDomMime = await cards.nth(0).evaluate(async (card) => {
    const src = card.querySelector<HTMLImageElement>("img")!.src;
    return (await (await fetch(src)).blob()).type;
  });
  expect(["image/webp", "image/png"]).toContain(transparentDomMime);
  expect(transparentDomMime).not.toBe("image/jpeg");
});

test("P2-2: surfaced up/down controls, HTML5 drag-and-drop splice reordering, and drop-zone file drop", async ({
  page,
}) => {
  await page.route("**/config.json", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/runpod/**", (route) => route.abort());

  await page.goto("/");

  const pngA = await generateTinyPng(page, "#d946ef");
  const pngB = await generateTinyPng(page, "#0ea5e9");
  const pngC = await generateTinyPng(page, "#22c55e");
  const pngD = await generateTinyPng(page, "#f59e0b");

  await page.locator("#reference-upload").setInputFiles([
    { name: "A.png", mimeType: "image/png", buffer: pngA },
    { name: "B.png", mimeType: "image/png", buffer: pngB },
    { name: "C.png", mimeType: "image/png", buffer: pngC },
  ]);

  const cards = page.locator("#references .reference-card");
  const cardNames = () =>
    cards.evaluateAll((els) =>
      els.map((el) => el.querySelector<HTMLImageElement>("img")?.alt ?? ""),
    );
  await expect(cards).toHaveCount(3);
  await expect.poll(cardNames).toEqual(["A.png", "B.png", "C.png"]);

  const prompt = page.locator("#prompt");
  await prompt.fill("Use <image1>, <image2>, and <image3>");

  // Move up/down controls live in the reference options modal with boundary buttons disabled.
  await openReferenceOptions(page, 0);
  const move1Up = page.locator('button[aria-label="Move reference 1 up"]');
  const move1Down = page.locator('button[aria-label="Move reference 1 down"]');
  await expect(move1Up).toBeVisible();
  await expect(move1Down).toBeVisible();
  await expect(move1Up).toBeDisabled();

  // Click Move reference 1 down: order becomes B.png, A.png, C.png and prompt remaps.
  await move1Down.click();
  await expect(page.locator("#content-dialog")).toBeHidden();
  await expect.poll(cardNames).toEqual(["B.png", "A.png", "C.png"]);
  await expect(cards.locator(".ref-tag-badge")).toHaveText(["<image1>", "<image2>", "<image3>"]);
  await expect(prompt).toHaveValue("Use <image2>, <image1>, and <image3>");

  // Last reference has Move down disabled in its options modal.
  await openReferenceOptions(page, 2);
  const move3Down = page.locator('button[aria-label="Move reference 3 down"]');
  await expect(move3Down).toBeVisible();
  await expect(move3Down).toBeDisabled();
  await page.locator("#content-dialog [data-close]").click();
  await expect(page.locator("#content-dialog")).toBeHidden();

  // Drag card index 0 (B.png) onto card index 2 (C.png) via HTML5 drag-and-drop.
  await page.evaluate(() => {
    const allCards = Array.from(document.querySelectorAll<HTMLElement>("#references .reference-card"));
    const source = allCards[0];
    const target = allCards[2];
    const dataTransfer = new DataTransfer();
    source.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer }));
    target.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer }));
    target.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer }));
    target.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
    source.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer }));
  });

  // Splice insertion moves index 0 to index 2 -> A.png, C.png, B.png (NOT swap C.png, A.png, B.png).
  await expect.poll(cardNames).toEqual(["A.png", "C.png", "B.png"]);
  await expect(cards.locator(".ref-tag-badge")).toHaveText(["<image1>", "<image2>", "<image3>"]);
  // Prompt tags follow moved image IDs: A (<image2>-><image1>), B (<image1>-><image3>), C (<image3>-><image2>).
  await expect(prompt).toHaveValue("Use <image1>, <image3>, and <image2>");

  // Dropping a 4th file onto #drop-zone still works normally.
  await page.evaluate((base64) => {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    const file = new File([bytes], "D.png", { type: "image/png" });
    const dt = new DataTransfer();
    dt.items.add(file);
    const dropZone = document.querySelector("#drop-zone")!;
    dropZone.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
    dropZone.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
    dropZone.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, pngD.toString("base64"));

  await expect(cards).toHaveCount(4);
  await expect.poll(cardNames).toEqual(["A.png", "C.png", "B.png", "D.png"]);
  await expect(cards.locator(".ref-tag-badge")).toHaveText(["<image1>", "<image2>", "<image3>", "<image4>"]);
});
