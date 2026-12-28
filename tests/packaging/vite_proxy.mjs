// Local fixture only: verify server defaults without contacting RunPod.
import assert from "node:assert/strict";
import { createServer as httpServer } from "node:http";
import { createServer } from "vite";

Object.assign(process.env, {
  RUNPOD_ENDPOINT_ID: "base-fixture", RUNPOD_ENDPOINT_URL: "https://api.runpod.ai/v2/base-fixture",
  RUNPOD_API_KEY: "base-fixture-key",
  RUNPOD_TURBO_ENDPOINT_ID: "turbo-fixture", RUNPOD_TURBO_ENDPOINT_URL: "https://api.runpod.ai/v2/turbo-fixture/runsync",
  RUNPOD_TURBO_API_KEY: "turbo-fixture-key",
});
let upstreamHits = 0;
const upstream = httpServer(async (request, response) => {
  upstreamHits += 1;
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ path: request.url, authorization: request.headers.authorization ?? null,
    cookie: request.headers.cookie ?? null, override: request.headers['x-runpod-api-key'] ?? null,
    method: request.method, contentType: request.headers['content-type'] ?? null, body: Buffer.concat(chunks).toString() }));
});
await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
let vite;
try {
  vite = await createServer({ optimizeDeps: { noDiscovery: true, include: [] }, server: { host: "127.0.0.1", port: 0,
    proxy: { "/api/runpod": { target: `http://127.0.0.1:${upstream.address().port}` } } }, logLevel: "error" });
  await vite.listen();
  const request = async (path, options = {}) => (await fetch(`http://127.0.0.1:${vite.httpServer.address().port}${path}`, options)).json();
  const get = (path, headers = {}) => request(path, { headers });
  for (const model of ['base', 'turbo']) {
    const expected = { path: `/v2/${model}-fixture/health`, authorization: `Bearer ${model}-fixture-key`,
      cookie: null, override: null, method: 'GET', contentType: null, body: '' };
    assert.deepEqual(await get(`/api/runpod/${model}-fixture/health`), expected);
    assert.deepEqual(await get(`/api/runpod/${model}-fixture/health`, {
      Cookie: 'local_session=offline-cookie-fixture', Authorization: 'Basic offline-fixture',
    }), expected);
    for (const action of ['run', 'cancel/accepted-fixture']) {
      const body = JSON.stringify({ input: { prompt: 'Body boundary fixture', seed: 42 } });
      const got = await request(`/api/runpod/${model}-fixture/${action}`, { method: 'POST', body,
        headers: { Cookie: 'local_session=offline-cookie-fixture', Authorization: 'Basic offline-fixture',
          'X-RunPod-Api-Key': 'override-fixture-key', 'Content-Type': 'application/json' } });
      assert.deepEqual(got, { path: `/v2/${model}-fixture/${action}`, authorization: 'Bearer override-fixture-key',
        cookie: null, override: null, method: 'POST', contentType: 'application/json', body });
    }
  }
  assert.equal((await get("/api/runpod/turbo-fixture/health", { "X-RunPod-Api-Key": "override-fixture-key" })).authorization, "Bearer override-fixture-key");
  const rawFetch = (path, options = {}) => fetch(`http://127.0.0.1:${vite.httpServer.address().port}${path}`, options);
  const hitsBeforeMissingKey = upstreamHits;
  const missingKey = await rawFetch("/api/runpod/unknown-fixture/health", {
    headers: { Cookie: 'offline=fixture', Authorization: 'Basic offline-fixture' },
  });
  assert.equal(missingKey.status, 401);
  assert.equal(upstreamHits, hitsBeforeMissingKey);
  const unknownOverride = await rawFetch("/api/runpod/unknown-fixture/health", {
    headers: { "X-RunPod-Api-Key": "override-fixture-key" },
  });
  assert.equal(unknownOverride.status, 200);
  assert.equal((await unknownOverride.json()).authorization, "Bearer override-fixture-key");
  assert.equal((await get("/api/runpod/base-fixture/health?leak=1&foo=bar")).path, "/v2/base-fixture/health");
  assert.equal((await rawFetch("/api/runpod")).status, 404);
  assert.equal((await rawFetch("/api/runpod/base-fixture/purge-queue", { method: "POST" })).status, 404);
  assert.equal((await rawFetch("/api/runpod/base-fixture/..%2Fother-fixture/run", { method: "POST" })).status, 404);
  assert.equal((await rawFetch("/api/runpod/base-fixture/run", { method: "GET" })).status, 405);
  assert.equal((await rawFetch("/api/runpod/base-fixture/health", { method: "POST" })).status, 405);
  for (const collisionPath of ["/api/runpod-evil/health", "/api/runpod%2Fbase-fixture%2Fhealth"]) {
    const hitsBeforeCollision = upstreamHits;
    const collisionResponse = await rawFetch(collisionPath, {
      headers: { "X-RunPod-Api-Key": "override-fixture-key" },
    });
    assert.equal(collisionResponse.status, 404, `expected 404 for ${collisionPath}`);
    assert.equal(upstreamHits, hitsBeforeCollision, `expected 0 upstream hits for ${collisionPath}`);
  }
  const config = await get("/config.json");
  assert.equal(config.models.base.endpointId, "base-fixture");
  assert.equal(config.models.turbo.endpointId, "turbo-fixture");
  assert.equal(config.models.turbo.serverAuth, true);
  assert.equal(JSON.stringify(config).includes("fixture-key"), false);
  assert.equal(config.models.base.gpuPool, undefined);
  assert.equal(config.models.turbo.gpuPool, undefined);
  await vite.close();
  Object.assign(process.env, {
    RUNPOD_ENDPOINT_ID: 'as53m6a03455tj', RUNPOD_ENDPOINT_URL: 'https://api.runpod.ai/v2/as53m6a03455tj',
    RUNPOD_TURBO_ENDPOINT_ID: 'kvvrwkisxhk8h7', RUNPOD_TURBO_ENDPOINT_URL: 'https://api.runpod.ai/v2/kvvrwkisxhk8h7',
  });
  vite = await createServer({ optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
  await vite.listen();
  const scoped = await get('/config.json');
  assert.equal(scoped.gpuGiB, 48);
  for (const model of ['base', 'turbo']) {
    assert.equal(scoped.models[model].gpuGiB, 48);
    assert.equal(scoped.models[model].gpuPool, 'AMPERE_48');
    assert.ok(scoped.models[model].profileCheckedAt);
  }
  assert.equal(JSON.stringify(scoped).includes('fixture-key'), false);
  console.log("PASS: development proxy strips local cookies/credentials, isolates server keys, honors stripped overrides, preserves POST bodies/content types, and serves no secrets.");
} finally {
  await vite?.close();
  await new Promise(resolve => upstream.close(resolve));
}
