import { test, expect, type Page } from "@playwright/test";
import { openTab, setPersistence } from "./_ribbon";

async function startStudio(page: Page, endpoint = "timing-endpoint") {
  await page.goto("/");
  await page.locator("#connection-open").click();
  await page.locator("#endpoint-id").fill(endpoint);
  await page.locator("#api-key").fill("fixture-key");
  await page.locator("#connection-form button[type=submit]").click();
  await page.locator("#prompt").fill("A ceramic vase in morning light");
  await page.locator("#width").fill("512");
  await page.locator("#height").fill("512");
  await page.locator("#seed").fill("100");
  await expect(page.locator("#generate")).toBeEnabled();
}

async function makePngBase64(page: Page, width = 512, height = 512): Promise<string> {
  return page.evaluate(
    ({ w, h }) => {
      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d")!;
      ctx.fillStyle = "#336699";
      ctx.fillRect(0, 0, w, h);
      return c.toDataURL("image/png").split(",")[1];
    },
    { w: width, h: height },
  );
}

test("displays RunPod delayTime and executionTime in .generation-timings (P1-5)", async ({ page }) => {
  let png = "";
  await page.route("**/api/runpod/**", async (route) => {
    const url = route.request().url();
    if (url.endsWith("/run")) {
      return route.fulfill({ json: { id: "timing-job", status: "IN_QUEUE" } });
    }
    return route.fulfill({
      json: {
        id: "timing-job",
        status: "COMPLETED",
        delayTime: 4200,
        executionTime: 12800,
        output: {
          images: [
            {
              image_base64: png,
              mime_type: "image/png",
              width: 512,
              height: 512,
              seed: 100,
            },
          ],
        },
      },
    });
  });

  await startStudio(page, "timing-endpoint");
  png = await makePngBase64(page, 512, 512);

  await page.locator("#generate").click();
  await expect(page.locator("#generation-state")).toHaveText("Generation completed");
  await expect(page.locator(".generation-timings")).toBeVisible();
  await expect(page.locator(".generation-timings")).toHaveText("Queue 4.2s · Run 12.8s");
  await expect(page.locator(".result-card")).toBeVisible();
  await expect(page.locator(".result-seed")).toHaveText("Seed 100");
});

test("GenerationActivity keeps submitting elapsed clock monotonic across re-renders and resets on a new cycle (P1-5)", async ({ page }) => {
  await page.route("**/__activity-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><div id="activity-root"></div>',
    }),
  );
  await page.goto("/__activity-fixture");

  const readings = await page.evaluate(async () => {
    const path = "/src/components/generation-activity.ts";
    const { GenerationActivity } = await import(path);
    const root = document.querySelector("#activity-root") as HTMLElement;
    const originalNow = Date.now;
    let now = 1_000_000;
    Date.now = () => now;
    try {
      const activity = new GenerationActivity(root, {
        cancel: () => {},
        resume: () => {},
        finish: () => {},
        pause: () => {},
      });
      const elapsed = () => root.querySelector(".generation-elapsed")?.textContent ?? "";

      // First submission cycle: repeated update(true, ...) calls must not reset started
      activity.update(true, undefined, false, false);
      const t0 = elapsed();

      now += 3500;
      activity.update(true, undefined, false, false);
      const t1 = elapsed();

      now += 3500;
      activity.update(true, undefined, false, false);
      const t2 = elapsed();

      // End submission cycle
      activity.update(false, undefined, false, false);

      // New submission cycle must reset started to the new clock
      now += 20_000;
      activity.update(true, undefined, false, false);
      const cycle2Start = elapsed();

      now += 2000;
      activity.update(true, undefined, false, false);
      const cycle2Later = elapsed();

      // Clean up active interval
      activity.update(false, undefined, false, false);

      return { t0, t1, t2, cycle2Start, cycle2Later };
    } finally {
      Date.now = originalNow;
    }
  });

  expect(readings).toEqual({
    t0: "0s elapsed",
    t1: "3s elapsed",
    t2: "7s elapsed",
    cycle2Start: "0s elapsed",
    cycle2Later: "2s elapsed",
  });
});

