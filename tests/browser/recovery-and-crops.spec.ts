import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { strFromU8, unzipSync } from "fflate";
import { inspectImage } from "../../src/references/images";
import { openSavedProjects, openTab, saveProjectLocally, selectEditMode, setPersistence } from "./_ribbon";

async function configure(page: Page) {
  await page.route("**/config.json", route =>
    route.fulfill({ json: { endpointId: "checkpoint-worker", serverAuth: true } }));
  await page.goto("/");
  await expect(page.locator("#connection-dot")).toHaveClass(/connected/);
}
async function fixture(page: Page, width = 512, height = 512, transparent = false) {
  const base64 = await page.evaluate(({ width, height, transparent }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "tomato";
    ctx.fillRect(0, transparent ? height / 2 : 0, width, height);
    return canvas.toDataURL().split(",")[1];
  }, { width, height, transparent });
  return {
    base64, width, height,
    file: { name: "source.png", mimeType: "image/png", buffer: Buffer.from(base64, "base64") },
  };
}
async function enableStorage(page: Page) {
  await setPersistence(page, true);
  await expect(page.locator("#storage-mode-note")).toContainText("Saved in this browser");
}
async function seriesInputs(page: Page, total: number) {
  await openTab(page, "grid");
  await page.locator("#run-kind").selectOption("series");
  await openTab(page, "generation");
  await page.locator("#series-total").fill(String(total));
  await page.locator("#width").fill("512");
  await page.locator("#height").fill("512");
  await page.locator("#seed").fill("100");
  await page.locator("#prompt").fill("Ceramic vase");
}

