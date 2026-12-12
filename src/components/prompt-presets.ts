import {
  PRESET_CATEGORIES,
  PROMPT_PRESETS,
  filterPresets,
  firstPlaceholderRange,
  type PresetCategory,
  type PromptPreset,
} from "../data/prompt-presets";
import { node, toast } from "../lib/dom";

export interface PromptPresetsDialogOptions {
  openDialog: (title: string) => HTMLElement;
  closeDialog: () => void;
  prompt: HTMLTextAreaElement;
  onApplied: () => void;
  onEnableTransparent: () => void;
}

export function openPromptPresetsDialog(options: PromptPresetsDialogOptions) {
  const { openDialog, closeDialog, prompt, onApplied, onEnableTransparent } =
    options;
  const body = openDialog("Ready-to-use prompts");
  body.classList.add("presets-dialog-body");

  let activeCategory: PresetCategory = "all";
  let searchQuery = "";

  const toolbar = node("div", "preset-toolbar");
  const search = node("input", "preset-search") as HTMLInputElement;
  search.id = "preset-search";
  search.type = "search";
  search.placeholder =
    "Search prompts (e.g. relight, swap, remove, RGBA, text)…";
  search.setAttribute("aria-label", "Search prompt presets");

  const count = node("span", "count preset-count");
  count.id = "preset-count";

  toolbar.append(search, count);

  const tabs = node("div", "preset-tabs segmented");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "Prompt categories");

  const tabButtons = new Map<PresetCategory, HTMLButtonElement>();
  for (const cat of PRESET_CATEGORIES) {
    const tab = node("button", "", cat.label) as HTMLButtonElement;
    tab.type = "button";
    tab.setAttribute("role", "tab");
    tab.dataset.presetCategory = cat.id;
    tab.setAttribute("aria-selected", String(cat.id === activeCategory));
    if (cat.id === activeCategory) tab.classList.add("active");
    tab.addEventListener("click", () => {
      activeCategory = cat.id;
      for (const [id, btn] of tabButtons) {
        const selected = id === activeCategory;
        btn.classList.toggle("active", selected);
        btn.setAttribute("aria-selected", String(selected));
      }
      renderList();
    });
    tabButtons.set(cat.id, tab);
    tabs.append(tab);
  }

  const grid = node("div", "preset-grid");
  grid.setAttribute("role", "tabpanel");

  const applyPreset = (preset: PromptPreset, mode: "replace" | "append") => {
    closeDialog();
    const existing = prompt.value.trim();
    let offset = 0;
    if (mode === "append" && existing.length > 0) {
      const prefix = `${existing}\n\n`;
      offset = prefix.length;
      prompt.value = prefix + preset.prompt;
    } else {
      prompt.value = preset.prompt;
    }

    onApplied();

    if (preset.transparent) {
      onEnableTransparent();
      toast("Transparent background enabled for RGBA preset.");
    }

    prompt.focus();
    const range = firstPlaceholderRange(preset.prompt);
    if (range) {
      prompt.setSelectionRange(offset + range.start, offset + range.end);
    } else {
      const end = prompt.value.length;
      prompt.setSelectionRange(end, end);
    }
  };

  const renderCard = (preset: PromptPreset): HTMLElement => {
    const card = node("article", "preset-card");
    card.dataset.presetId = preset.id;

    const head = node("div", "preset-card-head");
    const title = node("h3", "preset-title", preset.title);
    const badges = node("div", "preset-badges");
    if (preset.needsReference) {
      badges.append(node("span", "preset-badge", "Ref image"));
    }
    if (preset.transparent) {
      badges.append(
        node("span", "preset-badge preset-badge-alpha", "Transparent RGBA"),
      );
    }
    head.append(title, badges);

    const description = node("p", "preset-description", preset.description);
    const preview = node("p", "preset-prompt", preset.prompt);

    const actions = node("div", "preset-actions");
    const useBtn = node("button", "button preset-use", "Use") as HTMLButtonElement;
    useBtn.type = "button";
    useBtn.dataset.presetUse = preset.id;
    useBtn.addEventListener("click", () => applyPreset(preset, "replace"));

    const appendBtn = node(
      "button",
      "text-button preset-append",
      "Append",
    ) as HTMLButtonElement;
    appendBtn.type = "button";
    appendBtn.dataset.presetAppend = preset.id;
    appendBtn.addEventListener("click", () => applyPreset(preset, "append"));

    actions.append(useBtn, appendBtn);
    card.append(head, description, preview, actions);
    return card;
  };

  const renderList = () => {
    const filtered = filterPresets(PROMPT_PRESETS, activeCategory, searchQuery);
    count.textContent = `${filtered.length} / ${PROMPT_PRESETS.length}`;
    grid.replaceChildren();
    if (filtered.length === 0) {
      grid.append(
        node(
          "p",
          "preset-empty subtle",
          "No matching prompts. Try a different keyword or category.",
        ),
      );
      return;
    }
    for (const preset of filtered) {
      grid.append(renderCard(preset));
    }
  };

  search.addEventListener("input", () => {
    searchQuery = search.value;
    renderList();
  });

  body.append(toolbar, tabs, grid);
  renderList();
  search.focus();
}