test("handles IndexedDB QuotaExceededError on job save with quota usage, history shortcut, and intact in-memory result (P1-4)", async ({ page }) => {
  let png = "";
  await page.route("**/api/runpod/**", async (route) => {
    const url = route.request().url();
    if (url.endsWith("/run")) {
      return route.fulfill({ json: { id: "quota-job", status: "IN_QUEUE" } });
    }
    return route.fulfill({
      json: {
        id: "quota-job",
        status: "COMPLETED",
        output: {
          images: [
            {
              image_base64: png,
              mime_type: "image/png",
              width: 512,
              height: 512,
              seed: 100,
            },
          ],
        },
      },
    });
  });

  await startStudio(page, "quota-endpoint");
  png = await makePngBase64(page, 512, 512);

  // Enable browser storage
  await setPersistence(page, true);
  await expect(page.locator("#storage-mode-note")).toContainText("Saved in this browser");

  // Mock navigator.storage.estimate and force QuotaExceededError when saving the completed job
  await page.evaluate(() => {
    const MB = 1024 * 1024;
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: {
        estimate: async () => ({ usage: 480 * MB, quota: 500 * MB }),
      },
    });

    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: any, ...rest: any[]) {
      if (this.name === "jobs" && value?.status === "COMPLETED") {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      }
      return (originalPut as Function).call(this, value, ...rest);
    };
  });

  await page.locator("#generate").click();

  const activity = page.locator("#generation-activity");
  await expect(activity).toContainText("Browser storage is full");
  await expect(activity).toContainText("480 MB of 500 MB used");

  const retryButton = page.locator("#check-generation");
  await expect(retryButton).toBeVisible();
  await expect(retryButton).toHaveText("Retry saving result");

  const openHistoryButton = page.locator("#activity-open-history");
  await expect(openHistoryButton).toBeVisible();
  await expect(openHistoryButton).toHaveText("Open job history");

  // Completed in-memory image result remains visible and intact
  const card = page.locator(".result-card").first();
  await expect(card).toBeVisible();
  await expect(card.locator(".result-seed")).toHaveText("Seed 100");
  const imgDimensions = await card.locator("img").evaluate((img: HTMLImageElement) => ({
    complete: img.complete,
    naturalWidth: img.naturalWidth,
    naturalHeight: img.naturalHeight,
  }));
  expect(imgDimensions).toEqual({ complete: true, naturalWidth: 512, naturalHeight: 512 });

  // Clicking "Open job history" opens the history dialog
  await openHistoryButton.click();
  await expect(page.locator("#content-dialog")).toBeVisible();
  await expect(page.locator("#content-title")).toHaveText("Job history");
});

