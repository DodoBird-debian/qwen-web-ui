// Recovery regressions run through npm run test:browser with isolated browser contexts.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, expect } from "@playwright/test";

const endpoint = "ui-audit";
let origin, pictures;

async function makePictures(browser) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(async () => {
      const images = [];
      for (let i = 0; i < 3; i++) {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 512;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#849ac7";
        ctx.fillRect(0, 0, 512, 512);
        ctx.fillStyle = "#be653e";
        for (let j = 0; j < 9 * i; j++) ctx.fillRect(j * 19, j * 17, 13, 21);
        const blob = await new Promise(resolveBlob => canvas.toBlob(resolveBlob, "image/png"));
        const bitmap = await createImageBitmap(blob);
        if (bitmap.width !== 512 || bitmap.height !== 512) throw new Error("Invalid fixture");
        bitmap.close();
        images.push({ base64: canvas.toDataURL("image/png").split(",")[1], size: blob.size });
      }
      return images;
    });
  } finally { await page.close(); }
}

function complete(id, seeds) {
  return { id, status: "COMPLETED", output: { images: seeds.map(seed => ({
    seed, width: 512, height: 512, mime_type: "image/png",
    image_base64: pictures[Math.abs(Number(seed) - 42) % pictures.length].base64,
  })) } };
}

// One isolated browser profile per scenario. Unknown paths or off-origin requests
// cannot reach a provider. The fixture retains the original result for each ID.
async function recoveryFixture(context) {
  const fixtureState = { context, jobs: new Map(), posts: [], polls: [], confirmations: [], unexpectedDialogs: [], historyLimit: 12 };
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname === "/config.json")
      return route.fulfill({ json: { endpointId: endpoint, serverAuth: true, historyLimit: fixtureState.historyLimit } });
    if (!url.pathname.startsWith("/api/")) return route.continue();
    const [, , api, ep, op, id] = url.pathname.split("/");
    if (api !== "runpod" || ep !== endpoint) return route.fulfill({ status: 404, body: "" });
    if (op === "run" && request.method() === "POST") {
      const { input } = request.postDataJSON();
      const seeds = Array.from({ length: input.num_images }, (_, i) => Number(input.seed) + i);
      const jobId = "job-" + (fixtureState.posts.length + 1);
      fixtureState.posts.push(seeds);
      fixtureState.jobs.set(jobId, complete(jobId, seeds));
      if (fixtureState.onSubmit) return fixtureState.onSubmit(route, jobId);
      return route.fulfill({ json: { id: jobId, status: "IN_QUEUE" } });
    }
    if (op === "status" && request.method() === "GET") {
      fixtureState.polls.push(id);
      if (fixtureState.onStatus) return fixtureState.onStatus(route, id, request.frame().page());
      return serveJob(fixtureState, route, id);
    }
    return route.fulfill({ status: 404, body: "" });
  });
  return fixtureState;
}

