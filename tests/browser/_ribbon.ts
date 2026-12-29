import { expect, type Page } from "@playwright/test";

export type RibbonTabName =
  | "generation"
  | "edit"
  | "grid"
  | "vram"
  | "projects"
  | "technicals";

export async function openTab(page: Page, tab: RibbonTabName) {
  const panel = page.locator(`#panel-${tab}`);
  if (!(await panel.isVisible())) {
    await page.locator(`.office-tab[data-tab="${tab}"]`).click();
  }
  await expect(panel).toHaveClass(/\bactive\b/);
  await expect(panel).toBeVisible();
}

export async function selectEditMode(
  page: Page,
  mode: "whole" | "inpaint" | "outpaint",
) {
  await openTab(page, "generation");
  await page.locator("#edit-mode-trigger").click();
  if (mode === "whole") {
    await page.locator('#edit-mode-dropdown [data-mode="edit"]').click();
  } else if (mode === "inpaint") {
    await page.locator('#edit-mode-dropdown [data-mode="inpaint"]').click();
  } else {
    await page.locator("#open-outpaint").click();
  }
}

export async function selectCreateMode(page: Page) {
  await openTab(page, "generation");
  await page.locator('[data-mode="generate"]').click();
}

export async function setPersistence(page: Page, enabled: boolean) {
  await openTab(page, "projects");
  const toggle = page.locator("#persist-browser");
  if ((await toggle.isChecked()) !== enabled) {
    await toggle.click();
  }
}

export async function openJobHistory(page: Page) {
  await openTab(page, "projects");
  await page.locator("#history-open").click();
  await expect(page.locator("#content-dialog")).toBeVisible();
}

export async function saveProjectLocally(page: Page) {
  await openTab(page, "projects");
  await page.locator("#save-project").click();
}

export async function openSavedProjects(page: Page) {
  await openTab(page, "projects");
  await page.locator("#projects-dropdown-trigger").click();
  await page
    .locator("#projects-dropdown-menu .dropdown-item", {
      hasText: "Manage saved projects",
    })
    .click();
  await expect(page.locator("#content-dialog")).toBeVisible();
}

export async function openReferenceOptions(page: Page, index = 0) {
  await page
    .locator("#references .reference-card")
    .nth(index)
    .locator(".ref-more-btn")
    .click();
  await expect(page.locator("#content-dialog")).toBeVisible();
}
