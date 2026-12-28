# Changes

## Unreleased

- Enforce worker API protocol compliance across all 11 audited mismatches: explicit non-consecutive `seeds` in `output-identity`, exact `seed_str` reconciliation in `verifyUnknownSeries`, idempotent `normalizeInput`/`prepare` for `aspect_ratio: "auto"` and `seeds`, `MAX_SAFE_JSON_SEED` (`2^53 - 1`) cap on `randomSeed()`, `sigmas`/`aspect_ratio` checks and auto-sized output support in `series-recovery`, `<= 100:1` aspect preservation in `resizeReference`, `planGrid` `batch` (`1..4`) validation, `outputMeta` preservation in `mergeJobImages`, 4,096-byte envelope reserve and `delivery_policy` guidance in `outputBudget`, imported non-preset `output_resolution` preservation in `SettingsPanel`, and `aspect_ratio: "auto"` reference dimension resolution in `memory.ts`.
- Add batch "Auto-fit references to 10 MB" payload helper, surfaced `↑`/`↓` reorder controls, and drag-and-drop reference reordering.
- Add Base step presets (`25`/`40`), `512²`/`1K`/`2K` canvas presets, automatic JPEG→PNG switch when enabling transparency, and `delivery_policy` / `transparent_prompt_wrap` controls.
- Add "Use endpoint default" GPU override reset, `#gpu-preset` synchronization, preserved `.memory-details` state, integer token floor, and transparent output-budget note.
- Improve accessibility (`Skip to workspace`, `aria-pressed` on editor tools, `aria-label` on reorder buttons), add Nginx `Permissions-Policy`/`COOP`/`expires -1` on `/index.html`, and align Vite dev proxy `401`/query-string handling.
- Detect `QuotaExceededError` during job and draft persistence with storage usage diagnostics and an "Open job history" cleanup action, keep the submitting elapsed timer monotonic across updates, and display RunPod queue/execution timings in the activity bar.
- Harden IndexedDB job loading and reference cleanup against missing or malformed reference keys, degrade `localStorage` GPU profile writes cleanly without throwing, and improve RunPod HTTP `403`/`408`/`409`/`413`/`429`/`5xx` diagnostics with redacted error details and clamped `Retry-After` polling backoff.

### Recovery and validity audit — documented 2026-12-05

- Complete the 40-cycle implementation and independent validity review. Preserve
  original observations and document the four unavailable dirty UI snapshots.
- Retain pending/captured bytes, validate response multiplicity and request identity,
  protect image-bearing history, and merge composites only with matching raw/edit identity.
- Reconcile saved series before selecting or dispatching missing work; restore
  exact receipt metadata and scope saved-original warnings to accepted cell attempts.
- Stage project restoration, enforce latest region-import ownership and early mask
  admission, and keep completed mask alpha/undo state current after held strokes.
- Resolve inspector selection by current identity; export bounded comparison pages;
  validate actual reference formats and rendered JPEG crop alpha.
- Preserve mention field/range ownership and native composition behavior. Serialize
  persistence transitions and save newer drafts after an older failed write.
- Correct Base/Turbo endpoint profiles to nominal 48 GiB with dated provenance and
  explicit browser overrides. Strip local cookies at the Vite upstream boundary.
- Correct five test oracles and strengthen data/identity/failure assertions. The
  latest recorded audit passes 265 UI unit, 257 browser and 26 deployment-fixture
  tests plus the build; the final mention refinement passes its 24-test group.