test("disk.put('jobs', ...) tolerates corrupt primitive old.input without throwing or spreading string characters", async ({ page }) => {
  await page.route("**/__corrupt-input-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Corrupt input fixture</title>",
    }),
  );
  await page.goto("/__corrupt-input-fixture");

  const outcome = await page.evaluate(async () => {
    const diskPath = "/src/storage/indexeddb.ts";
    const contractPath = "/src/api/contract.ts";
    const disk = await import(diskPath);
    const { DEFAULTS } = await import(contractPath);

    const mutateStoredInputToPrimitive = async (id: string, primitive: unknown) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open("qwen-image-studio");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = database.transaction("jobs", "readwrite");
          const store = tx.objectStore("jobs");
          const getReq = store.get(id);
          getReq.onsuccess = () => {
            const existing = getReq.result;
            existing.input = primitive;
            store.put(existing);
          };
          getReq.onerror = () => reject(getReq.error);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        database.close();
      }
    };

    const readRawStoredJob = async (id: string) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open("qwen-image-studio");
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        return await new Promise<any>((resolve, reject) => {
          const tx = database.transaction("jobs", "readonly");
          const req = tx.objectStore("jobs").get(id);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      } finally {
        database.close();
      }
    };

    const id = "ep:corrupt-job";
    await disk.put("jobs", {
      id,
      runpodId: "corrupt-job",
      endpoint: "ep",
      created: Date.now(),
      status: "IN_QUEUE",
      metadataKnown: true,
      input: { ...DEFAULTS, prompt: "Initial prompt" },
    });

    // Case 1: old.input is mutated to primitive "corrupt", incoming has valid input
    await mutateStoredInputToPrimitive(id, "corrupt");
    const putValid = await disk.put("jobs", {
      id,
      runpodId: "corrupt-job",
      endpoint: "ep",
      created: Date.now(),
      status: "COMPLETED",
      metadataKnown: true,
      input: { ...DEFAULTS, prompt: "Recovered prompt" },
    });
    const afterValid = await disk.get("jobs", id);

    // Case 2: both old.input and incoming.input are primitive "corrupt".
    // Neither put()'s previous-snapshot builder nor storeJob() may throw or
    // spread string characters ("0": "c", "1": "o", ...) into an object.
    await mutateStoredInputToPrimitive(id, "corrupt");
    const putPrimitive = await disk.put("jobs", {
      id,
      runpodId: "corrupt-job",
      endpoint: "ep",
      created: Date.now(),
      status: "COMPLETED",
      metadataKnown: false,
      input: "corrupt",
    });
    const rawAfterPrimitive = await readRawStoredJob(id);

    return {
      putValid,
      afterValidPrompt: afterValid?.input?.prompt,
      afterValidHasZeroKey: afterValid?.input && typeof afterValid.input === "object" && "0" in afterValid.input,
      putPrimitive,
      rawPrimitiveInput: rawAfterPrimitive?.input,
      rawPrimitiveInputType: typeof rawAfterPrimitive?.input,
    };
  });

  expect(outcome.putValid).toBe(true);
  expect(outcome.afterValidPrompt).toBe("Recovered prompt");
  expect(outcome.afterValidHasZeroKey).toBe(false);
  expect(outcome.putPrimitive).toBe(true);
  expect(outcome.rawPrimitiveInputType).toBe("string");
  expect(outcome.rawPrimitiveInput).toBe("corrupt");
});

