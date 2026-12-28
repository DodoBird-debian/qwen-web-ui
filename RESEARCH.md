# Qwen Image Studio — Cycle 1 Codebase Audit & Research Report

**Date:** 2026-12-28  
**Scope:** Static frontend (`src/`), Nginx proxy (`nginx/`), Vite dev proxy (`vite.config.ts`), LXC deployment (`deploy/lxc/`), and parity with the read-only worker contract (`/home/dodobird/Dev/qwen/qwen-image-2.1-worker`).  
**Guardrails respected:** Zero edits to `qwen-image-2.1-worker`, zero live RunPod calls, zero-backend-runtime design preserved.

---

## Baseline: Already Implemented & Verified Solid

Before listing gaps, the following capabilities were verified in source as already implemented and covered by the existing 40-cycle audit:

- **Recovery & identity:** Pending/captured response retention, `delivery.seeds` validation and omission messages (`src/api/delivery.ts`), duplicate/unexpected seed quarantine (`src/api/response-capture.ts`, `src/api/jobs.ts:320-374`), cross-tab `SubmissionGuard` checkpoints (`src/generation/submission-guard.ts`), serialized persistence transitions (`src/storage/db.ts:12-64`), draft autosave retry (`src/components/draft-recovery.ts:28-35`), and `"Retry saving result"` in `GenerationActivity` (`src/components/generation-activity.ts:64`).
- **RGBA inspection & export:** Inspector checkerboard/light/dark/custom backgrounds, alpha-only & alpha-difference views, pixel alpha detection (`src/inspection/viewer.ts:42-60, 183-190, 216-282`), result-card checkerboard (`src/components/results.ts:327`), and JPEG crop alpha validation (`src/export/crop-set.ts`).
- **VRAM formula parity:** `src/estimates/memory.ts` matches `qwen_worker/memory.py` (`KV_BYTES_PER_TOKEN=524288`, `ACTIVATION_BYTES_PER_TOKEN=131072`, `FIXED_OVERHEAD_BYTES=3 GiB`, `parallel_overhead`, `conditioning`, `decoding`) and `qwen_worker/runtime.py:439-461` (`_phase_tensor_budgets` weight placement for `none`, `text_encoder`, `model`, `sequential`).
- **Proxy isolation:** Nginx strips client headers (`proxy_pass_request_headers off;`) and pins `api.runpod.ai` with TLS verification (`nginx/server.conf:23-50`); Vite dev proxy strips `Cookie`, `Authorization`, and `x-runpod-api-key` (`vite.config.ts:74-78`).

---

## Priority 1 — Reliability & Recovery

### P1-1 (High): IndexedDB `get()` crashes on missing/corrupt `referenceKeys` (unreadable job + trapped results)
- **Where:** `src/storage/indexeddb.ts:306-313` (contrast with defensive `put()` at `src/storage/indexeddb.ts:275-279`).
- **Verified gap:** `get()` runs `referenceKeys.map(async (key) => (await read(tx.objectStore("references").get(key))).value)` without checking `referenceKeys?.length` or optional-chaining `?.value`. If a stored job has missing `referenceKeys` or an orphaned reference key after partial corruption/interrupted upgrade, `get()` throws a `TypeError`, making the job and its saved `job-frames` completely unreadable.
- **Concrete fix:** Guard with `(referenceKeys ?? []).map(...)`, optional-chain `?.value`, filter non-strings, and surface a non-fatal warning on the loaded job rather than throwing.

### P1-2 (High): `saveProfile()` throws unhandled `localStorage` errors during `setPersistence(true)`
- **Where:** `src/storage/indexeddb.ts:394-396` and `src/storage/db.ts:45`.
- **Verified gap:** `saveProfile()` calls `localStorage.setItem(...)` with no `try/catch`. Inside `setPersistence(true)` (`src/storage/db.ts:35-48`), `disk.saveProfile()` runs *after* migrating projects/jobs into IndexedDB and *before* `persistent = true`. If `localStorage` is full (`QuotaExceededError`) or blocked in restricted/private mode, enabling browser storage fails mid-transition and leaves `persistent = false` even though IndexedDB succeeded.
- **Concrete fix:** Wrap `saveProfile()` in `try/catch` (returning a boolean or logging/degrading cleanly) so `setPersistence(true)` completes IndexedDB activation instead of aborting.