test("Create drops offer reference or whole-image edit and match legal source dimensions explicitly", async ({ page }) => {
  await configure(page);
  const source = await fixture(page, 650, 480);
  const drop = async () => page.locator("#empty-state").evaluate(async (target, base64) => {
    const data = new DataTransfer();
    const blob = await (await fetch("data:image/png;base64," + base64)).blob();
    data.items.add(new File([blob], "dropped.png", { type: blob.type }));
    target.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
  }, source.base64);
  await drop();
  await expect(page.locator("[data-mode=generate]")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Use as reference", exact: true }).click();
  await expect(page.locator("#references .reference-card")).toHaveCount(1);
  await drop();
  await page.getByRole("button", { name: "Edit this image", exact: true }).click();
  await expect(page.locator("#intent-edit")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#edit-mode-label")).toHaveText("Edit mode: Whole image");
  await expect(page.locator("[data-mode=edit]")).toHaveClass(/\bactive\b/);
  await expect(page.locator("#whole-source")).toBeVisible();
  await expect(page.locator("#match-source")).toContainText("Match source · 640 × 480 (adjusted)");
  await expect(page.locator("#width")).toHaveValue("1024");
  await page.locator("#match-source").click();
  await expect(page.locator("#width")).toHaveValue("640");
  await expect(page.locator("#height")).toHaveValue("480");
});

test("restores a settled masked draft with its source, reference and run options", async ({ page }) => {
  await configure(page);
  const png = await fixture(page);
  let requests = 0;
  await page.route("**/api/runpod/**", route => { requests++; return route.abort(); });
  await page.locator("#connection-open").click();
  await page.locator("#api-key").fill("unique-fixture-key-draft");
  await page.locator("#connection-form button[type=submit]").click();
  await enableStorage(page);
  await page.locator("#prompt").fill("Keep this named project");
  await saveProjectLocally(page);
  await expect(page.locator("#toast")).toContainText("Project saved in this browser");
  await selectEditMode(page, "inpaint");
  await openTab(page, "edit");
  await page.locator("#source-upload").setInputFiles(png.file);
  const mask = page.locator(".mask-layer");
  await expect(mask).toBeVisible();
  await page.locator("#reference-upload").setInputFiles({ ...png.file, name: "style.png" });
  await expect(page.locator("#references .ref-tag-badge")).toHaveText("<image3>");
  await page.locator("#prompt").fill("Make the painted region match <image3>");
  await page.locator("#mask-feather").fill("8");
  await openTab(page, "grid");
  await page.locator("#run-kind").selectOption("series");
  await openTab(page, "generation");
  await page.locator("#series-total").fill("6");
  await mask.scrollIntoViewIfNeeded();
  const box = (await mask.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 14, box.y + box.height / 2 + 14);
  await page.mouse.up();
  await expect(page.locator("#generate")).toBeEnabled();
  await expect.poll(() => page.evaluate(async () => {
    const path = "/src/storage/indexeddb.ts";
    const { readCheckpoint } = await import(path);
    const saved = (await readCheckpoint("editor-draft"))?.value;
    return [saved?.project.input.prompt, saved?.project.regions?.length,
      saved?.project.references?.length, JSON.stringify(saved)?.includes("unique-fixture-key-draft")];
  })).toEqual(["Make the painted region match <image3>", 1, 1, false]);

  await page.reload();
  await expect(page.locator("#prompt")).toHaveValue("");
  await page.getByRole("button", { name: "Restore draft" }).click();
  await expect(page.locator("#prompt")).toHaveValue("Make the painted region match <image3>");
  await expect(page.locator("#mask-feather")).toHaveValue("8");
  await expect(page.locator("#series-total")).toHaveValue("6");
  await expect(page.locator("#references .reference-card")).toHaveCount(1);
  await expect(page.locator(".guide-card")).toHaveCount(2);
  await page.locator(".guide-card").nth(1).getByRole("button", { name: "Guide", exact: true }).click();
  await expect(page.locator(".guide-inspector")).toBeVisible();
  await page.locator("#content-dialog [data-close]").click();
  await expect(page.locator("#generate")).toBeEnabled();
  await openSavedProjects(page);
  await expect(page.locator("#content-dialog .history-item")).toHaveCount(1);
  await expect(page.locator("#content-dialog .history-item")).toContainText("Keep this named project");
  await page.locator("#content-dialog [data-close]").click();
  await page.reload();
  await page.getByRole("button", { name: "Discard draft" }).click();
  await expect(page.locator("#draft-recovery")).toBeHidden();
  await setPersistence(page, false);
  await page.locator("#prompt").fill("Session only");
  await page.reload();
  await expect(page.locator("#prompt")).toHaveValue("");
  await expect(page.locator("#draft-recovery")).toBeHidden();
  expect(requests).toBe(0);
});

test("reopens 4 + 4 + 2 across reload and follows the accepted job before offering missing images", async ({ page }) => {
  await configure(page);
  await enableStorage(page);
  const png = await fixture(page);
  const posts: { num_images: number; seed: number }[] = [];
  const checks: string[] = [];
  let finishSecond = false;
  await page.route("**/api/runpod/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/run")) {
      posts.push(route.request().postDataJSON().input);
      return route.fulfill({ json: { id: `batch-${posts.length}`, status: "IN_QUEUE" } });
    }
    const id = path.split("/").at(-1)!;
    checks.push(id);
    const index = Number(id.split("-")[1]) - 1;
    if (index === 1 && !finishSecond)
      return route.fulfill({ json: { id, status: "IN_PROGRESS" } });
    const input = posts[index];
    return route.fulfill({ json: { id, status: "COMPLETED", output: {
      images: Array.from({ length: input.num_images }, (_, i) => ({
        seed: input.seed + i, width: png.width, height: png.height, mime_type: "image/png", image_base64: png.base64,
      })),
    } } });
  });
  await seriesInputs(page, 10);
  await page.locator("#generate").click();
  await expect.poll(() => page.evaluate(async () => {
    const path = "/src/generation/series-checkpoint.ts";
    const { savedSeries } = await import(path);
    const [saved] = await savedSeries();
    return saved?.value.cells["image-4"]?.job?.runpodId;
  })).toBe("batch-2");
  expect(posts).toHaveLength(2);
  await page.reload();
  const panel = page.locator("#saved-series");
  await expect(panel).toBeVisible();
  if (!await panel.evaluate((details: HTMLDetailsElement) => details.open))
    await panel.locator("summary").click();
  await panel.getByRole("button", { name: "Reopen series" }).click();
  await expect(page.locator("#run-progress")).toContainText("4 / 10");
  await expect(page.getByRole("button", { name: "Continue missing images" })).toBeDisabled();
  finishSecond = true;
  await page.getByRole("button", { name: "Check accepted job" }).click();
  await expect(page.locator("#run-progress")).toContainText("8 / 10");
  expect(checks).toContain("batch-2");
  expect(posts).toHaveLength(2);
  const dismissed = page.waitForEvent('dialog').then(dialog => dialog.dismiss());
  await page.getByRole("button", { name: "Continue missing images" }).click();
  await dismissed;
  expect(posts).toHaveLength(2);
  page.once("dialog", async dialog => {
    expect(dialog.message()).toContain("1 new RunPod job");
    await dialog.accept();
  });
  await page.getByRole("button", { name: "Continue missing images" }).click();
  await expect(page.locator("#run-progress")).toContainText("completed · 10 / 10");
  expect(posts.map(({ seed, num_images }) => [seed, num_images])).toEqual([[100, 4], [104, 4], [108, 2]]);
});

