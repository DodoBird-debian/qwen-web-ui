import { expect, test, type Page } from "@playwright/test";
import defaults from "../../public/config.json" with { type: "json" };
import { openSavedProjects, openTab, saveProjectLocally } from "./_ribbon";

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function setupApp(page: Page) {
  const runPayloads: Array<{ input: Record<string, unknown> }> = [];
  let jobCounter = 0;

  await page.route("**/config.json", (route) =>
    route.fulfill({
      json: {
        ...defaults,
        endpointId: "base-test",
        serverAuth: true,
        models: {
          base: { ...defaults.models.base, endpointId: "base-test", serverAuth: true },
          turbo: { ...defaults.models.turbo, endpointId: "turbo-test", serverAuth: true },
        },
      },
    }),
  );

  await page.route("**/api/runpod/**", (route) => {
    const url = route.request().url();
    if (url.endsWith("/run")) {
      const parsed = route.request().postDataJSON() as { input: Record<string, unknown> };
      runPayloads.push(parsed);
      jobCounter += 1;
      return route.fulfill({ json: { id: `job-${jobCounter}`, status: "IN_QUEUE" } });
    }
    return route.fulfill({
      json: {
        id: `job-${jobCounter}`,
        status: "COMPLETED",
        output: {
          images: [
            {
              seed: 42,
              width: 1,
              height: 1,
              mime_type: "image/png",
              image_base64: TINY_PNG_BASE64,
            },
          ],
        },
      },
    });
  });

  await page.goto("/");
  await expect(page.locator("#connection-dot")).toHaveClass(/connected/);
  return { runPayloads };
}

async function switchModel(page: Page, model: "base" | "turbo") {
  await page.locator("#connection-open").click();
  await page.locator("#endpoint-model").selectOption(model);
  await page.locator("#connection-form button[type=submit]").click();
}