function serveJob(fixtureState, route, id) {
  const job = fixtureState.jobs.get(id);
  return job ? route.fulfill({ json: job }) : route.fulfill({ status: 404, json: { error: "Unknown fixture ID" } });
}
function loseFirstReply(route, id) {
  return id === "job-1" ? route.abort("connectionreset") : route.fulfill({ json: { id, status: "IN_QUEUE" } });
}
async function openPage(fixtureState, init) {
  const page = await fixtureState.context.newPage();
  page.setDefaultTimeout(8000);
  page.on("dialog", async dialog => {
    if (dialog.type() === "beforeunload") return dialog.accept();
    if (dialog.type() === "confirm" && fixtureState.expectedConfirmation && dialog.message().startsWith(fixtureState.expectedConfirmation)) {
      fixtureState.confirmations.push(dialog.message());
      fixtureState.expectedConfirmation = undefined;
      return dialog.accept();
    }
    fixtureState.unexpectedDialogs.push(dialog.message());
    await dialog.dismiss();
  });
  if (init) await page.addInitScript(init);
  await page.goto(origin);
  await expect(page.locator("#connection-dot")).toHaveClass(/connected/);
  return page;
}
async function openTab(page, tab) {
  const panel = page.locator(`#panel-${tab}`);
  if (!(await panel.isVisible())) {
    await page.locator(`.office-tab[data-tab="${tab}"]`).click();
  }
  await expect(panel).toHaveClass(/\bactive\b/);
  await expect(panel).toBeVisible();
}
async function persist(page) {
  await openTab(page, "projects");
  await page.locator("#persist-browser").check();
  await expect(page.locator("#storage-mode-note")).toContainText("Saved in this browser");
}
async function configureRun(page, { count = 1, batch, seed = 42 } = {}) {
  await openTab(page, "grid");
  await page.locator("#run-kind").selectOption(batch ? "series" : "single");
  await openTab(page, "generation");
  if (batch) {
    await page.locator("#series-total").fill(String(count));
    await page.locator("#series-batch").selectOption(String(batch));
  } else await page.locator("#image-count").selectOption(String(count));
  await page.locator("#width").fill("512");
  await page.locator("#height").fill("512");
  await page.locator("#seed").fill(String(seed));
  await page.locator("#prompt").fill("A ceramic cup");
}
async function generate(page) {
  await expect(page.locator("#generate")).toBeEnabled();
  await page.locator("#generate").click();
}
async function confirmSeriesAction(fixtureState, page, selector, expectedText) {
  const before = fixtureState.confirmations.length;
  fixtureState.expectedConfirmation = expectedText + " will create 1 new RunPod job";
  try {
    await page.locator(selector).click();
    assert.equal(fixtureState.confirmations.length, before + 1, "Expected a new-job confirmation");
  } finally { fixtureState.expectedConfirmation = undefined; }
}
async function manualResume(page, id) {
  await openTab(page, "projects");
  await page.locator("#history-open").click();
  await expect(page.locator("#content-dialog")).toBeVisible();
  await page.locator("#manual-job-id").fill(id);
  await page.locator(".resume-manual").getByRole("button", { name: "Resume polling" }).click();
  await expect(page.locator("#content-dialog")).toBeHidden();
}
async function diskJob(page, id) {
  const stored = await page.evaluate(async key => {
    const disk = await import("/src/storage/indexeddb.ts");
    const job = await disk.get("jobs", key);
    if (!job) return null;
    const frames = [];
    for (const { seed, blob } of job.results ?? []) {
      const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
      const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
      frames.push({ seed, sha256 });
    }
    return { status: job.status, frames };
  }, endpoint + ":" + id);
  if (!stored) return null;
  for (const frame of stored.frames) {
    const expected = pictures[Math.abs(Number(frame.seed) - 42) % pictures.length].sha256;
    assert.equal(frame.sha256, expected, "Stored PNG differs from fixture for seed " + frame.seed);
  }
  return { status: stored.status, seeds: stored.frames.map(frame => frame.seed) };
}
async function diskSeeds(page, id) { return (await diskJob(page, id))?.seeds ?? []; }
async function checkpoint(page) {
  return page.evaluate(async () => {
    const { savedSeries } = await import("/src/generation/series-checkpoint.ts");
    const [state] = await savedSeries();
    return Object.values(state?.value.cells ?? {}).map(cell => ({ status: cell.status, job: cell.job?.runpodId }));
  });
}
async function seed43DecodeError(page) {
  await page.evaluate(size => {
    const native = window.createImageBitmap.bind(window);
    window.auditDecoderRejections = 0;
    window.createImageBitmap = async (...args) => {
      const [blob] = args;
      if (window.auditDecoderRejections === 0 && blob instanceof Blob && blob.type === "image/png" && blob.size === size) {
        window.auditDecoderRejections++;
        throw new DOMException("One-time local decode failure", "InvalidStateError");
      }
      return native(...args);
    };
  }, pictures[1].size);
}
async function persistentDecodeFailure(fixtureState) {
  const page = await openPage(fixtureState);
  await persist(page);
  await page.evaluate(() => {
    window.createImageBitmap = async () => { throw new DOMException("Persistent decode failure", "InvalidStateError"); };
  });
  await configureRun(page, { count: 2, batch: 2 });
  await generate(page);
  await expect(page.locator("#run-progress")).toContainText("stopped · 0 / 2");
  await expect(page.getByRole('button', { name: 'Retry image recovery' }).first()).toBeEnabled();
  await page.getByRole('button', { name: 'Retry image recovery' }).first().click();
  await expect(page.getByRole('button', { name: 'Retry image recovery' }).first()).not.toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('#job-status')).toContainText('Persistent decode failure');
  assert.deepEqual(fixtureState.posts, [[42, 43]]);
  assert.deepEqual(fixtureState.polls, ["job-1"]);
  return { posts: fixtureState.posts, polls: fixtureState.polls };
}

