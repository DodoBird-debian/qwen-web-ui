import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("P-2: verifyUnknownSeries reconciles high-bit (> 2^53 - 1) seed via seed_str despite float64 rounding", async ({ page }) => {
  const endpoint = "p2-endpoint";
  const exactSeed = "9223372036854775800";
  const roundedSeed = 9223372036854776000;
  const pngBytes = await readFile(new URL("../fixtures/worker-result.png", import.meta.url));
  const imageBase64 = pngBytes.toString("base64");

  await page.route("**/config.json", (route) =>
    route.fulfill({ json: { endpointId: endpoint, serverAuth: true } }),
  );
  await page.route(`**/api/runpod/${endpoint}/run`, (route) =>
    route.abort("connectionreset"),
  );
  await page.route(`**/api/runpod/${endpoint}/status/job-high-seed`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        id: "job-high-seed",
        status: "COMPLETED",
        output: {
          images: [
            {
              image_base64: imageBase64,
              mime_type: "image/png",
              width: 256,
              height: 256,
              seed: roundedSeed,
              seed_str: exactSeed,
            },
          ],
          delivery: {
            requested_images: 1,
            returned_images: 1,
            partial: false,
            seeds: [
              {
                seed: roundedSeed,
                seed_str: exactSeed,
                generated: true,
                returned: true,
                recovery_saved: false,
                reason: "returned",
              },
            ],
          },
        },
      }),
    }),
  );

  await page.goto("/");
  await expect(page.locator("#connection-dot")).toHaveClass(/connected/);

  const options = page.locator("#run-options");
  if (!(await options.evaluate((el: HTMLDetailsElement) => el.open))) {
    await options.locator("summary").click();
  }
  await page.locator("#run-kind").selectOption("series");
  await page.locator("#series-total").fill("2");
  await page.locator("#series-batch").selectOption("1");
  await page.locator("#width").fill("256");
  await page.locator("#height").fill("256");
  await page.locator("#seed").fill(exactSeed);
  await page.locator("#prompt").fill("High bit seed reconciliation");

  await expect(page.locator("#generate")).toBeEnabled();
  await page.locator("#generate").click();
  await expect(page.locator("#run-progress")).toContainText("submission-uncertain");

  await page.locator("#series-verify").click();
  const dialog = page.locator("#content-dialog");
  await expect(dialog).toBeVisible();
  await dialog
    .getByLabel("RunPod job ID, if you found the submitted request")
    .fill("job-high-seed");
  await dialog.getByRole("button", { name: "Check this job ID" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.locator("#toast")).not.toContainText("returned seeds do not match");
  await expect(page.locator("#run-progress")).toContainText("1 / 2");
  await expect(page.locator("#run-progress")).not.toContainText("submission-uncertain");
});

test("P-6: resizeReference preserves <= 100:1 aspect ratio for a valid 4000x40 (100:1) reference", async ({ page }) => {
  await page.route("**/config.json", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/runpod/**", (route) => route.abort());
  await page.goto("/");

  const result = await page.evaluate(async () => {
    const path = "/src/references/images.ts";
    const { loadReference, resizeReference, releaseReference } = await import(path);

    const canvas = document.createElement("canvas");
    canvas.width = 4000;
    canvas.height = 40;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#336699";
    ctx.fillRect(0, 0, 4000, 40);
    const pngBlob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("toBlob failed"))), "image/png"),
    );

    const ref = await loadReference(pngBlob, "wide-100-to-1.png");
    try {
      const resized = await resizeReference(ref, 1024, "webp", 88);
      try {
        return {
          originalWidth: ref.width,
          originalHeight: ref.height,
          width: resized.width,
          height: resized.height,
          mime: resized.blob.type,
        };
      } finally {
        releaseReference(resized);
      }
    } finally {
      releaseReference(ref);
      canvas.width = canvas.height = 1;
    }
  });

  expect(result.originalWidth).toBe(4000);
  expect(result.originalHeight).toBe(40);
  expect(result.width).toBeGreaterThan(0);
  expect(result.height).toBeGreaterThan(0);
  expect(Math.max(result.width, result.height)).toBeLessThanOrEqual(
    Math.min(result.width, result.height) * 100,
  );
  expect(result.mime).toBe("image/webp");
});

test("P-10: importing JSON with non-preset output_resolution=768 preserves value in SettingsPanel and request preview", async ({ page }) => {
  await page.route("**/config.json", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/runpod/**", (route) => route.abort());
  await page.goto("/");

  const payload = JSON.stringify({
    prompt: "a ceramic vase",
    output_resolution: 768,
  });
  await page.locator("#json-upload").setInputFiles({
    name: "request-768.json",
    mimeType: "application/json",
    buffer: Buffer.from(payload, "utf-8"),
  });

  await expect(page.locator("#prompt")).toHaveValue("a ceramic vase");
  await expect(page.locator("#validation")).toHaveText("");
  await expect(page.locator("#ref-resolution")).toHaveValue("768");

  await page.locator("#request-preview").click();
  const dialog = page.locator("#content-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(".json-preview")).toContainText('"output_resolution": 768');
});