### P1-3 (High): RunPod HTTP error responses discard diagnostic body & lack actionable messages for `409` / `413` / `5xx`
- **Where:** `src/api/runpod.ts:81-85` (and `docs/inference-and-delivery.md:19`, noting an undiagnosed live RunPod HTTP `409`).
- **Verified gap:** Non-OK responses only customize `401`, `404`, and `429`, and discard the response body completely. A `409` (conflict/endpoint state), `413` (payload too large), or `502/503/504` (gateway/worker cold-start timeout) shows only `RunPod HTTP 409.`. Also `poll()` (`src/api/runpod.ts:168-175`) ignores `Retry-After` headers on `429`.
- **Concrete fix:** Read a bounded snippet (e.g. `<= 512` chars) of the error body when non-OK (extracting safe `error`/`message` string if JSON, sanitizing/redacting any token-like strings), add clear hints for `408`/`409`/`413`/`502`/`503`/`504`, and honor numeric `Retry-After` (capped at 30s) in `poll()`.

### P1-4 (Medium): No storage quota visibility or guided cleanup on `QuotaExceededError`
- **Where:** `src/api/jobs.ts:149-160`, `src/components/draft-recovery.ts:134-138`, `src/components/layout.ts:17`.
- **Verified gap:** `persist()` catches all errors into one generic toast and does not distinguish `QuotaExceededError` from general unavailability. When IndexedDB is full on job completion, `guard.finishSubmission()` is skipped (`src/api/jobs.ts:384`), keeping the submission guard active until `"Retry saving result"` succeeds or browser storage is disabled. There is no `navigator.storage.estimate()` indicator or quick link to prune old jobs.
- **Concrete fix:** Detect `DOMException` `QuotaExceededError`, surface a specific quota-full message with approximate usage/quota (`navigator.storage?.estimate()`), and provide a one-click "Open job history to free space" action alongside `"Retry saving result"`.

### P1-5 (Medium): `GenerationActivity` resets elapsed timer on re-renders while submitting & hides RunPod `delayTime` / `executionTime`
- **Where:** `src/components/generation-activity.ts:67, 94-106` (values are already captured in `src/api/jobs.ts:312-313`).
- **Verified gap:** `this.started = submitting ? Date.now() : record?.created || Date.now()` resets the elapsed clock on every `update()` during `submitting`. Additionally, RunPod's `delayTime` (queue/cold-start wait) and `executionTime` (worker run time) are saved on `SavedJob` but never shown in the activity panel, leaving users unable to tell cold-start queue delay from active inference.
- **Concrete fix:** Preserve the initial submission timestamp while `submitting` remains true, and display formatted `Queue Xs · Run Ys` in `GenerationActivity` whenever `delayTime` / `executionTime` are present.

---

## Priority 2 — Qwen-Image-2.1 Workflow UX

### P2-1 (High): No batch "Auto-fit references to 10 MB" helper before hitting the request cap
- **Where:** `src/components/references.ts:36-106`, `src/components/reference-preparation.ts:9-91`, `src/api/contract.ts:299-302`.
- **Verified gap:** Per-image resizing/re-encoding exists (`openReferencePreparation`), but users uploading 4–10 high-resolution references who exceed `10,000,000` bytes only get a validation blocker and must manually open `"More actions → Resize / encode"` on each reference one by one and guess dimensions/quality.
- **Concrete fix:** Add a client-side **"Auto-fit references to budget"** action (shown when total request bytes > 8.5 MB or > 10 MB) that previews and applies a bounded resize/WebP-or-JPEG re-encode ladder across user references (preserving alpha on transparent inputs, keeping originals reversible until confirmed, and respecting `output_resolution`).

### P2-2 (High): Reference reordering lacks drag-and-drop and buries `↑`/`↓` inside collapsed `<details>`
- **Where:** `src/components/references.ts:76-103`.
- **Verified gap:** Reference order directly maps to `<image1>`…`<image10>` in Qwen-Image-2.1 prompts, yet `↑` and `↓` are hidden inside `<details>More actions</details>`, and there is no drag-and-drop (pointer/HTML5) reordering on `.reference-card`.
- **Concrete fix:** Add accessible drag-and-drop reordering on `.reference-card` (with visual drop indicator and prompt-tag remapping via existing `actions.move`) and/or surface compact `↑`/`↓` controls directly in `.reference-tools`.

### P2-3 (High): Base vs. Turbo step defaults & missing quick parameter/size presets
- **Where:** `src/api/contract.ts:50`, `src/components/settings.ts:11, 16-32, 109-116`.
- **Verified gap:**
  1. `DEFAULTS.num_inference_steps` is `8` (`src/api/contract.ts:50`), so Base mode initializes to Turbo's 8 steps instead of Base's recommended 25–40 steps (`qwen_worker/config.py:16` defaults to 40; `docs/inference-and-delivery.md:118` flags this explicitly).
  2. Switching Base ↔ Turbo only toggles `steps` (`settings.ts:109-116`); there are no one-click Base quality presets (e.g., `Base Fast · 25 steps` / `Base Quality · 40 steps`) and the Canvas size dropdown (`settings.ts:16-23`) only lists 2K `ASPECTS` (`2048×2048`, `2752×1536`, etc.) with no quick `512×512` or `1024×1024` presets.
  3. Toggling **Transparent background** ON while Format is `JPEG` does not auto-switch Format to `PNG`, immediately triggering a validation error (`Transparency requires PNG or WebP.`).