async function allDecodesRecover(fixtureState) {
  const page = await openPage(fixtureState);
  await persist(page);
  await page.evaluate(() => {
    const decode = window.createImageBitmap.bind(window);
    let failures = 0;
    window.createImageBitmap = async (...args) => {
      if (failures++ < 2) throw new DOMException("Temporary decode failure", "InvalidStateError");
      return decode(...args);
    };
  });
  await configureRun(page, { count: 2, batch: 2 });
  await generate(page);
  await expect(page.locator("#run-progress")).toContainText("stopped · 0 / 2");
  await page.getByRole('button', { name: 'Retry image recovery' }).first().click();
  await expect(page.locator("#run-progress")).toContainText("completed · 2 / 2");
  assert.deepEqual(fixtureState.posts, [[42, 43]]);
  assert.deepEqual(fixtureState.polls, ["job-1"]);
  return { posts: fixtureState.posts, polls: fixtureState.polls };
}

async function cachedDecodeAfterExpiry(fixtureState) {
  const page = await openPage(fixtureState);
  await persist(page);
  await seed43DecodeError(page);
  await configureRun(page, { count: 2 });
  await generate(page);
  await expect.poll(() => diskSeeds(page, "job-1")).toEqual(["42"]);
  await expect.poll(() => page.evaluate(async () => {
    const disk = await import("/src/storage/indexeddb.ts");
    return (await disk.get("jobs", "ui-audit:job-1"))?.pendingResults?.length;
  })).toBe(1);
  fixtureState.onStatus = route => route.fulfill({ status: 404, body: "expired" });
  await page.close();
  const fresh = await openPage(fixtureState);
  await manualResume(fresh, "job-1");
  await expect.poll(() => diskSeeds(fresh, "job-1")).toEqual(["42", "43"]);
  assert.deepEqual(fixtureState.posts, [[42, 43]]);
  assert.deepEqual(fixtureState.polls, ["job-1"]);
  return { posts: fixtureState.posts, polls: fixtureState.polls, seeds: await diskSeeds(fresh, "job-1") };
}

async function partialResume(fixtureState) {
 const page=await openPage(fixtureState); await persist(page); await seed43DecodeError(page);
 await configureRun(page,{count:2,batch:2}); await generate(page);
 await expect(page.locator("#run-progress")).toContainText("stopped · 1 / 2");
 await manualResume(page,"job-1"); await expect.poll(()=>diskSeeds(page,"job-1")).toEqual(["42","43"]);
 assert.deepEqual(fixtureState.posts,[[42,43]]); assert.deepEqual(fixtureState.polls,["job-1"]); return {posts:fixtureState.posts,polls:fixtureState.polls};
}

async function concurrentSave(fixtureState) {
  const a = await openPage(fixtureState);
  await persist(a);
  const b = await openPage(fixtureState);
  await persist(b);
  await seed43DecodeError(b);
  let releaseA, releaseB;
  const holdA = new Promise(resolveGate => { releaseA = resolveGate; });
  const holdB = new Promise(resolveGate => { releaseB = resolveGate; });
  fixtureState.onStatus = async (route, id, page) => {
    await (page === a ? holdA : holdB);
    await serveJob(fixtureState, route, id);
  };
  try {
    await configureRun(a, { count: 2 });
    await generate(a);
    await expect.poll(() => fixtureState.polls.length).toBe(1);
    await manualResume(b, "job-1");
    await expect.poll(() => fixtureState.polls.length).toBe(2);
    releaseA();
    await expect.poll(() => diskSeeds(a, "job-1")).toEqual(["42", "43"]);
    const firstWrite = await diskSeeds(a, "job-1");
    releaseB();
    await expect.poll(() => diskSeeds(b, "job-1")).toEqual(["42", "43"]);
    assert.equal(await b.evaluate(() => window.auditDecoderRejections), 1);
    await a.close();
    await b.close();
    const cold = await openPage(fixtureState);
    const afterClosingBoth = await diskSeeds(cold, "job-1");
    assert.deepEqual(afterClosingBoth, ["42", "43"]);
    assert.deepEqual(fixtureState.posts, [[42, 43]]);
    return { firstDurableWrite: firstWrite, durableAfterClosingBothTabs: afterClosingBoth,
      submittedSeedGroups: fixtureState.posts, statusGets: fixtureState.polls };
  } finally { releaseA(); releaseB(); }
}

