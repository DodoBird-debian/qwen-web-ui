import { expect, test } from "@playwright/test";
import { openTab, selectEditMode } from "./_ribbon";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

test.describe("Editorial Ribbon Workstation", () => {
  test("renders 3-band light editorial shell with zero page scroll at 1920x1080 and all 6 ribbon tabs", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto("/");

    // Verify light editorial palette (#F6F6F6 page, #FFFFFF chrome, #1D4ED8 active blue)
    const palette = await page.evaluate(() => {
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const chromeBg = getComputedStyle(
        document.querySelector(".top-chrome")!,
      ).backgroundColor;
      const activeTab = getComputedStyle(
        document.querySelector(".office-tab.active")!,
      ).color;
      const noOverflow =
        document.documentElement.scrollHeight <= window.innerHeight &&
        document.documentElement.scrollWidth <= window.innerWidth;
      return { bodyBg, chromeBg, activeTab, noOverflow };
    });
    expect(palette.bodyBg).toBe("rgb(246, 246, 246)");
    expect(palette.chromeBg).toBe("rgb(255, 255, 255)");
    expect(palette.activeTab).toBe("rgb(29, 78, 216)");
    expect(palette.noOverflow).toBe(true);

    // Verify all 6 MS Office ribbon tabs switch cleanly
    for (const tab of [
      "generation",
      "edit",
      "grid",
      "vram",
      "projects",
      "technicals",
    ] as const) {
      await openTab(page, tab);
      await expect(page.locator(`#panel-${tab}`)).toBeVisible();
    }

    // Live VRAM badge on Size & VRAM tab
    await expect(page.locator("#vram-tab-badge")).toContainText("GiB");

    // Stage telemetry updates dynamically when canvas size changes
    await openTab(page, "generation");
    await page.locator("#aspect").selectOption("512x512");
    await expect(page.locator("#stage-telemetry")).toContainText(
      "512 × 512 · DRAFT",
    );
  });

  test("2-column references pane fits 4 cards without scroll and scrolls cleanly on 5th card", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto("/");

    const makeFile = (n: number) => ({
      name: `ref-${n}.png`,
      mimeType: "image/png",
      buffer: PNG_1X1,
    });

    await page
      .locator("#reference-upload")
      .setInputFiles([makeFile(1), makeFile(2), makeFile(3), makeFile(4)]);
    await expect(page.locator("#references .ref-card")).toHaveCount(4);
    await expect(page.locator("#reference-count")).toHaveText("4 / 10");

    const scroll4 = await page.evaluate(() => {
      const el = document.querySelector(".refs-scroll")!;
      return { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
    });
    expect(scroll4.scrollHeight).toBeLessThanOrEqual(scroll4.clientHeight + 2);

    // Add 5th reference -> vertical scroll activates
    await page.locator("#reference-upload").setInputFiles([makeFile(5)]);
    await expect(page.locator("#references .ref-card")).toHaveCount(5);
    await expect(page.locator("#reference-count")).toHaveText("5 / 10");

    const scroll5 = await page.evaluate(() => {
      const el = document.querySelector(".refs-scroll")!;
      return { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight };
    });
    expect(scroll5.scrollHeight).toBeGreaterThan(scroll5.clientHeight);

    // Insert button inserts real worker tag <image1> into prompt
    await page
      .locator("#references .ref-card")
      .first()
      .locator(".ref-btn-insert")
      .click();
    await expect(page.locator("#prompt")).toHaveValue("<image1>");

    // Delete button removes reference and re-indexes
    await page
      .locator("#references .ref-card")
      .first()
      .locator(".ref-btn-delete")
      .click();
    await expect(page.locator("#references .ref-card")).toHaveCount(4);
    await expect(page.locator("#reference-count")).toHaveText("4 / 10");
  });

  test("Edit mode dropdown auto-switches to Edit & Mask tab and starter RGBA chip enables transparency", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto("/");

    // Click Isolated Product (RGBA) starter chip
    await page
      .locator(".starter-chips .chip", { hasText: "Isolated Product (RGBA)" })
      .click();
    await expect(page.locator("#transparent")).toBeChecked();
    await expect(page.locator("#prompt")).not.toHaveValue("");

    // Switch to Paint an area -> automatically activates Edit & Mask ribbon tab
    await selectEditMode(page, "inpaint");
    await expect(page.locator("#panel-edit")).toHaveClass(/\bactive\b/);
    await expect(page.locator("#edit-empty-title")).toContainText(
      "Load a source image",
    );
  });

  test("Find uses in prompt variants opens #variants-dialog and mobile/1280px layouts keep controls inside viewport", async ({
    page,
  }) => {
    // 1. Find uses inside prompt variants opens #variants-dialog with zero error
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/");
    const tabsOverflow = await page.evaluate(() => {
      const nav = document.querySelector(".office-tabs")!;
      return nav.scrollWidth > nav.clientWidth + 1;
    });
    expect(tabsOverflow).toBe(false);

    await page
      .locator("#reference-upload")
      .setInputFiles([{ name: "vref.png", mimeType: "image/png", buffer: PNG_1X1 }]);
    await openTab(page, "grid");
    await page.locator("#open-variants-btn").click();
    await page
      .locator("#prompt-variants")
      .fill("Warm | Studio shot of <image1>\nCool | Cool studio shot of <image1>");
    await page.locator("#variants-apply").click();
    await page.locator("#references .ref-card .ref-more-btn").first().click();
    await page.getByRole("button", { name: "Find uses", exact: true }).click();
    await expect(page.locator("#variants-dialog")).toBeVisible();
    await page.locator("#variants-dialog [data-close]").click();

    // 2. Mobile 390x844: #generate and Size & VRAM panel stay inside 390px viewport
    await page.setViewportSize({ width: 390, height: 844 });
    const genBox = await page.locator("#generate").boundingBox();
    expect(genBox).not.toBeNull();
    expect(genBox!.x + genBox!.width).toBeLessThanOrEqual(390.5);

    await openTab(page, "vram");
    const vramBox = await page.locator("#memory-estimate .vram-meter-box").boundingBox();
    expect(vramBox).not.toBeNull();
    expect(vramBox!.x + vramBox!.width).toBeLessThanOrEqual(390.5);
  });
});
