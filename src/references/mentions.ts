import { button, node } from "../lib/dom";
import { insertAtCaret } from "./tokens";
import type { ReferenceBinding } from "./prompt-compiler";
export function bindMentions(
  areas: HTMLTextAreaElement[],
  root: HTMLElement,
  bindings: () => (ReferenceBinding & { url?: string })[],
) {
  let active = areas[0],
    selected = 0,
    replaceStart = 0;
  const composing = new Set<HTMLTextAreaElement>();
  type Session = { area: HTMLTextAreaElement; value: string; start: number; end: number; bindings: string };
  let session: Session | undefined;
  const bindingKey = () => JSON.stringify(bindings().map(b => [b.id, b.alias, b.role]));
  function close() { session = undefined; root.hidden = true; }
  function current(value: Session | undefined): value is Session {
    return !!value && session === value && !composing.has(value.area) && value.area === active &&
      value.area.value === value.value && value.area.selectionStart === value.start &&
      value.area.selectionEnd === value.end && value.bindings === bindingKey();
  }
  function refresh(force = false) {
    if (composing.has(active)) { close(); return; }
    const before = active.value.slice(0, active.selectionStart),
      match = before.match(/<(?:image\d*)?$|@([^\s@<>]*)$/);
    const entries = bindings().map((b, i) => ({ ...b, index: i }));
    const query = match?.[1]?.toLowerCase() || "";
    const filtered = entries.filter(
      (b) =>
        !query ||
        `${b.alias} ${b.role} image${b.index + 1}`
          .toLowerCase()
          .includes(query),
    );
    root.replaceChildren();
    root.hidden = !filtered.length || (!force && !match);
    if (root.hidden) { session = undefined; return; }
    const owner: Session = { area: active, value: active.value, start: active.selectionStart,
      end: active.selectionEnd, bindings: bindingKey() };
    session = owner;
    replaceStart = match
      ? active.selectionStart - match[0].length
      : active.selectionStart;
    selected = Math.min(selected, filtered.length - 1);
    filtered.forEach((b, i) => {
      const item = button(
        "",
        () => {
          if (!current(owner)) { close(); return; }
          const area = owner.area;
          area.setSelectionRange(replaceStart, owner.end);
          close();
          insertAtCaret(area, `<image${b.index + 1}>`);
        },
        "mention-option",
      );
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", String(i === selected));
      if (b.url) {
        const img = node("img");
        img.src = b.url;
        img.alt = "";
        item.append(img);
      }
      item.append(
        node(
          "span",
          "",
          `${b.alias} · ${b.role || "reference"} · <image${b.index + 1}>`,
        ),
      );
      // Keep textarea caret and selection while picking a mention.
      item.onpointerdown = (e) => e.preventDefault();
      item.onmousedown = (e) => e.preventDefault();
      root.append(item);
    });
  }
  root.setAttribute("role", "listbox");
  root.setAttribute("aria-label", "Reference suggestions");
  for (const area of areas) {
    area.addEventListener("focus", () => {
      if (active !== area) close();
      active = area;
    });
    area.addEventListener('blur', () => { close(); composing.delete(area); });
    area.addEventListener('compositionstart', () => { composing.add(area); close(); });
    area.addEventListener('compositionend', () => {
      composing.delete(area);
      if (document.activeElement === area) { active = area; selected = 0; refresh(); }
    });
    area.addEventListener("input", (event) => {
      if ((event as InputEvent).isComposing || composing.has(area)) { close(); return; }
      active = area;
      selected = 0;
      refresh();
    });
    area.addEventListener("keydown", (e) => {
      if (e.isComposing || composing.has(area) || e.keyCode === 229) return;
      if (root.hidden) return;
      if (session?.area !== area || !current(session)) { close(); return; }
      if (e.key === "Escape") {
        close();
        e.preventDefault();
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        selected =
          (selected + (e.key === "ArrowDown" ? 1 : -1) + root.children.length) %
          root.children.length;
        [...root.children].forEach((n, i) =>
          n.setAttribute("aria-selected", String(i === selected)),
        );
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        (root.children[selected] as HTMLButtonElement)?.click();
      }
    });
    const highlight = () => {
      const prefix = area.value.slice(0, area.selectionStart),
        m = prefix.match(/<image(\d+)>?$/);
      const id = m ? bindings()[Number(m[1]) - 1]?.id : undefined;
      document
        .querySelectorAll<HTMLElement>("[data-reference-id]")
        .forEach((el) =>
          el.classList.toggle(
            "reference-highlight",
            el.dataset.referenceId === id,
          ),
        );
    };
    area.addEventListener("click", () => { active = area; refresh(); highlight(); });
    area.addEventListener("keyup", highlight);
  }
  return {
    open() {
      if (composing.has(active)) return;
      active.focus();
      refresh(true);
    },
  };
}
