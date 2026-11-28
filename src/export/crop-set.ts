import { button, bytesLabel, download, node } from "../lib/dom";
import { LatestPreview } from "../resources/latest-preview";
import { createArchive, MAX_ARCHIVE_BYTES } from "./archive";
import { encodeExport, focusCrop, safeFilename, validateExportSize,
  type EncodedExport, type ExportFormat } from "./encode";

function focusControls(label: string) {
  const fieldset = node("fieldset", "crop-focus");
  fieldset.append(node("legend", "", label));
  const axes = ["Horizontal", "Vertical"].map(axis => {
    const field = node("label", "field", axis);
    const input = node("input");
    input.type = "range";
    input.min = "0";
    input.max = "100";
    input.value = "50";
    field.append(input);
    fieldset.append(field);
    return input;
  });
  return {
    fieldset,
    value: () => ({ x: axes[0].valueAsNumber / 100, y: axes[1].valueAsNumber / 100 }),
  };
}

type Variant = {
  fieldset: HTMLFieldSetElement;
  frame: HTMLElement;
  boundary: HTMLElement;
  preview: HTMLImageElement;
  status: HTMLElement;
  read: () => { name: string; width: number; height: number; format: ExportFormat;
    focus: { x: number; y: number } };
};

export function openCropSet(source: Blob, name: string) {
  const opener = document.activeElement as HTMLElement | null;
  const dialog = node("dialog", "export-dialog crop-set-dialog");
  const title = node("h2", "", "Export crops and sizes");
  title.id = "crop-set-title";
  dialog.setAttribute("aria-labelledby", title.id);
  const close = button("Close", () => dialog.close(), "text-button");
  const global = focusControls("Shared crop focus");
  const jpeg = node("label", "field", "Flatten transparency for JPEG");
  const flatten = node("input");
  flatten.type = "checkbox";
  jpeg.prepend(flatten);
  const backgroundLabel = node("label", "field", "JPEG background");
  const background = node("input");
  background.type = "color";
  background.value = "#ffffff";
  backgroundLabel.append(background);
  const list = node("div", "crop-variants");
  const status = node("p", "notice");
  status.setAttribute("role", "status");
  const jpegWarning = node("p", "notice", "JPEG flattens transparent pixels when flattening is enabled. PNG and WebP retain alpha.");
  const actions = node("div", "button-row");
  dialog.append(title, close, global.fieldset, list, jpeg, backgroundLabel, jpegWarning, status, actions);
  document.body.append(dialog);

  let rows: Variant[] = [];
  let bounds: { x: number; y: number; width: number; height: number } | undefined;
  let encoded: { filename: string; result: EncodedExport }[] | undefined;
  const sourceUrl = URL.createObjectURL(source);
  const previewUrls: string[] = [];
  const save = button("Download crop set ZIP", async () => {
    if (!encoded) return;
    const files = encoded;
    save.disabled = true;
    try {
      const zip = await createArchive(files.map(({ filename, result }) => ({
        name: filename, blob: result.blob,
        metadata: {
          width: result.width, height: result.height, mimeType: result.blob.type,
          bytes: result.blob.size, crop: result.trimmed,
          alpha: result.hasAlpha ? (result.blob.type === "image/jpeg" ? "flattened" : "retained") : "opaque",
        },
      })));
      if (dialog.open && encoded === files) download(zip, `${safeFilename(name)}-crops.zip`);
    } finally {
      if (encoded === files) save.disabled = false;
    }
  });
  const add = button("Add size", () => {
    addVariant(`Size ${rows.length + 1}`, 640, 480, "webp");
    invalidate();
    rows.at(-1)?.fieldset.querySelector("input")?.focus();
  }, "text-button");
  actions.append(add, save);

  function addVariant(label: string, width: number, height: number, format: ExportFormat) {
    const fieldset = node("fieldset", "crop-variant");
    fieldset.append(node("legend", "", "Output"));
    const fields = node("div", "crop-variant-fields");
    const field = (label: string, initial: string, type: string) => {
      const wrapper = node("label", "field", label);
      const input = node("input");
      input.type = type;
      input.value = initial;
      if (type === "number") {
        input.min = "1";
        input.max = "16384";
      }
      wrapper.append(input);
      fields.append(wrapper);
      return input;
    };
    const nameInput = field("Name", label, "text");
    nameInput.maxLength = 80;
    const w = field("Width", String(width), "number");
    const h = field("Height", String(height), "number");
    const formatLabel = node("label", "field", "Format");
    const formats = node("select");
    for (const type of ["png", "webp", "jpeg"]) {
      const option = node("option", "", type.toUpperCase());
      option.value = type;
      formats.append(option);
    }
    formats.value = format;
    formatLabel.append(formats);
    fields.append(formatLabel);
    const overrideLabel = node("label", "field", "Override shared focus");
    const override = node("input");
    override.type = "checkbox";
    overrideLabel.prepend(override);
    const focus = focusControls("This output’s focus");
    focus.fieldset.hidden = true;
    override.addEventListener("input", () => { focus.fieldset.hidden = !override.checked; });
    const previewRow = node("div", "crop-previews");
    const frame = node("div", "crop-frame checkerboard");
    const original = node("img");
    original.src = sourceUrl;
    original.alt = "Source with proposed crop boundary";
    const boundary = node("span", "crop-boundary");
    frame.append(original, boundary);
    const preview = node("img", "crop-output checkerboard");
    preview.alt = "Encoded crop preview";
    preview.hidden = true;
    previewRow.append(frame, preview);
    const detail = node("p", "subtle");
    const row: Variant = { fieldset, frame, boundary, preview, status: detail,
      read: () => ({
        name: nameInput.value, width: w.valueAsNumber, height: h.valueAsNumber,
        format: formats.value as ExportFormat,
        focus: (override.checked ? focus : global).value(),
      }),
    };
    const remove = button("Remove size", () => {
      if (rows.length <= 1) return;
      rows = rows.filter(item => item !== row);
      fieldset.remove();
      invalidate();
      add.focus();
    }, "text-button crop-remove");
    fieldset.append(fields, overrideLabel, focus.fieldset, previewRow, detail, remove);
    list.append(fieldset);
    rows.push(row);
  }

  const task = new LatestPreview<{ filename: string; result: EncodedExport }[]>({
    async encode(signal) {
      if (!bounds) throw new Error("The source image could not be opened.");
      validateExportSize(bounds.width, bounds.height);
      const variants = rows.map(row => row.read());
      variants.forEach(item => validateExportSize(item.width, item.height));
      if (variants.reduce((pixels, item) => pixels + item.width * item.height, 0) > 40_000_000)
        throw new Error("This set exceeds 40 million output pixels. Reduce dimensions or remove a size.");
      const files: { filename: string; result: EncodedExport }[] = [];
      let bytes = 0;
      for (const item of variants) {
        const result = await encodeExport(source, {
          ...item, trim: false, quality: 92, background: flatten.checked ? background.value : undefined,
        }, signal);
        bytes += result.blob.size;
        if (bytes > MAX_ARCHIVE_BYTES)
          throw new Error("This set exceeds the 100 MB browser ZIP limit. Reduce dimensions or remove a size.");
        files.push({ filename: `${safeFilename(item.name)}.${result.blob.type.split("/")[1]}`, result });
      }
      return files;
    },
    pending: () => { status.textContent = "Encoding crop previews…"; },
    ready: files => {
      encoded = files;
      files.forEach(({ result }, index) => {
        const row = rows[index];
        const url = URL.createObjectURL(result.blob);
        previewUrls.push(url);
        row.preview.src = url;
        row.preview.hidden = false;
        row.status.textContent = `${result.width} × ${result.height} · ${result.blob.type} · ${bytesLabel(result.blob.size)}` +
          (result.hasAlpha && result.blob.type === "image/jpeg" ? " · alpha flattened" : "");
      });
      status.textContent = `${files.length} crop${files.length === 1 ? "" : "s"} ready.`;
      save.disabled = false;
    },
    discard: () => {},
    error: error => { status.textContent = error instanceof Error ? error.message : String(error); },
  });

  function invalidate() {
    encoded = undefined;
    save.disabled = true;
    add.disabled = rows.length >= 8;
    previewUrls.splice(0).forEach(url => URL.revokeObjectURL(url));
    jpegWarning.hidden = !rows.some(row => row.read().format === "jpeg");
    jpeg.hidden = backgroundLabel.hidden = jpegWarning.hidden;
    background.disabled = !flatten.checked;
    for (const row of rows) {
      row.fieldset.querySelector<HTMLButtonElement>(".crop-remove")!.disabled = rows.length === 1;
      row.preview.hidden = true;
      row.preview.removeAttribute("src");
      row.status.textContent = "";
      row.boundary.hidden = true;
      if (!bounds) continue;
      row.frame.style.aspectRatio = `${bounds.width} / ${bounds.height}`;
      const { width, height, focus } = row.read();
      if (!(Number.isInteger(width) && Number.isInteger(height) &&
        width > 0 && height > 0 && width <= 16384 && height <= 16384 && width * height <= 20_000_000)) continue;
      const rect = focusCrop(bounds, width, height, focus);
      const x = (value: number) => `${100 * value / bounds!.width}%`;
      const y = (value: number) => `${100 * value / bounds!.height}%`;
      Object.assign(row.boundary.style, { left: x(rect.x), top: y(rect.y), width: x(rect.width), height: y(rect.height) });
      row.boundary.hidden = false;
    }
    if (bounds) task.invalidate();
  }
  addVariant("Square", 1024, 1024, "png");
  addVariant("Portrait", 900, 1200, "webp");
  addVariant("Preview", 480, 320, "webp");
  dialog.addEventListener("input", invalidate);
  dialog.addEventListener("close", () => {
    task.close();
    URL.revokeObjectURL(sourceUrl);
    previewUrls.forEach(url => URL.revokeObjectURL(url));
    dialog.remove();
    if (opener?.isConnected) opener.focus();
  }, { once: true });
  invalidate();
  dialog.showModal();
  status.textContent = "Opening source image…";
  void createImageBitmap(source).then(bitmap => {
    bounds = { x: 0, y: 0, width: bitmap.width, height: bitmap.height };
    bitmap.close();
    if (dialog.open) invalidate();
  }).catch(() => { status.textContent = "The source image could not be opened."; });
}
