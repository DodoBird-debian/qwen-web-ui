import { test, expect, type Page } from "@playwright/test";
import { openReferenceOptions, selectEditMode } from "./_ribbon";

async function syntheticPng(page: Page, colour = "#204060"): Promise<Buffer> {
  const base64 = await page.evaluate((fill) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 128;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = fill;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png").split(",")[1];
  }, colour);
  return Buffer.from(base64, "base64");
}

async function enterPaintAnAreaWithSource(page: Page, colour = "#204060") {
  const png = await syntheticPng(page, colour);
  await selectEditMode(page, "inpaint");
  await page.locator("#source-upload").setInputFiles({
    name: "source.png",
    mimeType: "image/png",
    buffer: png,
  });
  await expect(page.locator("#editor-tools")).toBeVisible();
  await expect(page.locator(".mask-layer")).toBeVisible();
}

test("skip-to-workspace link becomes visible on Tab and focuses #prompt on Enter", async ({
  page,
}) => {
  await page.goto("/");

  await page.keyboard.press("Tab");

  const skipLink = page.locator(".skip-link");
  await expect(skipLink).toHaveText("Skip to workspace");
  await expect(skipLink).toBeFocused();

  const box = await skipLink.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(20);
  expect(box!.height).toBeGreaterThan(15);

  await page.keyboard.press("Enter");

  const activeId = await page.evaluate(() => document.activeElement?.id ?? null);
  expect(activeId).toBe("prompt");

  const outlineStyle = await page.evaluate(
    () => getComputedStyle(document.querySelector("#prompt")!).outlineStyle,
  );
  expect(outlineStyle).not.toBe("none");
});

test("editor [data-tool] buttons keep aria-pressed in sync across clicks and keyboard shortcuts", async ({
  page,
}) => {
  await page.goto("/");
  await enterPaintAnAreaWithSource(page);

  const brush = page.locator('[data-tool="brush"]');
  const erase = page.locator('[data-tool="erase"]');
  const rectangle = page.locator('[data-tool="rectangle"]');
  const ellipse = page.locator('[data-tool="ellipse"]');
  const pan = page.locator('[data-tool="pan"]');

  await expect(brush).toHaveAttribute("aria-pressed", "true");
  await expect(erase).toHaveAttribute("aria-pressed", "false");
  await expect(rectangle).toHaveAttribute("aria-pressed", "false");
  await expect(ellipse).toHaveAttribute("aria-pressed", "false");
  await expect(pan).toHaveAttribute("aria-pressed", "false");

  await erase.click();
  await expect(erase).toHaveAttribute("aria-pressed", "true");
  await expect(brush).toHaveAttribute("aria-pressed", "false");

  const maskCanvas = page.locator(".mask-layer");
  await maskCanvas.focus();
  await expect(maskCanvas).toBeFocused();
  await page.keyboard.press("r");

  await expect(rectangle).toHaveAttribute("aria-pressed", "true");
  await expect(erase).toHaveAttribute("aria-pressed", "false");
});

test("region and reference reorder buttons expose accessible names and titles", async ({
  page,
}) => {
  await page.goto("/");
  await enterPaintAnAreaWithSource(page);

  await page.locator("#region-panel").getByRole("button", { name: "+ Region" }).click();
  await expect(page.locator("#region-panel .region-row")).toHaveCount(2);

  for (const label of [
    "Move region 1 up",
    "Move region 1 down",
    "Move region 2 up",
    "Move region 2 down",
  ]) {
    const button = page.getByRole("button", { name: label });
    await expect(button).toHaveCount(1);
    await expect(button).toHaveAttribute("title", label);
  }

  const ref1 = await syntheticPng(page, "#8a3030");
  const ref2 = await syntheticPng(page, "#308a4c");
  await page.locator("#reference-upload").setInputFiles([
    { name: "ref-1.png", mimeType: "image/png", buffer: ref1 },
    { name: "ref-2.png", mimeType: "image/png", buffer: ref2 },
  ]);
  await expect(page.locator("#references .reference-card")).toHaveCount(2);

  for (const [index, labels] of [
    [0, ["Move reference 1 up", "Move reference 1 down"]],
    [1, ["Move reference 2 up", "Move reference 2 down"]],
  ] as const) {
    await openReferenceOptions(page, index);
    for (const label of labels) {
      const button = page.getByRole("button", { name: label });
      await expect(button).toBeVisible();
    }
    await page.locator("#content-dialog [data-close]").click();
    await expect(page.locator("#content-dialog")).not.toBeVisible();
  }
});