async function disjointPartialSaves(fixtureState) {
  const page = await openPage(fixtureState);
  await persist(page);
  await configureRun(page, { count: 2 });
  await generate(page);
  await expect.poll(() => diskSeeds(page, "job-1")).toEqual(["42", "43"]);
  const alternateIds = await page.evaluate(async () => {
    const disk = await import("/src/storage/indexeddb.ts");
    const job = await disk.get("jobs", "ui-audit:job-1");
    const alternates = ["forward", "reverse"];
    for (const name of alternates) {
      const frames = name === "forward" ? job.results : [...job.results].reverse();
      for (const frame of frames) {
        await disk.put("jobs", { ...job, id: "ui-audit:" + name, runpodId: name, results: [frame] });
      }
    }
    return alternates;
  });
  await page.close();
  const fresh = await openPage(fixtureState);
  const seeds = await Promise.all(alternateIds.map(id => diskSeeds(fresh, id)));
  assert.deepEqual(seeds, [["42", "43"], ["43", "42"]]);
  assert.deepEqual(fixtureState.posts, [[42, 43]]);
  return { storedSeedsByWriteOrder: seeds };
}

async function staleTrim(fixtureState) {
  fixtureState.historyLimit = 1;
  const a = await openPage(fixtureState);
  await persist(a);
  let timedOut = true;
  fixtureState.onStatus = (route, id) => id === "job-1" && timedOut
    ? route.fulfill({ json: { id, status: "TIMED_OUT" } }) : serveJob(fixtureState, route, id);
  await configureRun(a);
  await generate(a);
  await expect.poll(() => diskJob(a, "job-1")).toEqual({ status: "TIMED_OUT", seeds: [] });
  timedOut = false; // Model a retry at the provider under the same job ID.
  const b = await openPage(fixtureState);
  await persist(b);
  await manualResume(b, "job-1");
  await expect.poll(() => diskSeeds(b, "job-1")).toEqual(["42"]);
  const recovered = await diskJob(b, "job-1");
  await b.close();
  await configureRun(a, { seed: 80 });
  await generate(a);
  await expect.poll(() => diskSeeds(a, "job-2")).toEqual(["80"]);
  await expect.poll(() => diskSeeds(a, "job-1")).toEqual(["42"]);
  await a.close();
  const cold = await openPage(fixtureState);
  const remaining = await diskJob(cold, "job-2");
  const lost = await diskJob(cold, "job-1");
  assert.deepEqual(lost.seeds, ["42"]);
  assert.deepEqual(remaining.seeds, ["80"]);
  assert.deepEqual(fixtureState.posts, [[42], [80]]);
  return { historyLimit: 1, recoveredBeforeTrim: recovered, originalAfterTrim: lost, newerJob: remaining,
    submittedSeedGroups: fixtureState.posts, statusGets: fixtureState.polls };
}

