import { button, download, node, toast } from "../lib/dom";
import { json } from "../api/json";
import { nextSeed } from "../api/contract";
import { missingImageMessage, missingImageStatus } from "../api/delivery";
import type { ResultImage, SavedJob } from "../api/jobs";
import type { InspectItem } from "../inspection/viewer";
import { hasKnownRequest } from '../api/request-metadata';
type ImageVariant = "raw" | "composite";
export interface ResultActions {
  reference: (image: ResultImage) => Promise<void>;
  inpaint: (image: ResultImage, variant: ImageVariant) => Promise<void>;
  reuse: (job: SavedJob, seed?: string) => Promise<void>;
  recover?: (job: SavedJob, refresh?: boolean) => Promise<void>;
}
export interface CollectionCell {
  id: string;
  label: string;
  seed?: string;
  status: string;
  job?: SavedJob;
  result?: ResultImage;
  error?: string;
}
export class ResultsPanel {
  private cards = new Map<
    string,
    { key: unknown[]; card: HTMLElement; urls: string[] }
  >();
  private inspect: (InspectItem & { cellId: string })[] = [];
  private syncCount = () => {};
  private selected = new Set<string>();
  private collectionId = "";
  private exportVariant = "raw";
  constructor(private root: HTMLElement) {}
  show(job: SavedJob, actions: ResultActions) {
    let cells: CollectionCell[] = (job.results || []).map((result, i) => ({
      id: result.id || `${job.id}:${i}`, label: `Image ${i + 1}`, status: "completed", job, result,
    }));
    for (let i = cells.length; i < job.input.num_images; i++)
      cells.push({ id: `${job.id}:omitted-${i}`, label: `Not returned ${i + 1}`,
                   status: "omitted", job, error: "This image was not returned. It was not automatically retried." });
    if (hasKnownRequest(job) && /^\d+$/.test(job.input.seed) &&
        Number.isInteger(job.input.num_images) && job.input.num_images >= 1 && job.input.num_images <= 4) {
      const seeds = Array.from({ length: job.input.num_images }, (_, i) => nextSeed(job.input.seed, i));
      const received = new Map(cells.filter((cell) => cell.result).map((cell) => [cell.result!.seed, cell]));
      if (received.size === job.results?.length && [...received.keys()].every((seed) => seeds.includes(seed)))
        cells = seeds.map((seed, i) => received.has(seed)
          ? { ...received.get(seed)!, label: `Image ${i + 1}` }
          : { id: `${job.id}:omitted-${i}`, label: `Image ${i + 1} · Seed ${seed}`, seed,
              status: missingImageStatus(job, seed), job, error: missingImageMessage(job, seed) });
    }
    if (job.deliverySeeds?.length && !job.protocolError && new Set(job.results?.map(image => image.seed)).size === (job.results?.length ?? 0)) {
      cells = job.deliverySeeds.map((entry, index) => {
        const result = job.results?.find(image => image.seed === entry.seed);
        return { id: `${job.id}:seed:${entry.seed}`, label: `Image ${index+1} · Seed ${entry.seed}`, seed: entry.seed,
          status: result ? "completed" : missingImageStatus(job, entry.seed), job, result,
          error: result ? undefined : missingImageMessage(job, entry.seed) };
      });
    }
    for (const seed of new Set([...(job.returnedSeeds ?? []), ...(job.pendingResults?.map(image => image.seed) ?? [])])) {
      if (cells.some(cell => cell.seed === seed || cell.result?.seed === seed)) continue;
      const cell: CollectionCell = { id: `${job.id}:received:${seed}`, label: `Received image · Seed ${seed}`, seed,
        status: missingImageStatus(job, seed), job, error: missingImageMessage(job, seed) };
      const placeholder = cells.findIndex(existing => !existing.result && !existing.seed);
      if (placeholder < 0) cells.push(cell); else cells[placeholder] = cell;
    }
    this.showCollection(
      job.id,
      cells,
      actions,
    );
  }
  showCollection(
    id: string,
    cells: CollectionCell[],
    actions: ResultActions,
    columns?: number,
  ) {
    for (const [key, cached] of this.cards) {
      if (id !== this.collectionId || !cells.some((c) => c.id === key)) {
        cached.urls.forEach((u) => URL.revokeObjectURL(u));
        this.cards.delete(key);
      }
    }
    const content = document.createDocumentFragment();
    if (id !== this.collectionId) {
      this.collectionId = id;
      this.selected = new Set(cells.map((c) => c.id));
    }
    this.root.classList.toggle("comparison-grid", !!columns);
    this.root.classList.toggle("single-result", cells.length === 1);
    this.root.style.setProperty("--grid-columns", String(columns || 2));
    const available = cells.filter((c) => c.result && c.job);
    this.inspect = available.map((c) => ({
      cellId: c.id,
      result: c.result!,
      job: c.job!,
      label: c.label,
    }));
    const toolbar = node("div", "collection-toolbar");
    toolbar.append(
      node(
        "strong",
        "",
        cells.some(cell => cell.job?.protocolError)
          ? `${available.length} verified images · captured response needs inspection`
          : `${available.length} / ${cells.length} images received`,
      ),
    );
    const count = node("span", "subtle");
    const syncCount = () =>
      (count.textContent = `${available.filter((c) => this.selected.has(c.id)).length} selected`);
    this.syncCount = syncCount;
    syncCount();
    const variant = node("select");
    variant.setAttribute("aria-label", "Batch export variant");
    for (const v of ["raw", "composite"]) {
      const o = node(
        "option",
        "",
        v === "raw" ? "Raw exports" : "Composite exports (raw if none)",
      );
      o.value = v;
      variant.append(o);
    }
    variant.value = this.exportVariant;
    variant.onchange = () => {
      this.exportVariant = variant.value;
    };
    toolbar.append(
      count,
      variant,
      button(
        "Select all",
        () => {
          cells.forEach((c) => this.selected.add(c.id));
          this.root
            .querySelectorAll<HTMLInputElement>(".result-select")
            .forEach((el) => (el.checked = true));
          syncCount();
        },
        "text-button",
      ),
      button(
        "Select none",
        () => {
          this.selected.clear();
          this.root
            .querySelectorAll<HTMLInputElement>(".result-select")
            .forEach((el) => (el.checked = false));
          syncCount();
        },
        "text-button",
      ),
    );
    const picked = () => available.filter((c) => this.selected.has(c.id));
    const actualVariant = (c: CollectionCell) =>
      variant.value === "composite" && c.result?.composite
        ? "composite"
        : "raw";
    const exportBlob = (c: CollectionCell) =>
      variant.value === "composite"
        ? c.result!.composite || c.result!.blob
        : c.result!.blob;
    toolbar.append(
      button("Download selected ZIP", async () => {
        const items = picked().map((cell) => {
          const result = cell.result!;
          const job = cell.job!;
          const exported = actualVariant(cell);
          const blob = exportBlob(cell);
          const { images: _, ...input } = job.input;
          return {
            name: `qwen-${result.seed}-${exported}.${blob.type.split("/")[1]}`,
            blob,
            metadata: {
              seed: result.seed,
              jobId: job.runpodId,
              input,
              label: cell.label,
              variant: exported,
              file: {
                width: exported === "composite" ? job.inpaint?.transform.sourceWidth : result.width,
                height: exported === "composite" ? job.inpaint?.transform.sourceHeight : result.height,
                mime: blob.type,
                bytes: blob.size,
              },
              warning: job.warning,
            },
          };
        });
        if (!items.length) throw new Error("Select at least one result.");
        const { createArchive } = await import("../export/archive");
        const archive = await createArchive(items);
        download(archive, "qwen-results.zip");
      }),
      button("Contact sheet", async () => {
        const all = cells.map((c, index) => ({
          blob: c.result ? exportBlob(c) : undefined,
          label: `${c.result ? `Seed ${c.result.seed}` : c.status} · #${index + 1} · ${c.label}${c.job ? ` · job ${c.job.runpodId}` : ''}`,
          selected: this.selected.has(c.id),
        }));
        if (!all.some(item => item.selected)) throw new Error("Select at least one cell.");
        const { openContactSheet } = await import("../export/contact-dialog");
        openContactSheet(all, Math.min(10, columns || Math.ceil(Math.sqrt(all.length))), !!columns);
      }),
    );
    content.append(toolbar);
    if (cells.some(cell => cell.job && !hasKnownRequest(cell.job)))
      content.append(node('p', 'notice', 'Original request metadata is unknown. Received bytes are preserved; request defaults are not evidence of the submitted settings.'));
    for (const warning of new Set(cells.map((cell) => cell.job?.warning).filter(Boolean))) {
      const notice = node("p", "notice delivery-notice", warning);
      notice.setAttribute("role", "status");
      content.append(notice);
    }
    for (const job of new Map(cells.filter(cell => cell.job?.protocolError || cell.job?.receivedResponses?.length)
      .map(cell => [cell.job!.id, cell.job!])).values()) {
      const recovery = node('section', 'response-recovery notice');
      recovery.setAttribute('role', 'alert');
      recovery.append(node('p', '', job.protocolError || job.warning || 'An earlier received response is retained for inspection.'));
      (job.receivedResponses ?? []).forEach((response, index) => recovery.append(button(
        `Download captured response ${index + 1}`, () => download(response.blob, `received-${job.runpodId}-${index + 1}.json`))));
      content.append(recovery);
    }
    for (const c of cells) {
      const pending = c.seed ? c.job?.pendingResults?.filter(image => image.seed === c.seed) ?? [] : [];
      const key = [
        c.status,
        c.label,
        c.error,
        c.job?.id,
        c.job?.error,
        c.result?.blob,
        c.result?.composite,
        !!actions.recover && !c.job?.protocolError && (!c.result
          ? !!pending.length || c.status === 'unavailable'
          : !!c.job?.inpaint && !c.result.composite),
        ...pending.map(image => image.blob),
      ];
      const old = this.cards.get(c.id);
      if (old && key.length === old.key.length && key.every((v, i) => v === old.key[i])) {
        old.card.querySelector<HTMLInputElement>(".result-select")!.checked =
          this.selected.has(c.id);
        content.append(old.card);
        continue;
      }
      old?.urls.forEach((u) => URL.revokeObjectURL(u));
      const urls: string[] = [];
      const card = node("article", "result-card");
      this.cards.set(c.id, { key, card, urls });
      card.dataset.cellId = c.id;
      const header = node("div", "result-heading");
      const select = node("input", "result-select");
      select.type = "checkbox";
      select.checked = this.selected.has(c.id);
      select.setAttribute("aria-label", `Select ${c.label}`);
      select.onchange = () => {
        if (select.checked) this.selected.add(c.id);
        else this.selected.delete(c.id);
        this.syncCount();
      };
      header.append(
        node(
          "strong",
          "",
          c.result?.composite
            ? "Local composite"
            : c.result
              ? "Generated image"
              : c.status === 'recoverable' ? 'Received image' : c.status,
        ),
        select,
      );
      card.append(header, node("p", "result-label", c.label));
      if (!c.result || !c.job) {
        card.append(node("p", "notice", c.error || c.status));
        if (c.job && !c.job.protocolError && actions.recover && (pending.length || c.status === 'unavailable'))
          card.append(button(pending.length ? 'Retry image recovery' :
            c.job.deliverySeeds?.some(row => row.seed === c.seed && row.reason === 'recovery_unavailable')
              ? 'Check original job after repair' : 'Retrieve received image',
            () => actions.recover!(c.job!, !pending.length)));
        if (c.job && !c.job.protocolError && actions.recover && pending.length)
          card.append(button('Retrieve accepted job again', () => actions.recover!(c.job!, true), 'text-button'));
        pending.forEach((image, index) => {
          const extension = ({ 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/webp': 'webp' } as Record<string, string>)[image.mime] || 'bin';
          card.append(button(pending.length === 1 ? 'Download received bytes' : `Download received bytes (${index + 1})`,
            () => download(image.blob, `received-${image.seed}-${index + 1}.${extension}`), 'text-button'));
        });
        if (c.job)
          card.append(
            button(
              "Load request settings",
              () => actions.reuse(c.job!),
              "text-button",
            ),
          );
        content.append(card);
        continue;
      }
      const r = c.result,
        job = c.job;
      if (job.inpaint && !job.protocolError && !r.composite && actions.recover)
        card.append(button('Retry local composite', () => actions.recover!(job)));
      const open = async (v: "raw" | "composite") => {
        if (this.collectionId !== id) return;
        // Cached cards can move when an earlier pending image is recovered.
        // Resolve identity now, then keep the list and index together across
        // the viewer import, even if the displayed collection changes meanwhile.
        const items = this.inspect.map(item => ({ ...item,
          result: { ...item.result }, job: { ...item.job } }));
        const index = items.findIndex(item => item.cellId === c.id && item.job.id === job.id &&
          item.result.blob === r.blob && item.result.composite === r.composite);
        if (index < 0) return;
        const { openViewer } = await import("../inspection/viewer");
        openViewer(items, index, v);
      };
      const pair = node("div", r.composite ? "result-pair has-composite" : "result-pair");
      const preview = (blob: Blob, variant: "raw" | "composite") => {
        const figure = node("figure", `result-variant ${variant}-variant`);
        figure.append(
          node(
            "figcaption",
            "",
            variant === "raw" ? "Raw worker output" : "Local composite",
          ),
        );
        const wrap = node("div", "result-preview checkerboard");
        wrap.dataset.variant = variant;
        const img = node("img");
        const url = URL.createObjectURL(blob);
        urls.push(url);
        img.src = url;
        img.alt = `${variant === "raw" ? "Raw worker output" : "Local composite"} · ${c.label}`;
        img.loading = "lazy";
        wrap.append(img);
        wrap.tabIndex = 0;
        wrap.setAttribute("role", "button");
        wrap.setAttribute("aria-label", `Inspect ${variant} · ${c.label}`);
        wrap.onclick = () => {
          void open(variant);
        };
        wrap.onkeydown = (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            void open(variant);
          }
        };
        const controls = node("div", "button-row");
        controls.append(button(`Inspect ${variant}`, () => open(variant), "text-button"));
        figure.append(wrap, controls);
        return figure;
      };
      if (r.composite) pair.append(preview(r.composite, "composite"));
      pair.append(preview(r.blob, "raw"));
      card.append(pair);
      card.append(
        node("p", "result-seed mono", `Seed ${r.seed}`),
        node(
          "p",
          "result-label",
          `${r.width} × ${r.height} raw · ${(r.blob.size / 1_000_000).toFixed(2)} MB`,
        ),
      );
      const primary: ImageVariant = r.composite ? "composite" : "raw";
      const primaryBlob = r.composite || r.blob;
      const downloadImage = (blob: Blob, variant: ImageVariant) =>
        download(blob, `qwen-${r.seed}-${variant}.${blob.type.split("/")[1]}`);
      const row = node("div", "result-actions");
      const edit = button("Edit this image", () => actions.inpaint(r, primary));
      edit.setAttribute("aria-description", r.composite ? "Uses the local composite" : "Uses the raw worker image");
      row.append(edit,
        button("Use as reference", () => actions.reference(r), "text-button"),
        button("Download image", () => downloadImage(primaryBlob, primary), "text-button"),
      );
      const more = node("details", "result-more");
      more.append(node("summary", "", "More actions"));
      const options = node("div", "result-actions");
      const exportImage = (blob: Blob, variant: ImageVariant) => button(`Export ${variant}`, async () => {
        const { openExport } = await import("../export/dialog");
        openExport(blob, `qwen-${r.seed}-${variant}`);
      }, "text-button");
      options.append(exportImage(primaryBlob, primary),
        button("Export crops and sizes", async () => {
          const { openCropSet } = await import("../export/crop-set");
          openCropSet(primaryBlob, `qwen-${r.seed}-${primary}`);
        }, "text-button"),
        button("Reuse settings and seed", () => actions.reuse(job, r.seed), "text-button"),
        button("Download metadata", () => {
          const { images: _, ...input } = job.input;
          download(new Blob([json({
            jobId: job.runpodId,
            model: job.model,
            endpoint: job.endpoint,
            input,
            seed: r.seed,
            label: c.label,
            raw: { width: r.width, height: r.height, mime: r.mime, bytes: r.blob.size },
            composite: job.inpaint && r.composite
              ? { width: job.inpaint.transform.sourceWidth, height: job.inpaint.transform.sourceHeight,
                  mime: r.composite.type, bytes: r.composite.size }
              : undefined,
            output: job.outputMeta,
          }, true)], { type: "application/json" }), `qwen-${r.seed}-metadata.json`);
        }, "text-button"),
      );
      if (r.composite) options.append(
        button("Edit raw worker image", () => actions.inpaint(r, "raw"), "text-button"),
        button("Download raw image", () => downloadImage(r.blob, "raw"), "text-button"),
        exportImage(r.blob, "raw"),
      );
      more.append(options);
      if (c.id.startsWith("variant-"))
        more.append(node("p", "result-label", job.input.prompt));
      if (r.composite) card.append(node("p", "result-label",
        "Edit this image uses the composite. The browser preserves source pixels outside the local mask."));
      card.append(row, more);
      if (job.error) card.append(node("p", "notice", job.error));
      content.append(card);
    }
    this.root.replaceChildren(content);
  }
}