test("keeps an ambiguous POST blocked in a new tab until the user reconciles it", async ({ page, context }) => {
  await configure(page);
  await enableStorage(page);
  let posts = 0;
  await page.route("**/api/runpod/**", route => {
    if (route.request().url().endsWith("/run")) posts++;
    return route.abort();
  });
  await seriesInputs(page, 5);
  await page.locator("#generate").click();
  await expect(page.locator("#run-progress")).toContainText("submission-uncertain");
  const other = await context.newPage();
  await other.route("**/api/runpod/**", route => {
    if (route.request().url().endsWith("/run")) posts++;
    return route.abort();
  });
  await configure(other);
  await other.locator("#prompt").fill("Even a new prompt remains blocked");
  await expect(other.locator("#generate")).toBeDisabled();
  await other.getByRole("button", { name: "Reopen series" }).click();
  await expect(other.locator("#run-progress")).toContainText("submission-uncertain");
  await expect(other.getByRole("button", { name: "Continue missing images" })).toBeDisabled();
  await other.getByRole("button", { name: "Resolve unconfirmed submission" }).click();
  await other.getByRole("button", { name: "I checked RunPod; skip unconfirmed slots" }).click();
  await expect(other.getByRole("button", { name: "Continue missing images" })).toBeEnabled();
  await expect(other.locator("#run-batches")).toContainText("unconfirmed");
  expect(posts).toBe(1);
});

test("two restored tabs cannot both send the same pending cells, and failure retry is explicit", async ({ page, context }) => {
  await configure(page);
  await enableStorage(page);
  const png = await fixture(page);
  const posts: { seed: number; num_images: number }[] = [];
  await context.route("**/api/runpod/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/run")) {
      posts.push(route.request().postDataJSON().input);
      if (posts.length === 1) return route.fulfill({ status: 400, json: { error: "Rejected test batch" } });
      return route.fulfill({ json: { id: `job-${posts.length}`, status: "IN_QUEUE" } });
    }
    const id = path.split("/").at(-1)!;
    const input = posts[Number(id.split("-")[1]) - 1];
    return route.fulfill({ json: { id, status: "COMPLETED", output: {
      images: Array.from({ length: input.num_images }, (_, i) => ({
        seed: input.seed + i, width: png.width, height: png.height, mime_type: "image/png", image_base64: png.base64,
      })),
    } } });
  });
  await seriesInputs(page, 5);
  await page.locator("#generate").click();
  await expect(page.locator("#run-progress")).toContainText("failed");
  await expect(page.locator("#saved-series")).toBeVisible();
  const other = await context.newPage();
  await configure(other);
  const open = async (target: Page) => {
    const panel = target.locator("#saved-series");
    await expect(panel).toBeVisible();
    if (!await panel.evaluate((details: HTMLDetailsElement) => details.open))
      await panel.locator("summary").click();
    await panel.getByRole("button", { name: "Reopen series" }).click();
  };
  await open(page);
  await open(other);
  await expect(page.locator("#series-continue:visible")).toBeEnabled();
  await expect(other.locator("#series-continue:visible")).toBeEnabled();
  const confirmContinue = async (target: Page) => {
    const confirmation = target.waitForEvent('dialog').then(dialog => dialog.accept());
    await target.locator('#series-continue').click();
    await confirmation;
    return true;
  };
  expect(await confirmContinue(page)).toBe(true);
  await expect(page.locator("#run-progress")).toContainText("stopped · 1 / 5");
  expect(await confirmContinue(other)).toBe(true);
  await expect(other.locator("#run-message")).toContainText("Another tab updated this series");
  expect(posts.map(({ seed, num_images }) => [seed, num_images])).toEqual([[100, 4], [104, 1]]);
  page.once("dialog", async dialog => {
    expect(dialog.message()).toContain("1 new RunPod job(s) for 4 image(s)");
    await dialog.accept();
  });
  await page.getByRole("button", { name: "Retry failed images" }).click();
  await expect(page.locator("#run-progress")).toContainText("completed · 5 / 5");
  expect(posts.map(({ seed, num_images }) => [seed, num_images])).toEqual([[100, 4], [104, 1], [100, 4]]);
});