async function quotaSeries(fixtureState) {
  const page = await openPage(fixtureState, () => {
    const originalPut = IDBObjectStore.prototype.put;
    window.auditFrameWriteFailures = 0;
    IDBObjectStore.prototype.put = function (value, ...rest) {
      if (this.name === "job-frames" && value?.length && !window.auditFrameWriteFailures) {
        window.auditFrameWriteFailures++;
        throw new DOMException("Image storage quota reached", "QuotaExceededError");
      }
      return originalPut.call(this, value, ...rest);
    };
  });
  await persist(page);
  await configureRun(page, { count: 3, batch: 1 });
  await generate(page);
  await expect(page.locator("#run-progress")).toContainText("stopped · 1 / 3");
  assert.deepEqual(fixtureState.posts, [[42]]);
  assert.equal(await page.evaluate(() => window.auditFrameWriteFailures), 1);
  assert.deepEqual(await diskSeeds(page, "job-1"), []);
  await expect(page.locator("#series-continue")).toBeEnabled();
  fixtureState.expectedConfirmation = "Continuing missing images will create 2 new RunPod job";
  await page.locator("#series-continue").click();
  await expect(page.locator("#run-progress")).toContainText("completed · 3 / 3");
  assert.equal(fixtureState.confirmations.length, 1);
  assert.deepEqual(fixtureState.posts, [[42], [43], [44]]);
  assert.deepEqual(await diskSeeds(page, "job-1"), ["42"]);
}

async function interruptedStatus(fixtureState) {
  const page = await openPage(fixtureState, () => {
    const originalFetch = window.fetch.bind(window);
    window.auditReadFailures = 0;
    window.fetch = async (...args) => {
      const response = await originalFetch(...args);
      if (String(args[0]).includes("/status/") && !window.auditReadFailures) {
        window.auditReadFailures++;
        return new Response(new ReadableStream({
          start(controller) { controller.error(new TypeError("Status response body interrupted")); },
        }), { status: response.status, headers: response.headers });
      }
      return response;
    };
  });
  await persist(page);
  await configureRun(page);
  await generate(page);
  await expect.poll(() => diskSeeds(page,"job-1")).toEqual(["42"]);
  assert.deepEqual(fixtureState.posts,[[42]]); assert.deepEqual(fixtureState.polls,["job-1","job-1"]);
  return {posts:fixtureState.posts,polls:fixtureState.polls};
}

async function historyReadError(fixtureState) {
  const page = await openPage(fixtureState);
  await persist(page);
  let running = true;
  fixtureState.onStatus = (route, id) => running ? route.fulfill({ json: { id, status: "IN_PROGRESS" } }) : serveJob(fixtureState, route, id);
  await configureRun(page);
  await generate(page);
  await expect(page.locator("#job-status")).toContainText("Generating on RunPod");
  await page.locator("#pause-job").click();
  const check = page.locator("#check-generation");
  await expect(check).toBeEnabled();
  running = false; // The same ID now has a completed result ready for collection.
  await page.evaluate(() => {
    const get = IDBObjectStore.prototype.get;
    window.auditReadErrors = 0;
    IDBObjectStore.prototype.get = function (...args) {
      if (this.name === "jobs" && !window.auditReadErrors) {
        window.auditReadErrors++;
        throw new DOMException("One-time local history read failure", "UnknownError");
      }
      return get.apply(this, args);
    };
  });
  const getsBeforeCheck = fixtureState.polls.length;
  await check.click();
  await expect.poll(()=>diskSeeds(page,"job-1")).toEqual(["42"]);
  assert.equal(await page.evaluate(()=>window.auditReadErrors),1);
  assert.equal(fixtureState.polls.length, getsBeforeCheck + 1);
  assert.deepEqual(fixtureState.posts, [[42]]);
}

async function seedMismatch(fixtureState) {
  const page = await openPage(fixtureState);
  await persist(page);
  fixtureState.onSubmit = (route, id) => {
    if (id === "job-1") {
      const output = complete(id, [42, 99]);
      output.output.images[1].image_base64 = pictures[1].base64;
      fixtureState.jobs.set(id, output);
    }
    return route.fulfill({ json: { id, status: "IN_QUEUE" } });
  };
  await configureRun(page, { count: 2, batch: 2 });
  await generate(page);
  await expect(page.locator("#run-progress")).toContainText("failed · 1 / 2");
  await expect.poll(async () => (await checkpoint(page)).map(cell=>cell.status)).toEqual(["completed","unavailable"]);
  await expect(page.locator('#series-continue')).toBeDisabled();
  await expect(page.locator('#series-retry')).toBeHidden();
  const captured = await page.evaluate(async () => {
    const disk = await import('/src/storage/indexeddb.ts');
    const job = await disk.get('jobs', 'ui-audit:job-1');
    return JSON.parse(await job.receivedResponses[0].blob.text()).output.images;
  });
  assert.deepEqual(captured.map(image => image.seed), [42,99]);
  assert.deepEqual(captured.map(image => createHash('sha256').update(Buffer.from(image.image_base64, 'base64')).digest('hex')),
    pictures.slice(0, 2).map(image => image.sha256));
  assert.deepEqual(fixtureState.posts, [[42,43]]);
}

