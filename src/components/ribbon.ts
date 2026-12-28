export type RibbonTab =
  | "generation"
  | "edit"
  | "grid"
  | "vram"
  | "projects"
  | "technicals";

export interface RibbonController {
  activeTab: () => RibbonTab;
  selectTab: (tab: RibbonTab) => void;
  closeDropdowns: () => void;
}

export function bindRibbon(onTabChange?: (tab: RibbonTab) => void): RibbonController {
  let current: RibbonTab = "generation";
  const tabs = [...document.querySelectorAll<HTMLButtonElement>(".office-tab")];
  const panels = [...document.querySelectorAll<HTMLElement>(".ribbon-panel")];

  function selectTab(tab: RibbonTab) {
    current = tab;
    for (const button of tabs) {
      const active = button.dataset.tab === tab;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    }
    for (const panel of panels) {
      panel.classList.toggle("active", panel.id === `panel-${tab}`);
    }
    closeDropdowns();
    onTabChange?.(tab);
  }

  for (const button of tabs) {
    button.addEventListener("click", () => {
      const tab = button.dataset.tab as RibbonTab | undefined;
      if (tab) selectTab(tab);
    });
  }

  function positionMenu(wrap: HTMLElement) {
    const trigger = wrap.querySelector<HTMLElement>(".dropdown-trigger");
    const menu = wrap.querySelector<HTMLElement>(".dropdown-menu");
    if (!trigger || !menu) return;
    const rect = trigger.getBoundingClientRect();
    menu.style.top = `${Math.round(rect.bottom + 4)}px`;
    menu.style.left = `${Math.round(Math.min(rect.left, Math.max(8, window.innerWidth - 250)))}px`;
  }

  function closeDropdowns() {
    for (const wrap of document.querySelectorAll<HTMLElement>(".dropdown-wrap.open")) {
      wrap.classList.remove("open");
      wrap.querySelector<HTMLElement>(".dropdown-trigger")?.setAttribute("aria-expanded", "false");
    }
  }

  for (const trigger of document.querySelectorAll<HTMLButtonElement>(".dropdown-trigger")) {
    trigger.addEventListener("click", (event) => {
      event.stopPropagation();
      const wrap = trigger.closest<HTMLElement>(".dropdown-wrap");
      if (!wrap) return;
      const wasOpen = wrap.classList.contains("open");
      closeDropdowns();
      if (!wasOpen) {
        positionMenu(wrap);
        wrap.classList.add("open");
        trigger.setAttribute("aria-expanded", "true");
      }
    });
  }

  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target?.closest(".dropdown-wrap")) closeDropdowns();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeDropdowns();
  });

  window.addEventListener("resize", closeDropdowns);

  return {
    activeTab: () => current,
    selectTab,
    closeDropdowns,
  };
}
