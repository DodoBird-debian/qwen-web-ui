import { button, node } from "../lib/dom";

/** Mobile bottom navigation for the 3-band Editorial Ribbon Workstation. */
export function bindMobileNavigation() {
  const nav = node("nav", "mobile-navigation");
  nav.setAttribute("aria-label", "Workspace sections");
  const sections: { section: HTMLElement; button: HTMLButtonElement }[] = [];

  for (const [label, selector] of [
    ["Ribbon", ".top-chrome"],
    ["Stage", ".stage-band"],
    ["References", ".refs-pane"],
  ]) {
    const section = document.querySelector<HTMLElement>(selector);
    if (!section) continue;
    section.id ||= `mobile-${label.toLowerCase()}`;
    const item = button(
      label,
      () => {
        section.scrollIntoView({ block: "start", behavior: "smooth" });
        activate(section);
      },
      "btn btn-sm",
    );
    item.setAttribute("aria-controls", section.id);
    sections.push({ section, button: item });
    nav.append(item);
  }
  document.body.append(nav);

  function activate(section: HTMLElement) {
    for (const entry of sections) {
      if (entry.section === section)
        entry.button.setAttribute("aria-current", "location");
      else entry.button.removeAttribute("aria-current");
    }
  }

  let scheduled = false;
  const update = () => {
    scheduled = false;
    if (!matchMedia("(max-width: 600px)").matches || !sections.length) return;
    const y = innerHeight * 0.3;
    const current =
      sections.find(({ section }) => {
        const box = section.getBoundingClientRect();
        return box.top <= y && box.bottom > y;
      }) ||
      sections.reduce((best, entry) =>
        Math.abs(entry.section.getBoundingClientRect().top - y) <
        Math.abs(best.section.getBoundingClientRect().top - y)
          ? entry
          : best,
      );
    activate(current.section);
  };

  const schedule = () => {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(update);
    }
  };

  document.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  const shell = document.querySelector(".app-shell");
  if (shell) new ResizeObserver(schedule).observe(shell);

  const count = document.querySelector("#reference-count");
  const refsEntry = sections.find((entry) => entry.section.matches(".refs-pane"));
  const updateCount = () => {
    if (!refsEntry) return;
    const total = document.querySelectorAll("#references .reference-card").length;
    refsEntry.button.textContent = `References (${total})`;
  };
  if (count) {
    new MutationObserver(updateCount).observe(count, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  }
  updateCount();
  update();
}
