import { expect, test, type Page } from "@playwright/test";
import defaults from "../../public/config.json" with { type: "json" };
import { openTab, setPersistence } from "./_ribbon";

async function slide(page: Page, selector: string, value: number) {
  await page.locator(selector).evaluate((element: HTMLInputElement, next) => {
    element.value = String(next);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

test("GPU profile preset sync, dialog/inline reset, memory-details stability, and transparent output budget", async ({
  page,
}) => {
  const endpoint = defaults.models.turbo.endpointId;
  const profileKey = `qwen-profile:${endpoint}`;
  const runpodCalls: string[] = [];
  const pageErrors: string[] = [];

  page.on("pageerror", (error) => {
    pageErrors.push(error.message);
  });

  await page.route("**/config.json", (route) =>
    route.fulfill({
      json: {
        ...defaults,
        endpointId: endpoint,
        serverAuth: true,
        models: {
          base: { ...defaults.models.base, serverAuth: true },
          turbo: { ...defaults.models.turbo, serverAuth: true },
        },
      },
    }),
  );
  await page.route("**/api/runpod/**", (route) => {
    runpodCalls.push(route.request().url());
    return route.abort();
  });

  await page.goto("/");
  await expect(page.locator("#connection-dot")).toHaveClass(/connected/);

  await setPersistence(page, true);
  await expect(page.locator("#storage-mode-note")).toContainText(
    "Saved in this browser",
  );

  // 1. Open Size & VRAM tab -> Endpoint default 48 GiB, reset button hidden.
  await openTab(page, "vram");
  await expect(page.locator("#gpu-inline-capacity")).toHaveValue("48");
  await expect(page.locator("#gpu-profile-note")).toContainText(
    "Endpoint default: 48 GiB",
  );
  await expect(page.locator("#gpu-profile-note")).toContainText("AMPERE_48");
  await expect(page.locator("#gpu-profile-reset")).toBeHidden();

  // 2. Open #profile-dialog -> #gpu-preset has value "48" (not "custom").
  await page.locator("#profile-open").click();
  await expect(page.locator("#profile-dialog")).toBeVisible();
  await expect(page.locator("#gpu-preset")).toHaveValue("48");
  await page.locator("#profile-dialog [data-close]").click();
  await expect(page.locator("#profile-dialog")).toBeHidden();

  // 3. Override capacity to 24 -> Browser override note, reset visible, localStorage written.
  await page.locator("#gpu-inline-capacity").fill("24");
  await expect(page.locator("#gpu-profile-note")).toContainText(
    "Browser override: 24 GiB",
  );
  await expect(page.locator("#gpu-profile-reset")).toBeVisible();
  const stored24 = await page.evaluate(
    (key) => localStorage.getItem(key),
    profileKey,
  );
  expect(stored24).not.toBeNull();
  expect(JSON.parse(stored24!).gpuGiB).toBe(24);

  // 4. Re-open #profile-dialog -> #gpu-preset has value "24".
  await page.locator("#profile-open").click();
  await expect(page.locator("#profile-dialog")).toBeVisible();
  await expect(page.locator("#gpu-preset")).toHaveValue("24");

  // 5. Click #gpu-dialog-reset -> restores to 48 GiB AMPERE_48 default and clears localStorage.
  await page.locator("#gpu-dialog-reset").click();
  await expect(page.locator("#profile-dialog")).toBeHidden();
  await expect(page.locator("#gpu-inline-capacity")).toHaveValue("48");
  await expect(page.locator("#gpu-profile-note")).toContainText(
    "Endpoint default: 48 GiB",
  );
  await expect(page.locator("#gpu-profile-note")).toContainText("AMPERE_48");
  await expect(page.locator("#gpu-profile-reset")).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate((key) => localStorage.getItem(key), profileKey),
    )
    .toBeNull();

  // 6. Override inline to 32 -> click inline #gpu-profile-reset -> restores to 48 and clears localStorage.
  await page.locator("#gpu-inline-capacity").fill("32");
  await expect(page.locator("#gpu-profile-note")).toContainText(
    "Browser override: 32 GiB",
  );
  await expect(page.locator("#gpu-profile-reset")).toBeVisible();
  const stored32 = await page.evaluate(
    (key) => localStorage.getItem(key),
    profileKey,
  );
  expect(stored32).not.toBeNull();
  expect(JSON.parse(stored32!).gpuGiB).toBe(32);

  await page.locator("#gpu-profile-reset").click();
  await expect(page.locator("#gpu-inline-capacity")).toHaveValue("48");
  await expect(page.locator("#gpu-profile-note")).toContainText(
    "Endpoint default: 48 GiB",
  );
  await expect(page.locator("#gpu-profile-note")).toContainText("AMPERE_48");
  await expect(page.locator("#gpu-profile-reset")).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate((key) => localStorage.getItem(key), profileKey),
    )
    .toBeNull();

  // 7. Expand <details class="memory-details">, then edit #prompt, #width, and #safety-adder -> stays open.
  const memoryDetails = page.locator("details.memory-details");
  await memoryDetails.locator("> summary").click();
  await expect(memoryDetails).toHaveAttribute("open", "");

  await page.locator("#prompt").fill("A sunlit ceramic bowl on linen");
  await expect(memoryDetails).toHaveAttribute("open", "");

  await openTab(page, "generation");
  await page.locator("#width").fill("1280");
  await openTab(page, "vram");
  await expect(memoryDetails).toHaveAttribute("open", "");

  await slide(page, "#safety-adder", 5);
  await expect(page.locator("#safety-output")).toHaveText("+5 GiB");
  await expect(memoryDetails).toHaveAttribute("open", "");

  // 8. Toggle Transparent background ON -> #output-budget mentions PNG/WebP alpha without JPEG fallback.
  await openTab(page, "generation");
  await page.locator("#transparent").check();
  await expect(page.locator("#output-budget")).toContainText("PNG/WebP alpha");
  await expect(page.locator("#output-budget")).toContainText(
    "without falling back to JPEG",
  );

  // 9. Assert zero uncaught pageerrors and zero live RunPod calls.
  expect(pageErrors).toEqual([]);
  expect(runpodCalls).toEqual([]);
});

test("resetting GPU profile clears stale customValidity on #gpu-inline-capacity", async ({
  page,
}) => {
  const endpoint = defaults.models.turbo.endpointId;
  const runpodCalls: string[] = [];

  await page.route("**/config.json", (route) =>
    route.fulfill({
      json: {
        ...defaults,
        endpointId: endpoint,
        serverAuth: true,
        models: {
          base: { ...defaults.models.base, serverAuth: true },
          turbo: { ...defaults.models.turbo, serverAuth: true },
        },
      },
    }),
  );
  await page.route("**/api/runpod/**", (route) => {
    runpodCalls.push(route.request().url());
    return route.abort();
  });

  await page.goto("/");
  await expect(page.locator("#connection-dot")).toHaveClass(/connected/);

  await openTab(page, "vram");
  await page.locator("#gpu-inline-capacity").fill("32");
  await expect(page.locator("#gpu-profile-reset")).toBeVisible();

  await page.locator("#gpu-inline-capacity").fill("0");
  const invalidBeforeReset = await page.evaluate(
    () =>
      document.querySelector<HTMLInputElement>("#gpu-inline-capacity")!.validity
        .valid,
  );
  expect(invalidBeforeReset).toBe(false);

  await page.locator("#gpu-profile-reset").click();
  await expect(page.locator("#gpu-inline-capacity")).toHaveValue("48");

  const validAfterReset = await page.evaluate(
    () =>
      document.querySelector<HTMLInputElement>("#gpu-inline-capacity")!.validity
        .valid,
  );
  expect(validAfterReset).toBe(true);
  expect(runpodCalls).toEqual([]);
});