- **Concrete fix:** Keep Turbo locked to 8 steps while offering a clean Base preset selector (25 / 40 steps) and 512²/1K/2K canvas presets; when toggling Transparent ON while Format is `jpeg`, auto-switch Format to `png` with a brief toast.

### P2-4 (Medium): Supported worker contract fields `delivery_policy` and `transparent_prompt_wrap` are unexposed in UI
- **Where:** `src/api/contract.ts:5-12, 41-42, 188-194, 255-261`, `src/components/settings.ts:15-32`, `src/generation/series-recovery.ts:24-30`.
- **Verified gap:** Both `qwen_worker/requests.py:18, 108-109` and `src/api/contract.ts` validate `delivery_policy` (`fit`, `strict`, `lossless_only`, `no_resize`, `no_partial`) and `transparent_prompt_wrap`, but `SettingsPanel` does not expose them. Users needing lossless PNGs or exact dimensions without silent downscaling cannot select `lossless_only` or `no_resize`. Also, `sameParameters()` in `src/generation/series-recovery.ts:26-27` omits `delivery_policy` and `transparent_prompt_wrap` if they are ever present.
- **Concrete fix:** Expose `delivery_policy` (in Model controls / Technical details) and `transparent_prompt_wrap` (shown when Transparent is enabled), and include both in `sameParameters()`.

---

## Priority 3 — VRAM Estimator & Guardrails

### P3-1 (High): No way in UI to clear a saved `localStorage` GPU override and return to endpoint defaults
- **Where:** `src/components/gpu-config.ts:21-94`, `src/estimates/runtime-profile.ts:30-37`, `src/components/layout.ts:60, 66`.
- **Verified gap:** Any edit to inline GPU capacity, offload, or safety writes `qwen-profile:<endpoint>` to `localStorage`, which permanently overrides server-provided 48 GiB `public/config.json` defaults (`runtime-profile.ts:32` even warns *"it survives changes to server defaults"*). There is no **"Reset to endpoint default"** button in `#profile-dialog` or inline, and opening `#profile-dialog` always resets `#gpu-preset` to `"custom"` (`src/components/gpu-config.ts:60`) instead of matching the active capacity (e.g. `48`).
- **Concrete fix:** Add `clearProfile(endpoint)` in `src/storage/db.ts` + `indexeddb.ts`, wire a **"Use endpoint default"** button in `#profile-dialog` (and inline when `manual === true`), and sync `#gpu-preset` to matching preset values on open.

### P3-2 (Medium): `renderEstimates()` collapses `<details class="memory-details">` on every input change
- **Where:** `src/components/estimates.ts:78, 145-146`.
- **Verified gap:** `renderEstimates()` calls `container.replaceChildren()` on every prompt keystroke, slider drag, or setting change without preserving the `open` state of `.memory-details` (`"Compare 1–4 images & phase peaks"`). Users inspecting the 1–4× batch table or phase breakdown lose the expanded view immediately when adjusting settings.
- **Concrete fix:** Read `const detailsOpen = container.querySelector<HTMLDetailsElement>(".memory-details")?.open ?? false;` before `replaceChildren()` and restore `details.open = detailsOpen;`.

### P3-3 (Low): Minor estimator polish — fallback default, fractional token display while typing, and transparent output budget note
- **Where:** `src/estimates/profile.ts:7-11`, `src/estimates/memory.ts:46`, `src/estimates/output.ts:17-38`.
- **Verified gaps:**
  1. `defaultProfile.gpuGiB` is `80` (`profile.ts:8`), whereas the recorded Base/Turbo operating pool is `48 GiB` (`public/config.json:11, 23`). Keep unverified custom endpoints clearly marked, or align fallback/preset prominence around 48 GiB.
  2. `target = (input.width / 16) * (input.height / 16)` (`memory.ts:46`) produces fractional token counts while typing non-multiples of 16; `Math.floor(input.width / 16) * Math.floor(input.height / 16)` matches Python's `// 16` (`qwen_worker/memory.py:79`).
  3. `outputBudget()` (`output.ts:17-38`) does not note that `transparent: true` prevents JPEG fallback (keeping PNG/WebP alpha).

