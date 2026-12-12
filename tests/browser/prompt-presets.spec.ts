import { expect, test } from "@playwright/test";

test.describe("Ready-to-use prompt presets", () => {
  test("opens and closes the presets dialog", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt-presets-open").click();

    const dialog = page.locator("#content-dialog");
    await expect(dialog).toBeVisible();
    await expect(page.locator("#content-title")).toHaveText(
      "Ready-to-use prompts",
    );
    await expect(page.locator("#preset-count")).toHaveText("24 / 24");
    await expect(page.locator(".preset-card")).toHaveCount(24);

    await dialog.locator("[data-close]").click();
    await expect(dialog).toBeHidden();
  });

  test("filters presets by category tabs and search query", async ({ page }) => {
    await page.goto("/");
    await page.locator("#prompt-presets-open").click();

    await page.locator('[role="tab"][data-preset-category="transparent"]').click();
    await expect(page.locator("#preset-count")).toHaveText("4 / 24");
    await expect(page.locator(".preset-card")).toHaveCount(4);

    await page.locator("#preset-search").fill("sticker");
    await expect(page.locator("#preset-count")).toHaveText("1 / 24");
    await expect(page.locator('.preset-card[data-preset-id="transparent-sticker"]')).toBeVisible();

    await page.locator("#preset-search").fill("no-match-xyz");
    await expect(page.locator("#preset-count")).toHaveText("0 / 24");
    await expect(page.locator(".preset-empty")).toBeVisible();
  });

  test("Use replaces prompt and auto-selects first [placeholder]", async ({ page }) => {
    await page.goto("/");
    const prompt = page.locator("#prompt");
    await prompt.fill("Existing draft text");

    await page.locator("#prompt-presets-open").click();
    await page.locator('[data-preset-use="golden-hour-relight"]').click();

    await expect(page.locator("#content-dialog")).toBeHidden();
    await expect(prompt).toHaveValue(/Modify the lighting on \[subject\] in image 1/);
    await expect(prompt).not.toHaveValue(/Existing draft text/);

    const selection = await prompt.evaluate((el: HTMLTextAreaElement) => ({
      active: document.activeElement === el,
      selected: el.value.slice(el.selectionStart, el.selectionEnd),
    }));
    expect(selection.active).toBe(true);
    expect(selection.selected).toBe("[subject]");
  });

  test("Append keeps existing prompt and selects appended [placeholder]", async ({ page }) => {
    await page.goto("/");
    const prompt = page.locator("#prompt");
    await prompt.fill("Keep studio framing.");

    await page.locator("#prompt-presets-open").click();
    await page.locator('[data-preset-append="object-swap"]').click();

    await expect(page.locator("#content-dialog")).toBeHidden();
    await expect(prompt).toHaveValue(
      /^Keep studio framing\.\n\nReplace the \[old object\]/,
    );

    const selected = await prompt.evaluate((el: HTMLTextAreaElement) =>
      el.value.slice(el.selectionStart, el.selectionEnd),
    );
    expect(selected).toBe("[old object]");
  });

  test("applying a transparent RGBA preset enables #transparent toggle", async ({ page }) => {
    await page.goto("/");
    const transparentToggle = page.locator("#transparent");
    await expect(transparentToggle).not.toBeChecked();

    await page.locator("#prompt-presets-open").click();
    await page.locator('[role="tab"][data-preset-category="transparent"]').click();
    await page.locator('[data-preset-use="transparent-sticker"]').click();

    await expect(page.locator("#content-dialog")).toBeHidden();
    await expect(transparentToggle).toBeChecked();
    await expect(page.locator("#toast")).toContainText("Transparent");
  });
});
