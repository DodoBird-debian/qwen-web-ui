# Qwen Image 2.1 inference and delivery

Documentation refreshed **2026-12-05**. Local recovery and validity checks are
complete: 223 worker, 265 UI unit, 257 browser and 26 deployment-fixture tests
passed, with a successful build. The final mention refinement passes its full
24-test group. [Current verification](VERIFICATION.md#current-verification--documentation-refreshed-2026-12-05).

The LXC UI/configuration checks on **2026-12-03** establish the recorded Base/Turbo
48-GiB defaults and browser behavior. They submitted no generation. The historical
21 November RunPod HTTP 409 remains undiagnosed; local successes and endpoint
health do not prove it resolved. The worker fixes remain local until published
in an image and verified on a running worker. No new live test is recorded here.

## Request compatibility and delivery changes

| Check | Observed result | What it establishes |
| --- | --- | --- |
| Current WebUI against the archived worker at `99c28f5` | Chromium submitted a generation request, polled the job, and displayed the image. The test used the frozen request parser, handler, and image encoder with fixture pixels. | The WebUI can send an accepted request and display the original worker's image response. |
| Configured live RunPod endpoint on 21 November 2026 | The health request succeeded. Job submission to `/run` returned HTTP 409. | The endpoint was reachable. No live job ID or GPU-generated image was obtained. The cause of the 409 is undetermined. |

To finish live verification, submit one small text-to-image job from the WebUI, record the job ID and its terminal status, and confirm the browser decodes the returned image. [Frozen worker revision](https://github.com/DodoBird-debian/qwen-image-2.1-worker/tree/99c28f5d8a7fe0a5fa489ef4d619b1453198fccb) · [WebUI RunPod client](../src/api/runpod.ts)

The current worker is compatible with the frozen request schema and inline image response format. It has changed the original delivery guarantees. The frozen contract required the requested count, dimensions, format, quality, and alpha behavior on a successful response. The current worker can return a partial batch or reduce quality/dimensions to fit the inline cap. Non-transparent requests can also use JPEG fallback, which composites source alpha on white; explicit transparent requests stay in PNG/WebP. It reports delivery changes in `delivery`. The WebUI reads the delivered MIME type, dimensions, seed and warnings. [Original frozen contract](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/99c28f5d8a7fe0a5fa489ef4d619b1453198fccb/docs/API_FROZEN_FIX_PROPOSAL.md)

On 2026-11-29, `qwen_worker/requests.py` matched the original commit byte for byte, including its default of 40 steps when the field is omitted. The WebUI explicitly sends its own initial setting of 8 steps. Base requests remain editable, and Turbo uses its native checkpoint schedule. The current worker can load either Base or Turbo, and its pinned Diffusers revision differs from the original. The frozen contract does not establish an identical inference result across those changes.

The compatibility harness runs the WebUI against the actual archived and current handlers with deterministic CPU fixture pixels. It checks the response fields for ordinary Base requests, legacy reference edits and inpainting, WebP alpha, exact seed wrap, and the different overflow and partial-delivery behavior. The 2026-11-29 run passed eight browser submissions against each handler.

~~~sh
node tests/compat/frozen_api.mjs
node tests/compat/frozen_api.mjs --current
~~~

Both commands default to the sibling worker checkout. The first extracts the exact frozen Git revision. The second runs the current worker source. The fixtures use a loopback HTTP service and Chromium with no paid inference. [Compatibility harness](../tests/compat/frozen_api.mjs)

## Current delivery and recovery

The 10,000,000-byte request budget is separate from the worker's 8,000,000-byte
inline-output budget. Scheduling uses VRAM admission; output fitting happens
later. A returned frame's seed, MIME and dimensions describe its actual bytes.
Explicit transparent requests keep PNG/WebP alpha rather than use JPEG fallback.
A partial delivery stops automated series dispatch; missing work needs deliberate
confirmation and must not be confused with retrying local decoding.

`delivery.seeds` binds exact string seeds to `generated`, `returned`,
`recovery_saved` and an omission reason. A local preview failure does not mean
inference failed. The UI retains pending bytes, offers their download and local
retry, and finishes an already captured delivery without polling it to expiry.
Unavailable local bytes can be retrieved by the original accepted ID. Duplicate,
unexpected or inconsistent identities keep a bounded response capture and healthy
unique siblings under an explicit protocol error instead of ordinary success.

Worker serverless startup requires a writable private recovery directory. Original
PNGs and their journals commit independently; save flags follow durable commits.
A derived cache is validated or quarantined, and damaged originals are isolated by
seed so healthy siblings can return without regenerating missing/corrupt images.
Operator exports retain a shared job lock through their final manifest.

An image-bearing final SDK envelope is committed before upload. Delivery-only
supervision retains the job and retries identical bytes after transient failures;
it never reenters inference for an upload retry. A fresh process checks committed
delivery before reference decoding or memory admission. The opt-in HTTP-413 path
fits verified originals plus retained inline pixels and commits any replacement
before sending it. A replay cannot add newly generated images to an immutable
body. Local tests cover receiver acceptance ambiguity, restart, all committed
states and damaged records; deployed callback behavior still needs a live check.

The CLI journals bounded output-only response bytes before local decoding, so
unsupported codecs do not discard siblings. It can decode or resume a captured
response without credentials or another status request. A private original or
outbox export is an operator recovery path, not an HTTP image-download endpoint.

Series reconciliation requires accepted endpoint/job/batch/settings ownership.
It refreshes newer saved frames before selection and after asynchronous dispatch
gates. Receipt-first collection restores verified plan/edit metadata; default
placeholder settings are explicitly unknown. Same-seed comparison jobs remain
separate, including saved-original warnings from older attempts of one cell.
Storage-mode changes serialize with writes, and newer draft work remains queued
after an older autosave fails. [UI regression map](VERIFICATION.md#current-recovery-and-editing-coverage).

## Offload and estimated use on 24 GiB

With `CPU_OFFLOAD=text_encoder`, the worker keeps the transformer and VAE on the GPU and stages the text encoder there for conditioning. All three components are on the GPU during that phase. The worker moves the encoder back to CPU before denoising. With `CPU_OFFLOAD=model`, component placement changes by phase. The estimates below show how a small request might fit on a 24 GiB GPU with model offload. Actual fit depends on the workload and available memory. [Worker placement](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/main/qwen_worker/runtime.py)

The WebUI estimates below use one 512×512 output, the prompt “A vase,” no references, CFG 1, and prefix KV enabled.

| Offload | Estimated peak | Estimate with 3 GiB safety |
| --- | ---: | ---: |
| `text_encoder` | 33.28 GiB | 36.28 GiB |
| `model` | 20.02 GiB | 23.02 GiB |

Check `CPU_OFFLOAD` in the endpoint startup log and use the GPU's reported capacity when configuring the calculator. The worker and WebUI now default to `model` offload. The worker independently checks live available memory. [UI estimator](../src/estimates/memory.ts) · [Worker memory admission](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/main/qwen_worker/runtime.py)

## Verified VRAM and timing corrections

| Finding | Fix |
| --- | --- |
| The UI treated uncertain PNG, JPEG, and WebP delivery sizes as a reason to use sequential generation. For four 1024×1024 outputs, two square 1024 references, CFG 2, and KV on, the audited UI displayed **31.08 GiB** on an 80 GiB model-offload profile. With that simulated budget, the current worker admitted all four outputs in parallel. | The UI now predicts batching from the configured VRAM budget and displays the corresponding **66.18 GiB** buffered estimate for that example. Delivery warnings explain possible compression, resizing, or partial results. [Batch projection](../src/estimates/batching.ts) · [Output guidance](../src/estimates/output.ts) |
| Static endpoint metadata could lock the calculator to the wrong offload type. The audited sample profiles assumed `model`, and the worker originally defaulted to `text_encoder`. | Both selectors are editable. An optional endpoint hint seeds the estimate, and saved endpoint profiles take precedence. [GPU controls](../src/components/gpu-config.ts) |
| `inference_seconds` included time waiting for the pipeline lock and time spent encoding completed images. A controlled run with one second of pipeline work and seven seconds of output handling reported eight seconds. | The response now reports the sum of the pipeline calls in seconds. The job log still records wall time, lock wait, pipeline time, and encoding time. [Worker timings](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/main/qwen_worker/service.py) |
| The VRAM harness checked source hashes from an older Diffusers revision and aborted with the current pin. Production's hard transport ceiling also defeated the harness's relaxed output limit. | The fixture and report now use the worker's Diffusers revision. The benchmark child relaxes the transport ceiling for its runs so output fitting cannot truncate the planned workload. [Benchmark harness](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/main/scripts/benchmark_vram.py) · [Diffusers revision](https://github.com/huggingface/diffusers/commit/da1d3829cf08d4f329b526d89e17cc035c049d8d) |

## Where the VRAM model needs calibration

- **Conditioning uses the transformer token grid.** A square 1024 reference contributes 4,096 transformer positions and 1,024 language-model image slots. The estimator charges the larger count to the encoder. The worker already tokenizes the prompt in positional preflight. Reuse those counts and budget vision processing separately. Prompt-byte bounds are especially loose for long text. [Memory heuristic](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/main/qwen_worker/memory.py) · [Preflight](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/main/qwen_worker/preflight.py)
- **CFG denoising sums full temporary activation budgets for consecutive passes.** Both prefix caches can be live, but the positive and negative transformer calls run one after the other. Budget the live caches and each branch's own peak workspace. Distinguish initial prefix prefill from later cached steps. [Pinned CFG pipeline](https://github.com/huggingface/diffusers/blob/da1d3829cf08d4f329b526d89e17cc035c049d8d/src/diffusers/pipelines/qwenimage21/pipeline_qwenimage21.py#L703-L766)
- **Decode inherits the whole denoising allowance plus 16 bytes per pixel.** Prefix KV remains live into decode. The VAE has its own workspace and uses slicing and optional tiling. Model the tensors that survive the transition and measure the VAE peak separately. [Memory heuristic](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/main/qwen_worker/memory.py) · [Pinned VAE call](https://github.com/huggingface/diffusers/blob/da1d3829cf08d4f329b526d89e17cc035c049d8d/src/diffusers/pipelines/qwenimage21/pipeline_qwenimage21.py#L767-L791)
- **Sequential offload uses the whole-model budget.** The worker and calculator reserve the same component weights for both methods, although sequential offload stages submodules. Measure both policies before assigning a different budget. [Phase placement](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/main/qwen_worker/runtime.py)

The worker continues to use its conservative admission allowances while these phase peaks remain unmeasured. The checked-in comparison has 48 analytical cases and zero measured GPU peaks. It covers Base with text-encoder offload. A useful calibration workload for 24 GiB is Base or Turbo with the endpoint's actual offload mode, representative reference counts, and peak allocated and reserved VRAM per phase. [Benchmark guide](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/main/docs/VRAM_MEASUREMENT.md)

## Model size and sampling

The pinned Base and Turbo checkpoints each contain about **30.21 GiB of parameter data at BF16**. The diffusion transformer accounts for 13.25 GiB, the text and vision encoder for 16.33 GiB, and the VAE for 0.63 GiB. Base stores its VAE in FP32 and Turbo stores it in BF16, as verified from their weight headers. The worker loads both in BF16. With `CPU_OFFLOAD=model`, different components occupy the GPU in successive phases. This explains why a 24 GiB GPU can complete some requests. Reference caches, batch size, activations, and decoder workspace determine whether a particular job fits. [Base checkpoint](https://huggingface.co/Qwen/Qwen-Image-2.1/tree/790c92633540aa0cb11d9abf19eb46d861714758) · [Turbo checkpoint](https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo/tree/fc13ba1986fcb905854dc8de2f52eee395f49b5b)

| Model | Current behavior | Comparison to run |
| --- | --- | --- |
| Base | The WebUI initializes the step field to 8 and sends that value. The worker defaults to 40 when the field is omitted. | Compare 8 with the ComfyUI workflow's 25 and Qwen's 40 at CFG 1. Score text legibility and reference fidelity alongside latency. [WebUI defaults](../src/api/contract.ts) · [Step selector](../src/components/settings.ts) · [Qwen Base examples](https://huggingface.co/Qwen/Qwen-Image-2.1) · [ComfyUI workflow](https://docs.comfy.org/tutorials/image/qwen/qwen-image-2-1) |
| Turbo | The checkpoint supplies its own distilled eight-step schedule. Passing a step count alone leaves that schedule in effect. | Use the native eight-step schedule and CFG 1 as the fast baseline. [Qwen Turbo schedule](https://huggingface.co/Qwen/Qwen-Image-2.1-Turbo#sampling) |

## Deferred worker experiments from the earlier research

These are retained research proposals, not implemented recovery fixes or new
measurements from the completed validity audit. Published timings below refer to
different runtimes/hardware and are not forecasts for the recorded endpoints.

1. **Release the prefix key/value (KV) caches when denoising finishes.** The pinned pipeline holds them through VAE decoding. Each square reference prepared at 1024 adds 4,096 tokens and about **2 GiB** of BF16 cache per output in the physical batch, per active guidance branch. Releasing the caches before decode can reduce the decode peak. Measure peak allocated VRAM separately for denoising and decoding, and compare output pixels with a fixed seed. If denoising is the limiting phase, test preparing the same reference at 512 with the output canvas still at 2K. Its cache contribution drops to **0.5 GiB**, with a possible loss of fine reference detail. [Pinned cache and decode code](https://github.com/huggingface/diffusers/blob/da1d3829cf08d4f329b526d89e17cc035c049d8d/src/diffusers/pipelines/qwenimage21/pipeline_qwenimage21.py#L703-L791)
2. **Reuse conditioning across rerolls and edits.** The current worker reuses prompt embeddings and reference VAE encodings across outputs within one job. SGLang also caches conditioning across requests, with a 512 MiB limit per executor. Try a bounded CPU cache on a warm worker. Key entries by the checkpoint, preprocessing settings, and actual ordered reference content, plus prompt text for prompt-dependent entries. Test an identical reroll, a changed prompt with the same reference, and a different reference of the same dimensions. Measure conditioning time and verify cache hits preserve seeded output. [Worker conditioning code](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/deedfcec1b6e5056127837d4fac9a6a51b249619/qwen_worker/conditioning.py) · [SGLang conditioning cache](https://github.com/sgl-project/sglang/blob/main/docs/docs/sglang-diffusion/caching-acceleration.mdx)
3. **Evaluate Cache-DiT for Base.** A community RTX 4090 benchmark measured 40-step text-to-image wall time falling from **23.37 to 9.28 seconds at 1024²** and **97.89 to 35.84 seconds at 2048²**. Cache-DiT skips some denoising work and changes the output. The author timed two runs per setting at 1K and one per setting at 2K. Reproduce on the deployment GPU and test exact text, subject identity, and transparency before offering it as a speed mode. [RTX 4090 results and quality comparison](https://github.com/cyysky/qwen-image-2.1/blob/main/RESULTS.md)
4. **Benchmark compiled attention independently.** Diffusers supports a compiled FlexAttention path for Qwen's prefix processing. Its uncompiled path can exhaust memory at high resolution. Separately, vLLM-Omni measured **6.04 seconds** with compilation and CUDA graphs against **7.74 seconds** with Diffusers on an H200 at 1024² and 50 steps. That comparison changed serving stacks. Test compilation in the existing worker with model offload enabled, and record cold-start cost separately from warm latency. [Diffusers FlexAttention](https://huggingface.co/docs/diffusers/en/api/pipelines/qwenimage21#faster-attention-with-flex_attention) · [vLLM-Omni measurements](https://github.com/vllm-project/vllm-omni/blob/main/recipes/Qwen/Qwen-Image-2.1.md)

5. **Choose the largest batch that fits.** The worker currently chooses between the full batch and one output at a time. The four-output reference example above admitted two outputs under a simulated 48 GiB memory budget. Running `2+2` would reduce four pipeline calls to two and preserve the seed sequence. Benchmark latency and throughput on the GPU. [Batch grouping](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/main/qwen_worker/service.py)
6. **Capture only the final pre-normalization encoder output.** The encoder retains all hidden states for a consumer that reads only the last one. Capture that output directly and compare embeddings for text and image prompts before deploying. [Pinned encoder path](https://github.com/huggingface/diffusers/blob/da1d3829cf08d4f329b526d89e17cc035c049d8d/src/diffusers/pipelines/qwenimage21/pipeline_qwenimage21.py#L293-L319)
7. **Move final CPU output fitting outside the inference lock.** Compression and resizing can repeat inside the same lock that protects the GPU pipeline. Keep any per-pass delivery check needed to stop wasteful sequential generation, and release the lock for final CPU-only fitting. [Service lifecycle](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/main/qwen_worker/service.py) · [Transport fitting](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/main/qwen_worker/transport.py)

## Live Turbo test plan — pending execution

The earlier multi-card 24/32/48-GB proposal is superseded by the recorded operating
scope: two existing serverless endpoints, maximum one worker each, nominal
48-GB GPU selection (A40/A6000 where available). **Only GPU selection and log
inspection are authorized endpoint operations.** Preserve worker counts, idle
policy, FlashBoot, environment, volumes, cache selection, image and timeouts.
This runbook and the documentation refresh do not launch a paid campaign.
The earlier **60-minute / $2** campaign caps remain limits, not a price forecast.

### Preflight with existing settings

1. Read the selected endpoint's health/configuration and startup logs. Record Base
   `as53m6a03455tj` versus Turbo `kvvrwkisxhk8h7`, actual allocated SKU/UUID, source
   fingerprint and image digest, model/revision, offload and memory. A pool name
   is not proof of an allocated GPU. Do not assume the local worker fixes have
   reached that image.
2. Use the existing LXC deployment; record its served config and asset hash.
   Its 2026-12-03 evidence already shows nominal 48-GiB defaults for both models.
   Recheck served values and saved browser overrides before a live run. Compare
   worker startup memory separately. [Profile preflight](../deploy/lxc/README.md#gpu-profile-preflight).
3. Verify the configured recovery directory and its mount lifecycle without
   changing settings. If the new image cannot start with the existing storage,
   report that prerequisite rather than silently changing endpoint environment
   or storage. Leave optional 413 repacking at its existing setting.
4. Prepare fixed image hashes, ordered references, prompts, explicit seeds and
   exact request bodies locally. Keep request bodies within 10,000,000 bytes.
   Use native Turbo eight steps and the existing deployed inference settings.
5. Read actual current rates and budget before any separately authorized launch.
   The old third-party timing/price projections are not measurements of these
   endpoints. Include startup, idle, failed attempts and the configured lifecycle
   in the 60-minute/$2 limits; do not change worker policy to enforce a cap.

### Small-to-large execution order

| Case | Request | Acceptance evidence |
| --- | --- | --- |
| `SMOKE-512` | One 512² PNG, no references, seed 42, `A red cube on a white table, studio photograph.` | Accepted ID, terminal status, one decoded image, actual seed/dimensions and worker source/model. |
| `S10-B` | Ten 512² images, four/request, seeds 41000–41009, fixed `ORBIT 23` product-shot prompt. | Exactly `(41000,4)`, `(41004,4)`, `(41008,2)`; record physical route, all delivered seeds and first/last visible times. |
| `S10-A` | The same ten seeds/prompt, one image/request, only if budget reserve remains. | Ten accepted jobs; compare actual delivered count, total billed window and throughput to B. |
| `E512-N1`, then `E512-N4` | 1024² output, two fixed references prepared at 512, one then four outputs. | Admission, actual route, response fitting, count, dimensions, alpha and measured allocator peaks. |
| `R512-N1`, then `R512-N4` | Optional ten-reference 1024² pressure case, references prepared at 512. | Begin with one output; attempt four only if the prior result and remaining budget justify it. Skip first when constrained. |

Run the smoke before larger cases. The reference cases use the same two fixed
pictures and order on each permitted 48-GB GPU. A guard rejection is a recorded
outcome; it is not permission to disable the guard or change offload. Record any
partial delivery, failed decode, timeout, replacement or OOM instead of counting
only successful images. For an ambiguous submit, retain the original ID/receipt,
inspect the endpoint, and do not automatically submit again.

Use observed `T1`, `T2` and `T4` to compare `10 × T1` with `2 × T4 + T2`.
Compute costs from actual rates and billed intervals rather than the superseded
cross-runtime estimates. Keep queue time, pipeline time, encoding time and client
wall time separate. Per-job cost allocations are estimates if billing is at worker
level. Label each run as a single observation rather than p50/p95 evidence.

Retain `manifest.json`, `jobs.csv`, image hashes/identities, sanitized logs,
delivery metadata and actual allocated/reserved peaks. Report predicted route
separately from actual route and allocator peaks separately from device-wide
memory. Use existing finish/cancel controls for accepted work when stopping; do
not change worker-count or idle settings. Preserve reserve for the configured
lifecycle. If respecting the caps requires changing another setting, leave that
campaign unstarted and report the constraint.

The full 48-case Base benchmark, actual OS-IME/device testing, 2K transparency,
provider cancellation/billing, and fidelity/throughput comparisons remain separate
unexecuted work. CPU/browser fixture passes are preflight evidence, not their
substitute. [Worker measurement protocol](https://github.com/DodoBird-debian/qwen-image-2.1-worker/blob/main/docs/VRAM_MEASUREMENT.md)

## Remaining delivery and browser work

1. **Offer exact-size downloads beyond the inline cap.** Store original outputs in private object storage keyed by job and seed. Return short-lived signed links plus inline previews, with explicit cleanup and expiry. Independently benchmark an alpha-preserving WebP fallback for transparent requests to measure how often it can avoid JPEG flattening.
2. **Stream large browser exports.** Move ZIP assembly off the UI thread and stream entries to disk where supported. Offer bounded split archives elsewhere. The current 100 MB cap still requires simultaneous allocations for selected images and the archive. [Archive assembly](../src/export/archive.ts)
3. **Measure fidelity, throughput, and cancellation on Base and Turbo.** In a later campaign, test high-entropy transparent PNG inputs and a controlled cancellation. Compare retained count, dimensions, alpha, and p50/p95 inference and encoding time at the same seeds, dimensions, and payload cap.

## Source observations

The two November reviews retain their original examples and test counts. [VRAM and inference review](https://github.com/DodoBird-debian/qwen-web-ui/blob/a331cf51388069b7929faa30ac56231c74619d31/docs/vram-inference-audit-astra62.md) · [Frozen API and inference review](https://github.com/DodoBird-debian/qwen-web-ui/blob/a331cf51388069b7929faa30ac56231c74619d31/docs/frozen-api-and-inference-astra62.md)

### Per-image delivery outcomes

The WebUI accepts `delivery.seeds` entries with exact string seeds, generation
and return flags, recovery availability, and a reason for omission. It validates
these against returned image multiplicity, known request ranges and summary counts. It maps random-seed single batches by
the returned seed manifest and labels saved omissions with recovery guidance.
Series continuation rechecks saved bytes and accepted cell identity before
selecting new work. An applicable saved-original warning names the settings and
original job; only explicit regeneration creates another paid job. Legacy worker responses remain accepted.
