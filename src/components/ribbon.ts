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
    const menuWidth = Math.max(menu.offsetWidth, 272);
    menu.style.top = `${Math.round(rect.bottom + 4)}px`;
    menu.style.left = `${Math.round(Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8)))}px`;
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
        wrap.classList.add("open");
        positionMenu(wrap);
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
  window.addEventListener(
    "scroll",
    (event) => {
      const target = event.target as HTMLElement | null;
      if (target instanceof HTMLElement && target.closest(".dropdown-menu")) return;
      closeDropdowns();
    },
    true,
  );

  return {
    activeTab: () => current,
    selectTab,
    closeDropdowns,
  };
}
