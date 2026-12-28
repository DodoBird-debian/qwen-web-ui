import { test, expect, type Page } from "@playwright/test";
import { openTab, setPersistence } from "./_ribbon";

async function slide(page: Page, selector: string, value: number) {
  await page.locator(selector).evaluate((element: HTMLInputElement, value) => {
    element.value = String(value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

test("configured offload is editable and overrides persist per endpoint", async ({ page }) => {
  const endpoint = "offloaded-worker";
  let calls = 0;
  await page.route("**/config.json", route => route.fulfill({ json: {
    endpointId: endpoint, serverAuth: true, workerOffload: "text_encoder",
    gpuGiB: 24, safetyGiB: 2, offload: "model",
  } }));
  await page.route("**/api/runpod/**", route => { calls++; return route.abort(); });
  await page.goto("/");
  await expect(page.locator("#connection-dot")).toHaveClass(/connected/);
  await setPersistence(page, true);
  await page.locator("#prompt").fill("A vase");
  await openTab(page, "vram");
  await expect(page.locator("#gpu-inline-offload")).toHaveValue("text_encoder");
  await expect(page.locator("#gpu-inline-capacity")).toHaveValue("24");
  await expect(page.locator("#safety-adder")).toHaveValue("2");
  await expect(page.locator(".vram-legend")).toContainText("Weights: 30.21 GiB");
  await page.locator("#gpu-inline-offload").selectOption("model");
  await expect(page.locator(".vram-legend")).toContainText("Weights: 16.96 GiB");
  await page.locator("#profile-open").click();
  await expect(page.locator("#gpu-offload")).toHaveValue("model");
  await page.locator("#gpu-offload").selectOption("text_encoder");
  await slide(page, "#gpu-safety", 3);
  await page.locator("#profile-form button[type=submit]").click();
  await expect(page.locator("#gpu-inline-offload")).toHaveValue("text_encoder");
  await page.locator("#gpu-inline-offload").selectOption("model");
  await page.reload();
  await openTab(page, "vram");
  await expect(page.locator("#gpu-inline-offload")).toHaveValue("model");
  await expect(page.locator("#gpu-inline-capacity")).toHaveValue("24");
  await expect(page.locator("#safety-adder")).toHaveValue("3");
  await page.locator("#connection-open").click();
  await page.locator("#endpoint-id").fill("another-worker");
  await page.locator("#api-key").fill("fixture-key");
  await page.locator("#connection-form button[type=submit]").click();
  await page.locator("#gpu-inline-offload").selectOption("none");
  await expect(page.locator(".vram-legend")).toContainText("Weights: 30.21 GiB");
  await page.locator("#connection-open").click();
  await page.locator("#endpoint-id").fill(endpoint);
  await page.locator("#connection-form button[type=submit]").click();
  await expect(page.locator("#gpu-inline-offload")).toHaveValue("model");
  await expect(page.locator(".vram-legend")).toContainText("Weights: 16.96 GiB");
  expect(calls).toBe(0);
});

test("GPU capacity and whole-GiB flat safety update both bars and persist without credentials", async ({
  page,
}) => {
  await page.goto("/");
  await setPersistence(page, true);
  await expect(page.locator("#storage-mode-note")).toContainText("Saved in this browser");
  await page.locator("#prompt").fill("A ceramic vase");
  await openTab(page, "vram");
  await page.locator(".memory-details > summary").click();
  await expect(page.locator(".vram-comparison")).toHaveCount(2);
  await expect(page.locator("#safety-adder")).toHaveAttribute("min", "0");
  await expect(page.locator("#safety-adder")).toHaveAttribute("max", "10");
  await expect(page.locator("#safety-adder")).toHaveAttribute("step", "1");
  await page.locator("#gpu-inline-capacity").fill("24");
  await page.locator("#gpu-inline-offload").selectOption("model");
  await page.locator("#safety-adder").fill("10");
  await expect(page.locator(".actual-route")).toHaveAttribute(
    "data-route",
    "over-capacity",
  );
  const bars = await page.locator(".vram-comparison").evaluateAll((elements) =>
    elements.map((element) => ({
      raw: Number((element as HTMLElement).dataset.rawBytes),
      safety: Number((element as HTMLElement).dataset.safetyBytes),
      total: Number((element as HTMLElement).dataset.totalBytes),
    })),
  );
  for (const bar of bars) {
    expect(bar.safety).toBe(10 * 1024 ** 3);
    expect(bar.total - bar.raw).toBe(bar.safety);
  }
  await page.locator("#safety-adder").fill("0");
  await expect(page.locator("#safety-output")).toHaveText("+0 GiB");
  await expect(page.locator(".actual-route")).toHaveAttribute(
    "data-route",
    "single",
  );
  await page.locator("#profile-open").click();
  await page.locator("#gpu-preset").selectOption("96");
  await slide(page, "#gpu-safety", 5);
  await page.locator("#profile-form button[type=submit]").click();
  await expect(page.locator("#gpu-inline-capacity")).toHaveValue("96");
  await expect(page.locator("#safety-output")).toHaveText("+5 GiB");
  await page.reload();
  await openTab(page, "vram");
  await expect(page.locator("#gpu-inline-capacity")).toHaveValue("96");
  await expect(page.locator("#safety-output")).toHaveText("+5 GiB");
});

test("four-image preview is independent of submission and reports transport fit independently of the VRAM route", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator("#prompt").fill("A test image");
  await expect(page.locator("#image-count")).toHaveValue("1");
  await openTab(page, "vram");
  await expect(page.locator("#batch-preview-count")).toHaveValue("4");
  await page.locator(".memory-details > summary").click();
  await expect(page.locator(".vram-comparison.parallel")).toContainText(
    "4× physical batch",
  );
  await expect(page.locator(".memory-details > summary")).toContainText(
    "4× preview: Parallel generation",
  );
  await expect(page.locator(".actual-route")).toHaveAttribute(
    "data-route",
    "single",
  );
  await openTab(page, "generation");
  await page.locator("#image-count").selectOption("4");
  await openTab(page, "vram");
  await expect(page.locator(".actual-route")).toHaveAttribute(
    "data-route",
    "parallel",
  );
  await expect(page.locator("#output-budget")).toContainText("Full-size PNG delivery is uncertain");
  await openTab(page, "generation");
  await page.locator("#format").selectOption("jpeg");
  await expect(page.locator("#output-budget")).toContainText("Compressed output size varies");
  await openTab(page, "vram");
  await expect(page.locator(".actual-route")).toHaveAttribute("data-route", "parallel");
  await page.locator("#batch-preview-count").selectOption("2");
  await expect(page.locator(".vram-comparison.parallel")).toContainText(
    "2× physical batch",
  );
  await openTab(page, "generation");
  await expect(page.locator("#image-count")).toHaveValue("4");
  await page.locator("#separate-jobs").check();
  await openTab(page, "vram");
  await expect(page.locator(".actual-route")).toHaveAttribute(
    "data-route",
    "separate-jobs",
  );
  await page.locator("#request-preview").click();
  await expect(page.locator("#content-dialog")).toContainText("4 images across 4 requests");
  const data = JSON.parse(await page.locator(".json-preview").innerText());
  expect(data.input.num_images).toBe(1);
  for (const key of [
    "safetyGiB",
    "headroomGiB",
    "gpuGiB",
    "offload",
    "batchPreview",
  ])
    expect(data.input[key]).toBeUndefined();
});

test("CFG uses a 1–4 slider and preserves valid imported frozen-API values until the slider moves", async ({
  page,
}) => {
  await page.goto("/");
  await page.locator("#prompt").fill("A test image");
  await expect(page.locator("#cfg")).toHaveAttribute("type", "range");
  await expect(page.locator("#cfg")).toHaveAttribute("min", "1");
  await expect(page.locator("#cfg")).toHaveAttribute("max", "4");
  await page.locator("#cfg").focus();
  await page.locator("#cfg").press("End");
  await expect(page.locator("#cfg-output")).toHaveText("4.0");
  await expect(page.locator("#negative-field")).toBeVisible();
  await page.locator("#request-preview").click();
  expect(
    JSON.parse(await page.locator(".json-preview").innerText()).input
      .true_cfg_scale,
  ).toBe(4);
  await page.locator("#content-dialog [data-close]").click();
  await page
    .locator("#json-upload")
    .setInputFiles({
      name: "old-request.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({ input: { prompt: "Imported", true_cfg_scale: 8 } }),
      ),
    });
  await expect(page.locator("#cfg-output")).toHaveText("8");
  await expect(page.locator("#cfg-import-note")).toContainText("preserved");
  await page.locator("#request-preview").click();
  expect(
    JSON.parse(await page.locator(".json-preview").innerText()).input
      .true_cfg_scale,
  ).toBe(8);
  await page.locator("#content-dialog [data-close]").click();
  await page.locator("#cfg").focus();
  await page.locator("#cfg").press("Home");
  await expect(page.locator("#cfg-output")).toHaveText("1.0");
  await expect(page.locator("#cfg-import-note")).toBeHidden();
  await expect(page.locator("#negative-field")).toBeHidden();
});
