import type { Reference } from "../references/images";
import { bytesLabel, button, node } from "../lib/dom";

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
        `${reference.width}×${reference.height} · ${bytesLabel(reference.base64.length)} base64`,
      ),
    );
    item.append(
      image,
      info,
      button(index === 0 ? "Inspect source" : "Inspect guide", () => inspect(index), "text-button"),
      button("Insert tag", () => insert(index), "text-button"),
    );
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
    update: (index: number, patch: {alias?: string; role?: string}) => void;
    helper: (index: number) => void;
    find: (index: number) => void;
    uses: (index: number) => number;
  },
) {
  const expanded = new Set([...root.querySelectorAll<HTMLDetailsElement>("details[open]")]
    .map(details => details.closest<HTMLElement>("[data-reference-id]")?.dataset.referenceId));
  root.replaceChildren();
  let dragSourceIndex: number | null = null;
  const clearDragState = () => {
    dragSourceIndex = null;
    for (const card of root.querySelectorAll<HTMLElement>(".reference-card")) {
      card.classList.remove("dragging", "drop-before", "drop-after");
    }
  };
  references.forEach((reference, index) => {
    const item = node("article", "reference-card"),
      image = node("img");
    image.src = reference.url;
    image.alt = reference.name;
    image.draggable = false;
    item.draggable = references.length > 1;
    item.dataset.referenceIndex = String(index);
    const main = node("div", "reference-info");
    main.append(
      node("strong", "", `<image${index + offset + 1}>`),
      node("span", "filename", reference.name),
      node(
        "small",
        "",
        `${reference.width}×${reference.height} · ${bytesLabel(reference.base64.length)} base64`,
      ),
    );
    item.dataset.referenceId = reference.id;
    const alias = node("input"); alias.value = reference.alias || reference.name; alias.setAttribute("aria-label", `Reference ${index + 1} alias`); alias.maxLength=80; alias.onchange = () => actions.update(index,{alias:alias.value.trim() || reference.name});
    const role = node("select"); role.setAttribute("aria-label", `Reference ${index + 1} role`);
    for (const value of ["", "person", "product", "style", "background", "clothing", "pose"]) { const option=node("option", "", value || "Reference role"); option.value=value; role.append(option); }
    role.value=reference.role || ""; role.onchange=()=>actions.update(index,{role:role.value});
    const uses=node("small", "", `${actions.uses(index)} prompt uses`); uses.dataset.referenceUses=reference.id; main.append(alias, uses);
    const tools = node("div", "reference-tools");
    const up = button("↑", () => actions.move(index, -1), "icon-button"),
      down = button("↓", () => actions.move(index, 1), "icon-button"),
      remove = button("×", () => actions.remove(index), "icon-button");
    up.disabled = index === 0;
    down.disabled = index === references.length - 1;
    up.setAttribute("aria-label", `Move reference ${index + 1} up`);
    up.title = "Move reference up";
    down.setAttribute("aria-label", `Move reference ${index + 1} down`);
    down.title = "Move reference down";
    remove.setAttribute("aria-label", `Remove reference ${index + 1}`);
    tools.append(
      button("Insert ↗", () => actions.insert(index), "text-button"),
      button("Use as source", () => actions.source(index), "text-button"),
      up,
      down,
      remove,
    );
    const details = node("details", "reference-details");
    details.open = expanded.has(reference.id);
    const summary = node("summary", "text-button", "More actions");
    summary.setAttribute("aria-label", `More actions for reference ${index + 1}`);
    const extra = node("div", "reference-extra");
    extra.append(
      role,
      button("Resize / encode", () => actions.compress(index), "text-button"),
      button("Insert instruction", () => actions.helper(index), "text-button"),
      button("Find uses", () => actions.find(index), "text-button"),
    );
    details.append(summary, extra);
    item.addEventListener("dragstart", (event) => {
      if (
        (event.target instanceof HTMLElement &&
          event.target.closest("input, select, textarea, button, summary")) ||
        document.activeElement === alias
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
    item.addEventListener("dragend", () => {
      clearDragState();
    });
    item.append(image, main, tools, details);
    root.append(item);
  });
}