async function duplicateSeed(fixtureState) {
  const page = await openPage(fixtureState);
  await persist(page);
  fixtureState.onSubmit = (route, id) => {
    if (id === "job-1") {
      const output = complete(id, [42, 42, 44]);
      output.output.images[1].image_base64 = pictures[1].base64;
      fixtureState.jobs.set(id, output);
    }
    return route.fulfill({ json: { id, status: "IN_QUEUE" } });
  };
  await configureRun(page, { count: 3, batch: 3 });
  await generate(page);
  await expect(page.locator("#run-progress")).toContainText("failed · 1 / 3");
  await expect(page.locator("#run-message")).toContainText("duplicate image seeds");
  await expect.poll(async () => (await checkpoint(page)).map(cell => cell.status))
    .toEqual(["unavailable", "unavailable", "completed"]);
  await expect(page.locator('#series-continue')).toBeDisabled();
  assert.deepEqual(fixtureState.posts, [[42, 43, 44]]);
  const retained = await page.evaluate(async () => {
    const disk = await import("/src/storage/indexeddb.ts");
    const job = await disk.get('jobs', 'ui-audit:job-1');
    return { canonical: job.results.map(image => [image.seed, image.blob.size]),
      captured: JSON.parse(await job.receivedResponses[0].blob.text()).output.images };
  });
  assert.deepEqual(retained.canonical, [["44", pictures[2].size]]);
  assert.deepEqual(retained.captured.map(image => image.seed), [42,42,44]);
  assert.deepEqual(retained.captured.map(image => createHash('sha256').update(Buffer.from(image.image_base64, 'base64')).digest('hex')),
    pictures.map(image => image.sha256));
  return { submitted: fixtureState.posts, retained };
}

async function pendingDecodeRetention(fixtureState) {
  const page = await openPage(fixtureState);
  await persist(page);
  await configureRun(page);
  await generate(page);
  await expect.poll(() => diskSeeds(page, "job-1")).toEqual(["42"]);
  const outcome = await page.evaluate(async () => {
    const disk = await import("/src/storage/indexeddb.ts");
    const collected = await disk.get("jobs", "ui-audit:job-1");
    const failed = { ...collected, status: "EXPIRED", results: [] };
    const pending = { ...failed, id: "ui-audit:pending", pendingResults: collected.results };
    const empty = { ...failed, id: "ui-audit:empty" };
    await disk.put("jobs", pending);
    await disk.put("jobs", empty);
    const deletedPending = await disk.removeEmptyFailure(pending.id);
    const deletedEmpty = await disk.removeEmptyFailure(empty.id);
    const retained = await disk.get("jobs", pending.id);
    return { deletedPending, deletedEmpty, pendingSeeds: retained?.pendingResults?.map(image => image.seed) };
  });
  assert.deepEqual(outcome, { deletedPending: false, deletedEmpty: true, pendingSeeds: ["42"] });
  return outcome;
}