test("exports multiple focused crops with previews, actual file metadata and explicit JPEG flattening", async ({ page }) => {
  await configure(page);
  const png = await fixture(page, 640, 480, true);
  await page.route("**/api/runpod/**", route => route.fulfill({ json: route.request().url().endsWith("/run")
    ? { id: "export", status: "IN_QUEUE" }
    : { id: "export", status: "COMPLETED", output: { images: [{
      seed: 1, width: png.width, height: png.height, mime_type: "image/png", image_base64: png.base64,
    }] } } }));
  await page.locator("#seed").fill("1");
  await page.locator("#prompt").fill("A transparent sample");
  await page.locator("#generate").click();
  await expect(page.getByRole("button", { name: "Edit this image" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Use as reference" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Download image" })).toBeVisible();
  await page.locator(".result-more > summary").click();
  await page.getByRole("button", { name: "Export crops and sizes" }).click();
  const dialog = page.getByRole("dialog", { name: "Export crops and sizes" });
  const rows = dialog.locator(".crop-variant");
  await expect(dialog.locator(".crop-output:visible")).toHaveCount(3);
  await expect(dialog.locator(".crop-boundary:visible")).toHaveCount(3);
  await dialog.getByRole("group", { name: "Shared crop focus" }).getByLabel("Horizontal").press("Home");
  await rows.nth(1).getByLabel("Override shared focus").check();
  await rows.nth(1).getByRole("group", { name: "This output’s focus" }).getByLabel("Horizontal").press("End");
  await rows.nth(2).getByLabel("Format").selectOption("jpeg");
  const save = dialog.getByRole("button", { name: "Download crop set ZIP" });
  await expect(dialog.getByRole("status")).toContainText("JPEG removes transparency");
  await expect(save).toBeDisabled();
  await dialog.getByLabel("Flatten transparency for JPEG").check();
  await expect(save).toBeEnabled();
  await expect(rows.nth(2)).toContainText("alpha flattened");
  const downloadEvent = page.waitForEvent("download");
  await save.click();
  const download = await downloadEvent;
  const files = unzipSync(new Uint8Array(await readFile((await download.path())!)));
  const manifest = JSON.parse(strFromU8(files["manifest.json"]));
  const expected = [[1024, 1024, "image/png"], [900, 1200, "image/webp"], [480, 320, "image/jpeg"]];
  expect(manifest.images).toHaveLength(expected.length);
  for (const [index, image] of manifest.images.entries()) {
    const file = new Uint8Array(files[image.file]);
    const header = inspectImage(file.buffer);
    expect([header.width, header.height, header.mime]).toEqual(expected[index]);
    expect([image.metadata.width, image.metadata.height, image.metadata.mimeType]).toEqual(expected[index]);
    expect(image.metadata.bytes).toBe(file.byteLength);
  }
  expect(manifest.images[0].metadata.crop.x).toBe(0);
  expect(manifest.images[1].metadata.crop.x).toBe(280);
  expect(manifest.images[2].metadata.alpha).toBe("flattened");
  for (const row of await rows.all()) {
    await row.getByLabel("Width", { exact: true }).fill("4096");
    await row.getByLabel("Height", { exact: true }).fill("4096");
  }
  await expect(dialog.getByRole("status")).toContainText("exceeds 40 million output pixels");
  await expect(save).toBeDisabled();
});