---

## Priority 4 — Accessibility, Mobile/Desktop Layout & Nginx/LXC Hardening

### P4-1 (Medium): Missing ARIA labels and pressed states on icon/tool controls
- **Where:**
  - `src/components/regions.ts:76-79`: Region reorder buttons `↑` / `↓` have neither `aria-label` nor `title`.
  - `src/components/references.ts:77-82`: Reference reorder buttons `↑` / `↓` have `title` but no `aria-label` (screen readers announce `"upwards arrow"`).
  - `src/app.ts:1106-1110` & `src/components/layout.ts:27`: Editor tool buttons (`Brush`, `Erase`, `Rect`, `Ellipse`, `Pan`) toggle `.active` but do not set `aria-pressed` (unlike `.modes .mode` at `src/app.ts:525`).
  - `src/components/layout.ts:3-7`: No visually-hidden "Skip to workspace" link for keyboard users tabbing past the topbar and left sidebar.
- **Concrete fix:** Add `aria-label` to all `↑`/`↓` buttons, sync `aria-pressed` on `[data-tool]` buttons, and add a focus-visible skip link targeting `#prompt` / `.workspace`.

### P4-2 (Medium): Nginx security headers & `index.html` caching across LXC releases
- **Where:** `nginx/server.conf:13-16, 52-59`.
- **Verified gaps:**
  1. `location / { try_files $uri $uri/ /index.html; }` sets no `Cache-Control: no-cache` on `/index.html`, allowing heuristic browser caching of stale HTML after an LXC rollout.
  2. Missing defense-in-depth headers: `Permissions-Policy "camera=(), microphone=(), geolocation=()" always;` and `Cross-Origin-Opener-Policy same-origin always;`.
- **Concrete fix:** Add `Permissions-Policy` and `Cross-Origin-Opener-Policy` in `nginx/server.conf` (maintaining inheritance across locations), and add `location = /index.html { expires -1; }` (using `expires`, which does not break `server`-level `add_header` inheritance).

### P4-3 (Low): Vite dev proxy parity with Nginx allowlist (`401` on missing key, query-string stripping)
- **Where:** `vite.config.ts:62-83`.
- **Verified gap:** Unlike `nginx/server.conf:25, 29`, the Vite dev proxy forwards requests with an empty key directly to `api.runpod.ai` instead of returning `401` locally, and `rewrite` preserves query strings (`?foo=bar`) instead of stripping them.
- **Concrete fix:** Return `401` in the Vite middleware when neither `x-runpod-api-key` nor a matching server default key is present, and strip query strings in `rewrite`.

---

## Ranked Improvement Roadmap (by Impact / Effort)

| Rank | ID | Priority Area | Summary | Effort |
|---:|---|---|---|---|
| **1** | **P1-1 + P1-2** | Reliability | Harden IndexedDB `get()` against missing `referenceKeys`/orphaned refs & wrap `saveProfile()` in `try/catch` so `setPersistence(true)` never aborts on `localStorage` errors | Low |
| **2** | **P1-3** | Reliability | Parse bounded RunPod HTTP error bodies, add actionable `409`/`413`/`5xx` messages, and honor `Retry-After` on `429` polling | Low |
| **3** | **P2-1** | Workflow UX | Add client-side **"Auto-fit references to 10 MB"** batch helper before hitting the request cap | Medium |
| **4** | **P2-3** | Workflow UX | Fix Base step default / add Base vs. Turbo step & 512²/1K/2K canvas presets; auto-switch JPEG→PNG when enabling Transparent | Low–Med |
| **5** | **P3-1 + P3-2** | VRAM & Guardrails | Add **"Use endpoint default"** GPU profile reset, sync `#gpu-preset`, and preserve `.memory-details` open state across re-renders | Low |
| **6** | **P2-2** | Workflow UX | Add drag-and-drop reference reordering and surface `↑`/`↓` controls | Medium |
| **7** | **P1-4 + P1-5** | Reliability | Distinguish `QuotaExceededError` with `navigator.storage.estimate()` + show RunPod `delayTime`/`executionTime` in `GenerationActivity` | Low–Med |
| **8** | **P2-4** | Workflow UX | Expose worker `delivery_policy` and `transparent_prompt_wrap` controls and include in `sameParameters()` | Medium |
| **9** | **P4-1 + P4-2 + P4-3** | A11y & Hardening | Fix missing ARIA labels/`aria-pressed`/skip-link; add `Permissions-Policy`, `COOP`, and `no-cache` on `/index.html` in Nginx; align Vite dev proxy `401`/query stripping | Low |