async function unverifiedId(fixtureState) {
  const page = await openPage(fixtureState);
  await persist(page);
  fixtureState.onSubmit = loseFirstReply;
  await configureRun(page, { count: 2, batch: 2 });
  await generate(page);
  await expect(page.locator("#run-progress")).toContainText("submission-uncertain");
  await page.locator("#series-verify").click();
  await page.getByLabel("RunPod job ID, if you found the submitted request").fill("job-typo");
  await page.getByRole("button", { name: "Check this job ID" }).click();
  await expect(page.locator("#series-retry")).toBeHidden();
  assert.deepEqual(fixtureState.polls, ["job-typo"]);
  assert.deepEqual(fixtureState.posts, [[42,43]]);
  fixtureState.jobs.set("unrelated", complete("unrelated", [100, 101]));
  await page.getByLabel("RunPod job ID, if you found the submitted request").fill("unrelated");
  await page.getByRole("button", { name: "Check this job ID" }).click();
  await expect(page.locator("#toast")).toContainText("returned seeds do not match");
  await expect(page.locator("#run-progress")).toContainText("submission-uncertain");
  await expect(page.locator("#series-retry")).toBeHidden();
  await page.getByLabel("RunPod job ID, if you found the submitted request").fill("job-1");
  await page.getByRole("button",{name:"Check this job ID"}).click();
  await expect(page.locator("#run-progress")).toContainText("completed · 2 / 2");
  assert.deepEqual(fixtureState.posts, [[42,43]]);
}

async function lostSingleReceipt(fixtureState) {
  const first = await openPage(fixtureState);
  await persist(first);
  fixtureState.onSubmit = loseFirstReply;
  await configureRun(first);
  await generate(first);
  await expect(first.locator(".submission-notice")).toContainText("submission response was lost");
  await expect(first.locator("#generate")).toBeDisabled();
  const marker = await first.evaluate(() => JSON.parse(sessionStorage.getItem("qwen-pending-submission")));
  assert.equal(marker.endpoint, endpoint);
  assert.equal(marker.id, undefined);
  assert.equal(await diskJob(first, "job-1"), null);
  await first.close();
  const fresh = await openPage(fixtureState);
  await openTab(fresh, "projects");
  await expect(fresh.locator("#persist-browser")).toBeChecked();
  await configureRun(fresh);
  await expect(fresh.locator("#generate")).toBeDisabled();
  assert.deepEqual(fixtureState.posts, [[42]]);
}


const cases = [
  ["retries cached partial results without a second submission", partialResume],
  ["concurrent tabs preserve every saved result", concurrentSave],
  ["disjoint partial writes preserve both seed sets in either order", disjointPartialSaves],
  ["stale history trimming keeps a recovered job", staleTrim],
  ["quota failure pauses the series until image saving succeeds", quotaSeries],
  ["interrupted status bodies retry the original job", interruptedStatus],
  ["history read failure still allows remote recovery", historyReadError],
  ["unexpected seeds leave valid siblings out of paid retries", seedMismatch],
  ["duplicate seed results stay ambiguous and preserve raw files", duplicateSeed],
  ["history cleanup preserves pending decode bytes", pendingDecodeRetention],
  ["incorrect and unrelated job IDs keep a series unconfirmed", unverifiedId],
  ["a fresh tab restores an unconfirmed single submission", lostSingleReceipt],
  ["persistent decoding failure blocks another paid submission", persistentDecodeFailure],
  ["cached decode bytes recover after provider expiry", cachedDecodeAfterExpiry],
  ["all failed decodes can recover without fetching or generating again", allDecodesRecover],
];

test.describe("Paid result recovery", () => {
  test.describe.configure({ mode: "default" });
  for (const [title, run] of cases) {
    test(title, async ({ context, browser, baseURL }, testInfo) => {
      assert.ok(baseURL, "Playwright baseURL must be configured");
      origin = baseURL;
      pictures = await makePictures(browser);
      assert.equal(new Set(pictures.map(picture => picture.size)).size, pictures.length);
      for (const picture of pictures) {
        picture.sha256 = createHash("sha256").update(Buffer.from(picture.base64, "base64")).digest("hex");
      }
      const fixtureState = await recoveryFixture(context);
      try {
        await run(fixtureState);
        assert.deepEqual(fixtureState.unexpectedDialogs, [], "Unexpected browser confirmation");
      } finally {
        await testInfo.attach("observed-delivery", {
          body: JSON.stringify({ posts: fixtureState.posts, polls: fixtureState.polls,
            confirmations: fixtureState.confirmations, unexpectedDialogs: fixtureState.unexpectedDialogs }, null, 2),
          contentType: "application/json",
        });
      }
    });
  }
});