test("Retry saving result re-attempts IndexedDB write, keeps error while still full, and persists job across reload once space is freed (BUG-1)", async ({ page }) => {
  let png = "";
  await page.route("**/api/runpod/**", async (route) => {
    const url = route.request().url();
    if (url.endsWith("/run")) {
      return route.fulfill({ json: { id: "retry-quota-job", status: "IN_QUEUE" } });
    }
    return route.fulfill({
      json: {
        id: "retry-quota-job",
        status: "COMPLETED",
        output: {
          images: [
            {
              image_base64: png,
              mime_type: "image/png",
              width: 512,
              height: 512,
              seed: 100,
            },
          ],
        },
      },
    });
  });

  await startStudio(page, "retry-quota-endpoint");
  png = await makePngBase64(page, 512, 512);

  await setPersistence(page, true);
  await expect(page.locator("#storage-mode-note")).toContainText("Saved in this browser");

  // Mock navigator.storage.estimate and controllable QuotaExceededError on completed job puts
  await page.evaluate(() => {
    const MB = 1024 * 1024;
    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: {
        estimate: async () => ({ usage: 480 * MB, quota: 500 * MB }),
      },
    });

    const w = window as unknown as {
      __failCompletedJobPut: boolean;
      __completedJobPutAttempts: number;
    };
    w.__failCompletedJobPut = true;
    w.__completedJobPutAttempts = 0;

    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: any, ...rest: any[]) {
      if (this.name === "jobs" && value?.status === "COMPLETED") {
        w.__completedJobPutAttempts += 1;
        if (w.__failCompletedJobPut) {
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        }
      }
      return (originalPut as Function).call(this, value, ...rest);
    };
  });

  await page.locator("#generate").click();

  const activity = page.locator("#generation-activity");
  const retryButton = page.locator("#check-generation");
  const openHistoryButton = page.locator("#activity-open-history");

  await expect(activity).toContainText("Browser storage is full");
  await expect(activity).toContainText("480 MB of 500 MB used");
  await expect(retryButton).toBeVisible();
  await expect(retryButton).toHaveText("Retry saving result");
  await expect(openHistoryButton).toBeVisible();
  await expect(openHistoryButton).toHaveText("Open job history");

  // Step A (still full): clicking "Retry saving result" must actually attempt put,
  // keep the quota error and action buttons visible, and NOT falsely clear the job.
  const attemptsBeforeStepA = await page.evaluate(
    () => (window as unknown as { __completedJobPutAttempts: number }).__completedJobPutAttempts,
  );
  await retryButton.click();

  await expect.poll(
    () => page.evaluate(() => (window as unknown as { __completedJobPutAttempts: number }).__completedJobPutAttempts),
  ).toBeGreaterThan(attemptsBeforeStepA);

  await expect(activity).toContainText("Browser storage is full");
  await expect(activity).toContainText("480 MB of 500 MB used");
  await expect(retryButton).toBeVisible();
  await expect(retryButton).toHaveText("Retry saving result");
  await expect(openHistoryButton).toBeVisible();
  await expect(openHistoryButton).toHaveText("Open job history");
  await expect(page.locator(".result-card").first()).toBeVisible();

  // Step B (space freed): lift the QuotaExceededError mock and click "Retry saving result" again.
  const attemptsBeforeStepB = await page.evaluate(() => {
    const w = window as unknown as {
      __failCompletedJobPut: boolean;
      __completedJobPutAttempts: number;
    };
    w.__failCompletedJobPut = false;
    return w.__completedJobPutAttempts;
  });

  await retryButton.click();

  await expect.poll(
    () => page.evaluate(() => (window as unknown as { __completedJobPutAttempts: number }).__completedJobPutAttempts),
  ).toBeGreaterThan(attemptsBeforeStepB);

  await expect(openHistoryButton).toBeHidden();
  await expect(activity).not.toContainText("Browser storage is full");

  // Reload the page and verify the completed job and its image persisted in IndexedDB and #image-history
  await page.reload();

  const { storedJob, storedFrames } = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("qwen-image-studio");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    try {
      const key = "retry-quota-endpoint:retry-quota-job";
      const tx = db.transaction(["jobs", "job-frames"], "readonly");
      const [storedJob, storedFrames] = await Promise.all([
        new Promise<any>((resolve, reject) => {
          const req = tx.objectStore("jobs").get(key);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        }),
        new Promise<any>((resolve, reject) => {
          const req = tx.objectStore("job-frames").get(key);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        }),
      ]);
      return { storedJob, storedFrames };
    } finally {
      db.close();
    }
  });

  expect(storedJob).toBeTruthy();
  expect(storedJob.status).toBe("COMPLETED");
  expect(storedJob.storageError).toBeFalsy();
  expect(Array.isArray(storedFrames)).toBe(true);
  expect(storedFrames).toHaveLength(1);
  expect(storedFrames[0].width).toBe(512);
  expect(storedFrames[0].height).toBe(512);

  await openTab(page, "projects");
  const imageHistory = page.locator("#image-history");
  await expect(imageHistory).toBeVisible();
  const historyCard = imageHistory.locator(".image-history-card").first();
  const historyImg = historyCard.locator("img");
  await expect(historyImg).toBeVisible();
  await expect.poll(() =>
    historyImg.evaluate((img: HTMLImageElement) => ({
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
    })),
  ).toEqual({ complete: true, naturalWidth: 96, naturalHeight: 96 });

  // Clicking the history card restores the full 512×512 image into the results view
  await historyCard.click();
  const restoredImg = page.locator(".result-card img").first();
  await expect(restoredImg).toBeVisible();
  await expect.poll(() =>
    restoredImg.evaluate((img: HTMLImageElement) => ({
      complete: img.complete,
      naturalWidth: img.naturalWidth,
      naturalHeight: img.naturalHeight,
    })),
  ).toEqual({ complete: true, naturalWidth: 512, naturalHeight: 512 });
});