- Distinguish the 2026-12-03 LXC application deployment from local worker fixes
  requiring a separate image publication. No version bump or deployment is part
  of this documentation refresh. [Current verification](docs/VERIFICATION.md#current-verification--documentation-refreshed-2026-12-05)

### Earlier unreleased changes

- Place validation beside Generate and keep only active/unresolved activity sticky.
- Add mode-aware source loading, paste-to-source for empty edit canvases, reference/result source selection, collapsible history and responsive editor panels.
- Consolidate image/request controls, show active presets and explicitly enable negative prompts with CFG 2.
- Add guarded generation/mode/editor shortcuts, temporary pan, pointer-anchored zoom and a scaled brush outline.
- Compact reference actions, automatically preview export/reference encoding with stale-result cleanup, and indicate the active mobile section.
- Default the calculator to model CPU offload and let saved endpoint profiles override the server hint.
- Match worker VRAM tensors and phase weight placement, expose offload beside capacity/safety, and show the peak breakdown.
- Move batch planning above settings, add image-count shortcuts and request previews/progress, and verify ten images dispatch as 4+4+2.
- Keep image history across tools and new runs, with small previews, optional reload persistence, and no automatic eviction of image jobs.
- Accept partial batches and JPEG fallback, preserve returned seeds/images, display delivery warnings, and stop remaining automation without retrying omissions.
- Map proportionally resized worker results back onto inpaint/outpaint canvases, preserving source pixels outside the edit mask.
- Keep Base and Turbo endpoints and credentials separate. Turbo locks the UI to eight steps and returning to Base restores its settings.
- Keep a newer project when browser storage is re-enabled. Recover saved jobs without overwriting their images or masks, clear the previous canvas when importing a text-only request, and reset imports to a single batch.
- Preserve the current source and intended region when uploads finish out of order. Keep region references valid across mode changes and keep seam blending off untouched outpaint edges.
- Normalize seeds with leading zeroes, submit the edited series count on the first Generate click, resolve reference aliases in Find uses, and export the exact planned requests with comparison overrides.
- Let a blank API-key field restore the server default. Keep valid images in mixed responses and record the actual format, dimensions and byte count in ZIP manifests.
- Load history summaries and recent thumbnails on startup. Fetch the full saved job on demand and deduplicate stored reference data.
- Serialize LXC activation and rollback, clean up uploaded workspaces, and retain the preceding release for rollback and lazy assets used by open tabs. Replace the self-signed certificate when the host address changes.
- Preserve the frozen request schema. The current worker can retain earlier images after a later pass fails, reports delivery changes, and handles cancellation at pass or denoising checkpoints. [Regression coverage](docs/VERIFICATION.md#regression-coverage) · [Inference and delivery](docs/inference-and-delivery.md)
- Consolidate WebUI plans and reports into the README, verification record, and inference notes. The worker proposal, frozen fixes, and optimization findings share its risk review. Original reports remain available at the audited commits. [Verification record](docs/VERIFICATION.md#documentation-consolidation)

## 1.2.1 — 2026-10-18

- Block duplicate paid submissions after paused polling, ambiguous responses and reloads; recover known/expired jobs without redispatch.
- Preserve accepted job IDs before persistence, validate polling responses and retain terminal runner errors.
- Reuse result cards/URLs and metadata-only edit preparations; serialize and coalesce heavy guide preparation.
- Bound composite scratch work to rows, release intermediate canvases/bitmaps, and cancel obsolete export ladders.
- Prune history through summaries/index keys with an in-place IndexedDB v1-to-v2 upgrade.
- Improve touch controls, phone navigation, portrait/landscape layouts and usable editing-canvas space.
- Keep execution, resource preparation and mobile navigation in independent modules; add regression coverage and an audit report.

## 1.2.0 — 2026-10-18

- Combine coloured region annotations with inpainting, independent instructions,
  region ordering, undo/redo, and global/per-region feathering.
- Add single-pass outpainting with side/ratio/anchor controls and protected source pixels.
- Visibly display both raw worker output and local composite with independent actions.
- Add reference aliases/roles, thumbnail autocomplete, instruction helpers and stable tags,
  including custom edit-guide instructions when references are reordered.
- Add finite consecutive-seed series (up to 100 images, 1/4 per request) and parameter
  grids (up to 64 cells), stop/cancel controls, exact seeds and full session collections.
- Estimate the most demanding planned request without changing worker scheduling.
- Add shared fullscreen/zoom/alpha inspection, mapped comparisons, browser exports,
  bounded target-size compression, ZIP downloads and contact sheets.
- Default to session memory; browser persistence is explicit and existing saved data
  remains available. Keep storage/execution/editing/export responsibilities separate.
- Keep the frozen worker/API unchanged and production hosting Nginx-only.
- Defer the general queue, standalone sketch editor, presets and portable project bundles.