test.describe("Settings presets and P2-3 / P2-4 controls", () => {
  test("Base/Turbo step presets toggle visibility, aria-pressed, and restore Base steps", async ({ page }) => {
    await setupApp(page);
    await switchModel(page, "base");

    const stepPresets = page.locator("#step-presets");
    const stepsInput = page.locator("#steps");
    const fastBtn = stepPresets.getByRole("button", { name: "Fast · 25" });
    const qualityBtn = stepPresets.getByRole("button", { name: "Quality · 40" });

    await expect(stepPresets).toBeVisible();

    await fastBtn.click();
    await expect(stepsInput).toHaveValue("25");
    await expect(fastBtn).toHaveAttribute("aria-pressed", "true");
    await expect(qualityBtn).toHaveAttribute("aria-pressed", "false");

    await qualityBtn.click();
    await expect(stepsInput).toHaveValue("40");
    await expect(qualityBtn).toHaveAttribute("aria-pressed", "true");
    await expect(fastBtn).toHaveAttribute("aria-pressed", "false");

    await switchModel(page, "turbo");
    await expect(stepPresets).toBeHidden();
    await expect(stepsInput).toHaveValue("8");

    await switchModel(page, "base");
    await expect(stepPresets).toBeVisible();
    await expect(stepsInput).toHaveValue("40");
    await expect(qualityBtn).toHaveAttribute("aria-pressed", "true");
  });

  test("Canvas size presets populate width/height and custom dimensions switch selector to custom", async ({ page }) => {
    await setupApp(page);

    const aspect = page.locator("#aspect");
    const width = page.locator("#width");
    const height = page.locator("#height");

    await aspect.selectOption("512x512");
    await expect(width).toHaveValue("512");
    await expect(height).toHaveValue("512");

    await aspect.selectOption("1024x1024");
    await expect(width).toHaveValue("1024");
    await expect(height).toHaveValue("1024");

    await aspect.selectOption("16:9");
    await expect(width).toHaveValue("2752");
    await expect(height).toHaveValue("1536");

    await width.fill("768");
    await height.fill("512");
    await expect(aspect).toHaveValue("custom");
  });

  test("Transparent toggle auto-switches JPEG to PNG with non-error toast while preserving WebP", async ({ page }) => {
    await setupApp(page);

    const prompt = page.locator("#prompt");
    const format = page.locator("#format");
    const transparent = page.locator("#transparent");
    const toast = page.locator("#toast");
    const validation = page.locator("#validation");
    const generate = page.locator("#generate");

    await prompt.fill("A glass figurine");
    await format.selectOption("jpeg");
    await expect(format).toHaveValue("jpeg");

    await transparent.check();
    await expect(format).toHaveValue("png");
    await expect(toast).toBeVisible();
    await expect(toast).toContainText("PNG");
    await expect(toast).not.toHaveClass(/error/);
    await expect(validation).toHaveText("");
    await expect(generate).toBeEnabled();

    await format.selectOption("webp");
    await expect(format).toHaveValue("webp");
    await transparent.uncheck();
    await transparent.check();
    await expect(format).toHaveValue("webp");
  });

  test("delivery_policy and transparent_prompt_wrap payload, preview, project round-trip, reset, and mobile layout", async ({ page }) => {
    const { runPayloads } = await setupApp(page);

    const prompt = page.locator("#prompt");
    const transparent = page.locator("#transparent");
    const wrapField = page.locator("#transparent-wrap-field");
    const wrapCheckbox = page.locator("#transparent-prompt-wrap");
    const deliveryPolicy = page.locator("#delivery-policy");
    const generate = page.locator("#generate");

    // Wrap field stays hidden until transparent is checked
    await expect(wrapField).toBeHidden();
    await expect(wrapCheckbox).toBeChecked();
    await openTab(page, "technicals");
    await expect(deliveryPolicy).toHaveValue("fit");

    // Default /run POST omits both delivery_policy and transparent_prompt_wrap
    await openTab(page, "generation");
    await prompt.fill("Studio ceramic bowl");
    await page.locator("#width").fill("256");
    await page.locator("#height").fill("256");
    await page.locator("#seed").fill("42");
    await expect(generate).toBeEnabled();
    await generate.click();

    await expect.poll(() => runPayloads.length).toBe(1);
    expect("delivery_policy" in runPayloads[0].input).toBe(false);
    expect("transparent_prompt_wrap" in runPayloads[0].input).toBe(false);

    // Wait for job completion so Generate is ready again
    await expect(page.locator(".result-seed").first()).toContainText("Seed 42");

    // Enable transparent, uncheck wrap, and choose lossless_only
    await transparent.check();
    await expect(wrapField).toBeVisible();
    await wrapCheckbox.uncheck();
    await openTab(page, "technicals");
    await deliveryPolicy.selectOption("lossless_only");

    // Request preview shows both fields
    await page.locator("#request-preview").click();
    const previewJson = page.locator("#content-dialog .json-preview");
    await expect(previewJson).toBeVisible();
    await expect(previewJson).toContainText('"delivery_policy": "lossless_only"');
    await expect(previewJson).toContainText('"transparent_prompt_wrap": false');
    await page.locator("#content-dialog [data-close]").click();
    await expect(page.locator("#content-dialog")).toBeHidden();

    // POST /run JSON includes both fields
    await expect(generate).toBeEnabled();
    await generate.click();
    await expect.poll(() => runPayloads.length).toBe(2);
    expect(runPayloads[1].input.delivery_policy).toBe("lossless_only");
    expect(runPayloads[1].input.transparent).toBe(true);
    expect(runPayloads[1].input.transparent_prompt_wrap).toBe(false);

    await expect(page.locator(".result-seed").first()).toContainText("Seed 42");

    // Save project, reset settings, then reopen project to verify round-trip
    await saveProjectLocally(page);
    await expect(page.locator("#toast")).toContainText("Project saved");

    await openTab(page, "technicals");
    await page.locator("#reset-settings").click();
    await expect(deliveryPolicy).toHaveValue("fit");
    await openTab(page, "generation");
    await expect(transparent).not.toBeChecked();
    await expect(wrapCheckbox).toBeChecked();
    await expect(wrapField).toBeHidden();

    await openSavedProjects(page);
    await page
      .locator("#content-dialog .history-item")
      .filter({ hasText: "Studio ceramic bowl" })
      .getByRole("button", { name: "Open", exact: true })
      .click();
    await expect(page.locator("#content-dialog")).toBeHidden();

    await openTab(page, "technicals");
    await expect(deliveryPolicy).toHaveValue("lossless_only");
    await openTab(page, "generation");
    await expect(transparent).toBeChecked();
    await expect(wrapField).toBeVisible();
    await expect(wrapCheckbox).not.toBeChecked();

    // Reset settings resets both back to defaults
    await openTab(page, "technicals");
    await page.locator("#reset-settings").click();
    await expect(deliveryPolicy).toHaveValue("fit");
    await openTab(page, "generation");
    await expect(transparent).not.toBeChecked();
    await expect(wrapCheckbox).toBeChecked();
    await expect(wrapField).toBeHidden();

    // Mobile viewport has no horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth);
  });
});
