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

  test("Technicals tab handles serverAuth:false without uncaught errors, validates job IDs, and keeps #connection-label accurate (H1, M4, M5)", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));

    await page.route("**/config.json", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          endpointId: "base12345678",
          serverAuth: false,
          models: {
            base: { endpointId: "base12345678", serverAuth: false },
            turbo: { endpointId: "turbo87654321", serverAuth: false },
          },
        }),
      }),
    );

    let runpodCalls = 0;
    await page.route("**/runpod/**", (route) => {
      runpodCalls++;
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });

    await page.goto("/");

    // M5: Disconnected state must show "Connect RunPod", never the raw endpoint ID
    await expect(page.locator("#connection-label")).toHaveText("Connect RunPod");

    await openTab(page, "technicals");

    // H1: [data-model-switch="base"] with serverAuth:false opens #connection-dialog pre-selected to base
    await page.locator('[data-model-switch="base"]').click();
    await expect(page.locator("#connection-dialog")).toBeVisible();
    await expect(page.locator("#endpoint-model")).toHaveValue("base");
    await expect(page.locator("#endpoint-id")).toHaveValue("base12345678");
    await page.locator("#connection-dialog [data-close]").click();
    await expect(page.locator("#connection-dialog")).toBeHidden();

    // H1: #tech-endpoint-default with serverAuth:false opens #connection-dialog without throwing
    await page.locator("#tech-endpoint-default").click();
    await expect(page.locator("#connection-dialog")).toBeVisible();
    await page.locator("#connection-dialog [data-close]").click();
    await expect(page.locator("#connection-dialog")).toBeHidden();

    // H1: #tech-model-defaults ALWAYS resets settings even when serverAuth:false
    await openTab(page, "generation");
    await page.locator("#aspect").selectOption("512x512");
    await expect(page.locator("#width")).toHaveValue("512");
    await openTab(page, "technicals");
    await page.locator("#tech-model-defaults").click();
    await expect(page.locator("#width")).toHaveValue("1024");

    // H1 + M5: #tech-connect-btn connects to the active model's endpoint, updates #connection-label, and clears #tech-api-key
    await page.locator("#tech-api-key").fill("rpa_test_key_123");
    await page.locator("#tech-connect-btn").click();
    await expect(page.locator("#connection-label")).toHaveText("turbo87654321");
    await expect(page.locator("#tech-api-key")).toHaveValue("");

    // M4: Invalid job ID in #tech-resume-id is rejected upfront with an error toast and zero RunPod calls
    await page.locator("#tech-resume-id").fill("../invalid/job");
    await page.locator("#tech-check-job").click();
    await expect(page.locator("#toast")).toContainText("valid RunPod job ID");
    expect(runpodCalls).toBe(0);

    expect(errors).toEqual([]);
  });

  test("Stage #view-editor switches back from Results in generate mode (M1)", async ({
    page,
  }) => {
    await page.route("**/config.json", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ endpointId: "ep123456", serverAuth: true }),
      }),
    );
    await page.route("**/runpod/ep123456/run", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ id: "job-m1-1", status: "IN_QUEUE" }),
      }),
    );
    await page.route("**/runpod/ep123456/status/job-m1-1", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "job-m1-1",
          status: "COMPLETED",
          output: {
            images: [{ data: PNG_1X1.toString("base64"), mime: "image/png", seed: 42 }],
          },
        }),
      }),
    );

    await page.goto("/");
    await page.locator("#prompt").fill("Studio ceramic teapot");
    await expect(page.locator("#generate")).toBeEnabled();
    await page.locator("#generate").click();

    await expect(page.locator("#results")).toBeVisible();
    await expect(page.locator("#view-results")).toHaveAttribute("aria-pressed", "true");

    // M1: Clicking #view-editor in generate mode genuinely returns to editor/empty state
    await page.locator("#view-editor").click();
    await expect(page.locator("#results")).toBeHidden();
    await expect(page.locator("#empty-state")).toBeVisible();
    await expect(page.locator("#view-editor")).toHaveAttribute("aria-pressed", "true");

    // Clicking #view-results returns to Results
    await page.locator("#view-results").click();
    await expect(page.locator("#results")).toBeVisible();
    await expect(page.locator("#view-results")).toHaveAttribute("aria-pressed", "true");
  });

  test("Projects dropdown updates live on save and restores clicked project directly (M2)", async ({
    page,
  }) => {
    await page.goto("/");
    await page.locator("#prompt").fill("Saved lighthouse scene");
    await openTab(page, "projects");

    await page.locator("#save-project").click();
    await expect(page.locator("#projects-tab-badge")).toHaveText("1");
    await expect(page.locator("#projects-dropdown-label")).toHaveText(
      "Saved projects / series (1)",
    );

    // Mutate prompt, then restore directly via Projects dropdown
    await page.locator("#prompt").fill("Temporary draft prompt");
    await page.locator("#projects-dropdown-trigger").click();
    await expect(page.locator("#projects-dropdown-menu")).toBeVisible();
    await page
      .locator("#projects-dropdown-menu .dropdown-item", {
        hasText: "Saved lighthouse scene",
      })
      .click();

    // Must restore directly without opening the #content-dialog modal
    await expect(page.locator("#prompt")).toHaveValue("Saved lighthouse scene");
    await expect(page.locator("#content-dialog")).toBeHidden();
  });

  test("Checking #outpaint-enabled from generate mode switches to inpaint outpaint mode (M3) and .ref-dims preserves file size after refresh (M6)", async ({
    page,
  }) => {
    await page.goto("/");

    // M6: Upload reference, insert <image1>, wait for debounced refresh(), verify .ref-dims keeps byte size
    await page
      .locator("#reference-upload")
      .setInputFiles([{ name: "mug.png", mimeType: "image/png", buffer: PNG_1X1 }]);
    const dims = page.locator("#references .ref-card .ref-dims").first();
    await expect(dims).toHaveText(/\d+\s*(B|KB|MB)/);

    await page.locator("#references .ref-card .ref-btn-insert").first().click();
    await expect(page.locator("[data-reference-uses]").first()).toHaveText("1 prompt uses");
    // .ref-dims must NOT be clobbered to "1 prompt uses"
    await expect(dims).toHaveText(/\d+\s*(B|KB|MB)/);
    await expect(dims).toHaveAttribute("title", /1 prompt uses/);

    // M3: From generate mode, open Edit & Mask tab and check #outpaint-enabled
    await openTab(page, "edit");
    await page.locator("#outpaint-enabled").check();
    await expect(page.locator("#open-outpaint")).toHaveClass(/\bactive\b/);
    await expect(page.locator("#outpaint-controls")).toHaveJSProperty("hidden", false);
    await expect(page.locator("#edit-mode-label")).toHaveText("Edit mode: Extend edges");
    await expect(page.locator("#generate")).toContainText("Extend canvas");
  });

  test("Tapping the active ribbon tab collapses the ribbon deck; tapping again or another tab re-opens it", async ({
    page,
  }) => {
    await page.goto("/");
    const deck = page.locator(".ribbon-deck");
    await expect(deck).toBeVisible();

    // Tap active tab (generation) -> collapses deck
    await page.locator('.office-tab[data-tab="generation"]').click();
    await expect(deck).toBeHidden();
    await expect(page.locator('.office-tab[data-tab="generation"]')).toHaveAttribute(
      "aria-expanded",
      "false",
    );

    // Tap same tab again -> re-opens deck
    await page.locator('.office-tab[data-tab="generation"]').click();
    await expect(deck).toBeVisible();
    await expect(page.locator('.office-tab[data-tab="generation"]')).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    // Collapse again, then tap another tab -> opens that tab
    await page.locator('.office-tab[data-tab="generation"]').click();
    await expect(deck).toBeHidden();
    await page.locator('.office-tab[data-tab="edit"]').click();
    await expect(deck).toBeVisible();
    await expect(page.locator("#panel-edit")).toBeVisible();
  });

  test("Image history lives inside the Projects tab and Inspector modal is full-width, fitted, JSON-collapsed, and backdrop-closable", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 960 });
    await page.goto("/");
    const pngBase64 = await page.evaluate(() => {
      const c = document.createElement("canvas");
      c.width = c.height = 512;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#3a6e4c";
      ctx.fillRect(0, 0, 512, 512);
      return c.toDataURL("image/png").split(",")[1];
    });
    await page.route("**/api/runpod/**", async (route) => {
      if (route.request().url().endsWith("/run")) {
        return route.fulfill({ json: { id: "inspect-job-1", status: "IN_QUEUE" } });
      }
      return route.fulfill({
        json: {
          id: "inspect-job-1",
          status: "COMPLETED",
          output: {
            images: [
              {
                image_base64: pngBase64,
                mime_type: "image/png",
                width: 512,
                height: 512,
                seed: 777,
              },
            ],
          },
        },
      });
    });

    await page.locator("#connection-open").click();
    await page.locator("#endpoint-id").fill("inspect-ep");
    await page.locator("#api-key").fill("inspect-key");
    await page.locator("#connection-form button[type=submit]").click();

    await page.locator("#width").fill("512");
    await page.locator("#height").fill("512");
    await page.locator("#seed").fill("777");
    await page.locator("#prompt").fill("Greenhouse test");
    await expect(page.locator("#generate")).toBeEnabled();
    await page.locator("#generate").click();
    await expect(page.locator(".raw-variant img")).toHaveCount(1);

    // Image history is NOT visible on the main page when Generation tab is active
    await expect(page.locator("#panel-projects #image-history")).toHaveCount(1);
    await expect(page.locator("#image-history")).toBeHidden();
    await openTab(page, "projects");
    await expect(page.locator("#image-history")).toBeVisible();
    await expect(page.locator("#image-history .image-history-card")).toHaveCount(1);

    // Open inspector
    await page.locator(".raw-variant").getByRole("button", { name: "Inspect raw", exact: true }).click();
    const dialog = page.locator("dialog.inspector");
    await expect(dialog).toBeVisible();

    // Full desktop width (not mobile 560px)
    const box = await dialog.boundingBox();
    expect(box).toBeTruthy();
    expect(box!.width).toBeGreaterThan(1000);

    // JSON metadata is collapsed by default so it never obscures the image
    await expect(dialog.locator(".inspection-details")).not.toHaveAttribute("open", "");
    await expect(dialog.locator(".inspection-metadata")).toBeHidden();

    // Canvas fits inside .inspection-viewport without overflowing
    const fitCheck = await dialog.evaluate((el) => {
      const vp = el.querySelector(".inspection-viewport")!.getBoundingClientRect();
      const canvas = el.querySelector(".inspection-stage canvas")!.getBoundingClientRect();
      return {
        canvasW: canvas.width,
        canvasH: canvas.height,
        vpW: vp.width,
        vpH: vp.height,
      };
    });
    expect(fitCheck.canvasW).toBeLessThanOrEqual(fitCheck.vpW);
    expect(fitCheck.canvasH).toBeLessThanOrEqual(fitCheck.vpH);

    // Clicking outside the modal (backdrop) closes it
    await page.mouse.click(4, 4);
    await expect(dialog).toHaveCount(0);
  });
});
