import type { Reference } from "../references/images";
import { $, bytesLabel, button, node } from "../lib/dom";

const REFERENCE_DRAG_MIME = "application/x-qwen-reference-index";

export function renderGuides(
  root: HTMLElement,
  references: Reference[],
  insert: (index: number) => void,
  inspect: (index: number) => void,
) {
  root.replaceChildren();
  references.forEach((reference, index) => {
    const item = node("article", "reference-card guide-card");
    const image = node("img");
    image.src = reference.url;
    image.alt = reference.name;
    const info = node("div", "reference-info");
    info.append(
      node("strong", "", index === 0 ? "Source · image 1" : "Guide · image 2"),
      node("span", "filename", reference.name),
      node(
        "small",
        "",
        `${reference.width}×${reference.height} · ${bytesLabel(reference.base64.length)}`,
      ),
    );
    const actions = node("div", "button-row");
    actions.append(
      button(index === 0 ? "Inspect" : "Guide", () => inspect(index), "btn btn-sm"),
      button("Insert", () => insert(index), "btn btn-sm"),
    );
    item.append(image, info, actions);
    root.append(item);
  });
}

export function renderReferences(
  root: HTMLElement,
  references: Reference[],
  offset: number,
  actions: {
    insert: (index: number) => void;
    move: (index: number, delta: number) => void;
    remove: (index: number) => void;
    source: (index: number) => void;
    compress: (index: number) => void;
    update: (index: number, patch: { alias?: string; role?: string }) => void;
    helper: (index: number) => void;
    find: (index: number) => void;
    uses: (index: number) => number;
  },
) {
  root.replaceChildren();

  if (!references.length) {
    const empty = node("label", "refs-empty-drop");
    empty.setAttribute("for", "reference-upload");
    empty.append(
      node("strong", "", "Drop, paste, or add references"),
      node("span", "", "Up to 10 images · drag to reorder"),
      node("small", "", "PNG · JPEG · WebP"),
    );
    root.append(empty);
    return;
  }

  let dragSourceIndex: number | null = null;
  const clearDragState = () => {
    dragSourceIndex = null;
    for (const card of root.querySelectorAll<HTMLElement>(".reference-card")) {
      card.classList.remove("dragging", "drop-before", "drop-after");
    }
  };

  function openReferenceOptions(reference: Reference, index: number) {
    const dialog = $<HTMLDialogElement>("#content-dialog");
    $("#content-title").textContent = `Reference <image${index + offset + 1}>`;
    const body = $("#content-body");
    body.className = "";
    body.replaceChildren();

    const wrap = node("div", "ribbon-col");
    wrap.style.gap = "12px";

    const previewRow = node("div", "ribbon-row");
    previewRow.style.gap = "12px";
    const thumb = node("img");
    thumb.src = reference.url;
    thumb.alt = reference.name;
    thumb.style.width = "88px";
    thumb.style.height = "64px";
    thumb.style.objectFit = "cover";
    thumb.style.borderRadius = "4px";
    thumb.style.border = "1px solid var(--border-light)";

    const meta = node("div", "ribbon-col");
    meta.append(
      node("strong", "", reference.name),
      node(
        "span",
        "subtle mono",
        `${reference.width} × ${reference.height} · ${bytesLabel(reference.base64.length)} base64 · ${actions.uses(index)} prompt uses`,
      ),
    );
    previewRow.append(thumb, meta);
    wrap.append(previewRow);

    const aliasField = node("label", "field", "Alias (for @{alias} mentions)");
    const aliasInput = node("input");
    aliasInput.value = reference.alias || reference.name;
    aliasInput.maxLength = 80;
    aliasInput.setAttribute("aria-label", `Reference ${index + 1} alias`);
    aliasInput.onchange = () =>
      actions.update(index, { alias: aliasInput.value.trim() || reference.name });
    aliasField.append(aliasInput);

    const roleField = node("label", "field", "Reference role");
    const roleSelect = node("select");
    roleSelect.setAttribute("aria-label", `Reference ${index + 1} role`);
    for (const value of [
      "",
      "person",
      "product",
      "style",
      "background",
      "clothing",
      "pose",
    ]) {
      const option = node("option", "", value || "No role");
      option.value = value;
      roleSelect.append(option);
    }
    roleSelect.value = reference.role || "";
    roleSelect.onchange = () => actions.update(index, { role: roleSelect.value });
    roleField.append(roleSelect);

    const formRow = node("div", "field-row");
    formRow.append(aliasField, roleField);
    wrap.append(formRow);

    const actionRow = node("div", "button-row");
    const up = button(
      "↑ Move up",
      () => {
        dialog.close();
        actions.move(index, -1);
      },
      "btn btn-sm",
    );
    up.disabled = index === 0;
    up.setAttribute("aria-label", `Move reference ${index + 1} up`);

    const down = button(
      "↓ Move down",
      () => {
        dialog.close();
        actions.move(index, 1);
      },
      "btn btn-sm",
    );
    down.disabled = index === references.length - 1;
    down.setAttribute("aria-label", `Move reference ${index + 1} down`);

    actionRow.append(
      up,
      down,
      button(
        "Use as source",
        () => {
          dialog.close();
          actions.source(index);
        },
        "btn btn-sm",
      ),
      button(
        "Resize / encode",
        () => {
          actions.compress(index);
        },
        "btn btn-sm",
      ),
      button(
        "Insert instruction",
        () => {
          dialog.close();
          actions.helper(index);
        },
        "btn btn-sm",
      ),
      button(
        "Find uses",
        () => {
          dialog.close();
          actions.find(index);
        },
        "btn btn-sm",
      ),
    );
    wrap.append(actionRow);

    body.append(wrap);
    if (!dialog.open) dialog.showModal();
  }

  references.forEach((reference, index) => {
    const tag = `<image${index + offset + 1}>`;
    const item = node("article", "ref-card reference-card");
    item.draggable = references.length > 1;
    item.dataset.referenceIndex = String(index);
    item.dataset.referenceId = reference.id;

    const thumb = node("div", "ref-thumb");
    const badge = node("span", "ref-tag-badge", tag);
    badge.title = `${tag} · ${reference.alias || reference.name} (${reference.width}×${reference.height})`;

    const image = node("img");
    image.src = reference.url;
    image.alt = reference.name;
    image.draggable = false;

    const more = button("⋯", () => openReferenceOptions(reference, index), "ref-more-btn");
    more.title = `Options for ${tag} (alias, role, reorder, resize, use as source)`;
    more.setAttribute("aria-label", `More actions for reference ${index + 1}`);

    thumb.append(badge, image, more);

    const meta = node("div", "ref-meta");
    const dims = node("span", "ref-dims", bytesLabel(reference.blob.size));
    const baseTitle = `${reference.width}×${reference.height} · ${bytesLabel(reference.base64.length)} base64`;
    dims.dataset.refBaseTitle = baseTitle;
    dims.title = `${baseTitle} · ${actions.uses(index)} prompt uses`;

    const usesEl = node("span", "ref-uses-sr", `${actions.uses(index)} prompt uses`);
    usesEl.dataset.referenceUses = reference.id;

    const cardActions = node("div", "ref-actions");
    const insertBtn = button("Insert", () => actions.insert(index), "ref-btn ref-btn-insert");
    insertBtn.dataset.tag = tag;
    insertBtn.setAttribute("aria-label", `Insert ${tag}`);

    const deleteBtn = button("Delete", () => actions.remove(index), "ref-btn ref-btn-delete");
    deleteBtn.setAttribute("aria-label", `Remove reference ${index + 1}`);

    cardActions.append(insertBtn, deleteBtn);
    meta.append(dims, usesEl, cardActions);

    item.addEventListener("dragstart", (event) => {
      if (
        event.target instanceof HTMLElement &&
        event.target.closest("input, select, textarea, button")
      ) {
        event.preventDefault();
        return;
      }
      dragSourceIndex = index;
      event.dataTransfer?.setData(REFERENCE_DRAG_MIME, String(index));
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      item.classList.add("dragging");
    });

    item.addEventListener("dragover", (event) => {
      if (
        dragSourceIndex === null &&
        !event.dataTransfer?.types.includes(REFERENCE_DRAG_MIME)
      ) {
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      if (dragSourceIndex !== null && dragSourceIndex !== index) {
        item.classList.toggle("drop-before", dragSourceIndex > index);
        item.classList.toggle("drop-after", dragSourceIndex < index);
      }
    });

    item.addEventListener("dragleave", (event) => {
      if (!item.contains(event.relatedTarget as Node | null)) {
        item.classList.remove("drop-before", "drop-after");
      }
    });

    item.addEventListener("drop", (event) => {
      if (
        dragSourceIndex === null &&
        !event.dataTransfer?.types.includes(REFERENCE_DRAG_MIME)
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const fromIndex =
        dragSourceIndex ??
        Number.parseInt(
          event.dataTransfer?.getData(REFERENCE_DRAG_MIME) || "",
          10,
        );
      clearDragState();
      if (
        Number.isInteger(fromIndex) &&
        fromIndex >= 0 &&
        fromIndex !== index
      ) {
        actions.move(fromIndex, index - fromIndex);
      }
    });

    item.addEventListener("dragend", clearDragState);

    item.append(thumb, meta);
    root.append(item);
  });
}