test("DraftRecovery suppresses stale delayed quota toast when persistence is disabled before estimate resolves (BUG-2)", async ({ page }) => {
  await startStudio(page, "draft-quota-disable-endpoint");

  await setPersistence(page, true);
  await expect(page.locator("#storage-mode-note")).toContainText("Saved in this browser");

  await page.evaluate(() => {
    const MB = 1024 * 1024;
    const w = window as unknown as {
      __estimateCalls: number;
      __estimateResolved: number;
      __releaseEstimate?: () => void;
      __observedToastsAfterDisable: string[];
    };
    w.__estimateCalls = 0;
    w.__estimateResolved = 0;
    w.__observedToastsAfterDisable = [];

    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: {
        estimate: async () => {
          w.__estimateCalls += 1;
          await new Promise<void>((resolve) => {
            w.__releaseEstimate = resolve;
          });
          w.__estimateResolved += 1;
          return { usage: 480 * MB, quota: 500 * MB };
        },
      },
    });

    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: any, ...rest: any[]) {
      if (this.name === "checkpoints") {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      }
      return (originalPut as Function).call(this, value, ...rest);
    };
  });

  // Trigger a draft save that fails with QuotaExceededError while estimate() is in flight
  await page.locator("#prompt").fill("A ceramic vase in morning light — draft quota test");

  await expect.poll(
    () => page.evaluate(() => (window as unknown as { __estimateCalls: number }).__estimateCalls),
  ).toBeGreaterThanOrEqual(1);

  await expect(page.locator("#draft-recovery")).toBeVisible();
  await expect(page.locator("#draft-recovery")).toContainText("Browser storage is full");

  // Confirm estimate() has NOT resolved yet, then disable browser storage
  expect(await page.evaluate(() => (window as unknown as { __estimateResolved: number }).__estimateResolved)).toBe(0);
  await setPersistence(page, false);
  await expect(page.locator("#draft-recovery")).toBeHidden();

  // Observe any toasts fired after disabling persistence, then resolve the delayed estimate()
  await page.evaluate(() => {
    const w = window as unknown as {
      __observedToastsAfterDisable: string[];
      __releaseEstimate?: () => void;
    };
    const toastEl = document.querySelector("#toast") as HTMLElement;
    const observer = new MutationObserver(() => {
      if (toastEl.classList.contains("visible") && toastEl.textContent) {
        w.__observedToastsAfterDisable.push(toastEl.textContent);
      }
    });
    observer.observe(toastEl, { attributes: true, childList: true, characterData: true, subtree: true });
    setTimeout(() => w.__releaseEstimate?.(), 250);
  });

  // Wait >300ms so the delayed estimate() resolves
  await page.waitForTimeout(350);

  const result = await page.evaluate(() => {
    const w = window as unknown as {
      __estimateResolved: number;
      __observedToastsAfterDisable: string[];
    };
    const toastEl = document.querySelector("#toast") as HTMLElement;
    return {
      estimateResolved: w.__estimateResolved,
      observedToasts: w.__observedToastsAfterDisable,
      currentToastText: toastEl?.classList.contains("visible") ? toastEl.textContent ?? "" : "",
    };
  });

  expect(result.estimateResolved).toBeGreaterThanOrEqual(1);
  expect(result.observedToasts.some((msg) => msg.includes("Browser storage is full"))).toBe(false);
  expect(result.currentToastText).not.toContain("Browser storage is full");
  await expect(page.locator("#draft-recovery")).toBeHidden();
});

