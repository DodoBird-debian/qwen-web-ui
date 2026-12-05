# Selected WebUI features

Documentation refreshed **2026-12-05**. These are implemented workflows, despite
the historical filename. They use the shared worker request schema and understand
current partial/fitted responses; they do not assume every frozen delivery
guarantee. The WebUI builds edit guides, composites masked results, and prepares
downloads in the browser. [Current verification and limits](docs/VERIFICATION.md).

## Clearer editing modes

Choose **Create** for a new image or **Edit** for **Whole image**, **Paint an area**, or **Extend edges**. Dropping an image on the Create workspace gives you a choice between adding a reference and editing the image. In Whole image, **Match source** shows the legal output dimensions, with an adjustment label when the source must be rounded or scaled. It changes the canvas size when selected.

For painting or extending, the prepared source uses image 1 and the coloured guide uses image 2. Both can be inspected before submission. The remaining reference slots are shown beside the upload control, and reference aliases and ordering are editable. [Editing and reference bindings](src/app.ts) · [Edit preparation](src/editor/prepare-edit.ts)

## Simpler run controls

The composer shows the image and request counts. For example, a 10-image series can show **10 images · 3 requests (4 + 4 + 2)**. **Run options** contains request grouping and comparison controls. **Technical details** contains the VRAM estimate and profile, offload, KV cache, payload size, and request JSON. Inline validation reports request blockers. The VRAM estimate describes possible work within each request.

During a series, **Finish current request** leaves the accepted request running and stops the remaining queue. **Cancel current request** asks RunPod to cancel the accepted request and also stops the queue. The activity panel shows the job ID and cancellation status. [Run controls](src/components/run-controls.ts) · [Activity](src/components/generation-activity.ts)

## Results built for iteration

Each result offers **Edit this image**, **Use as reference**, and **Download image**. Masked edits and extensions use the local composite for these actions. The browser preserves pixels outside the local mask. The raw worker result remains available to inspect, download, or edit explicitly. **More actions** contains **Reuse settings and seed**, export options, and metadata. Select several results to download a ZIP or contact sheet. [Results](src/components/results.ts) · [Inspector](src/inspection/viewer.ts)

## Draft recovery

Enable browser storage to save a draft after editing settles. **Restore draft** recovers prompts, settings, run options, references, source, and painted regions. **Discard draft** clears the saved draft. Drafts have separate storage from named projects and job history. Restoration loads the editor and waits for you to start generation. API keys stay in tab memory. [Draft recovery](src/components/draft-recovery.ts) · [Browser storage](src/storage/indexeddb.ts)

An older failed autosave still schedules an attempt for a newer edit. An unchanged
failed draft offers **Retry saving draft** instead of repeatedly retrying in a
loop. Enabling browser storage serializes migration with concurrent saves, and a
failed durable transition retains the newest session bytes while reporting failure.
Project restoration prepares candidate source/mask content before replacing the
current unsaved editor.

## Resume a series

With browser storage enabled, **Saved series** keeps the original plan, endpoint, accepted job IDs, and links to results. Reopen a series to see its grid. **Check accepted job** polls the original job. **Continue missing images** asks for confirmation before submitting cells that were never sent or were omitted from a completed response. **Retry failed images** confirms that a retry creates a new job.

A request with unconfirmed acceptance blocks continuation. Review that endpoint in RunPod, then enter the accepted job ID or explicitly skip the unconfirmed slots. The WebUI keeps those slots visible and checks for updates from other tabs before sending another request for the same series. [Series checkpoints](src/generation/series-checkpoint.ts) · [Submission guard](src/generation/submission-guard.ts)

Reopening reconciles stale checkpoints with newer saved frames by accepted
job/request/cell identity, then checks again after asynchronous pre-submit work.
Checking a receipt first restores its verified plan/model/edit metadata. Images
with the same seed under different settings stay separate. Saved-original
warnings name the actual cell settings and original job, including older accepted
attempts of that same cell.

## Received images and recovery

A browser decode error keeps the received bytes and offers download and local
retry, including a job with no successful previews. Local retry does not create
another generation request. Explicit retrieval uses the original accepted job ID.
Duplicate or inconsistent response identities retain an inspectable response
capture and healthy unique siblings under a protocol error. Routine history
retention protects decoded, pending and captured output until explicit deletion.

Inspector controls resolve current cell/job/image identity after result recovery
or reorder. Contact sheets offer bounded pages preserving comparison columns or
explicit compact wrapping; page ZIPs include ordered labels and metadata.

## Compare prompt variants

Choose **Prompt variants** in **Run options** and enter one `name | instruction` per line. Each variant appends its instruction to the optional shared prompt. Variants share the seed, source, references, and settings, with one request per variant. Preview the prepared prompts before running. Result cards retain the variant names and the exact prompts used. [Generation plan](src/generation/plan.ts)

## Export multiple crops and sizes

Open **More actions** on a result and choose **Export crops and sizes**. The dialog previews the crop boundary and encoded file for each output. Set one shared focus or override it per output. Edit each format and size, and explicitly enable flattening for a JPEG crop that contains transparency. **Download crop set ZIP** includes the files and a manifest with actual dimensions, format, byte size, crop coordinates, and alpha handling. The WebUI checks the set size before assembling the archive. [Crop export](src/export/crop-set.ts) · [Encoder](src/export/encode.ts)

JPEG transparency is checked on the rendered crop, so transparent margins removed
by trimming do not block an opaque result. Reference preparation validates both
the requested format and the encoded header before enabling Apply, preserves the
original on rejection, and releases rejected or abandoned resources. Mask imports
apply pixel/dimension admission before native decode. Mention suggestions retain
their owning field/range and do not intercept composing keys.