test("DraftRecovery does not overwrite a newer non-quota failure banner or fire stale quota toast when an earlier delayed estimate resolves (BUG-2)", async ({ page }) => {
  await startStudio(page, "draft-quota-supersede-endpoint");

  await setPersistence(page, true);
  await expect(page.locator("#storage-mode-note")).toContainText("Saved in this browser");

  await page.evaluate(() => {
    const MB = 1024 * 1024;
    const w = window as unknown as {
      __estimateCalls: number;
      __estimateResolved: number;
      __checkpointErrorMode: "quota" | "generic";
      __genericErrorThrown: boolean;
      __observedToastsAfterGeneric: string[];
    };
    w.__estimateCalls = 0;
    w.__estimateResolved = 0;
    w.__checkpointErrorMode = "quota";
    w.__genericErrorThrown = false;
    w.__observedToastsAfterGeneric = [];

    const toastEl = document.querySelector("#toast") as HTMLElement;
    const observer = new MutationObserver(() => {
      if (w.__genericErrorThrown && toastEl.classList.contains("visible") && toastEl.textContent) {
        w.__observedToastsAfterGeneric.push(toastEl.textContent);
      }
    });
    observer.observe(toastEl, { attributes: true, childList: true, characterData: true, subtree: true });

    Object.defineProperty(navigator, "storage", {
      configurable: true,
      value: {
        estimate: async () => {
          w.__estimateCalls += 1;
          // Immediately trigger a second edit whose 400ms debounce fails with a non-quota error
          // BEFORE this estimate (470ms, within estimateStorageUsage's 500ms race) resolves.
          w.__checkpointErrorMode = "generic";
          setTimeout(() => {
            const promptEl = document.querySelector("#prompt") as HTMLTextAreaElement;
            promptEl.value = "Draft two — triggers non-quota error";
            promptEl.dispatchEvent(new Event("input", { bubbles: true }));
          }, 0);
          await new Promise((resolve) => setTimeout(resolve, 470));
          w.__estimateResolved += 1;
          return { usage: 480 * MB, quota: 500 * MB };
        },
      },
    });

    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: any, ...rest: any[]) {
      if (this.name === "checkpoints") {
        if (w.__checkpointErrorMode === "quota") {
          throw new DOMException("Quota exceeded", "QuotaExceededError");
        }
        w.__genericErrorThrown = true;
        throw new Error("IndexedDB temporarily unavailable");
      }
      return (originalPut as Function).call(this, value, ...rest);
    };
  });

  // 1st failure: QuotaExceededError -> estimate() starts -> 2nd failure (non-quota) at ~400ms -> 1st estimate resolves at ~470ms
  await page.locator("#prompt").fill("Draft one — triggers quota error");

  await expect.poll(
    () => page.evaluate(() => (window as unknown as { __estimateResolved: number }).__estimateResolved),
  ).toBeGreaterThanOrEqual(1);
  await page.waitForTimeout(100);

  expect(await page.evaluate(() => (window as unknown as { __genericErrorThrown: boolean }).__genericErrorThrown)).toBe(true);

  const banner = page.locator("#draft-recovery");
  // Banner must show the newer non-quota failure and NOT be overwritten with the stale quota error / "Open job history"
  await expect(banner).toContainText("The draft could not be saved");
  await expect(banner).not.toContainText("Browser storage is full");
  await expect(banner.getByRole("button", { name: "Open job history" })).toHaveCount(0);

  // And NO stale "Browser storage is full" toast may fire after the newer non-quota failure
  const observedToasts = await page.evaluate(
    () => (window as unknown as { __observedToastsAfterGeneric: string[] }).__observedToastsAfterGeneric,
  );
  expect(observedToasts.some((msg) => msg.includes("Browser storage is full"))).toBe(false);
});
