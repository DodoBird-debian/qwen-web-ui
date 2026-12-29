import type { ImageHistory } from "../components/image-history";
import type { Project, WorkspaceProject } from "../components/projects";
import type { RibbonController } from "../components/ribbon";
import type { SettingsPanel } from "../components/settings";
import { PROMPT_PRESETS } from "../data/prompt-presets";
import type { savedSeries } from "../generation/series-checkpoint";
import { $, node, toast } from "../lib/dom";
import { jobSummaries, list } from "../storage/db";

export interface ProjectsRibbonContext {
  prompt: HTMLTextAreaElement;
  settings: SettingsPanel;
  ribbon: RibbonController;
  imageHistory: ImageHistory;
  getSeriesRecords: () => Awaited<ReturnType<typeof savedSeries>>;
  restoreProject: (project: WorkspaceProject) => Promise<void>;
  reopenSeries: (id: string) => Promise<void>;
  scheduleRefresh: () => void;
  dialog: (title: string) => HTMLElement;
}

export function bindProjectsRibbonController(ctx: ProjectsRibbonContext) {
  function populatePresetsDropdown() {
    const menu = document.querySelector<HTMLElement>("#presets-dropdown-menu");
    if (!menu) return;
    menu.replaceChildren();
    const featured = PROMPT_PRESETS.slice(0, 5);
    for (const preset of featured) {
      const item = node("button", "dropdown-item");
      item.type = "button";
      item.setAttribute("role", "menuitem");
      const title = node("span", "", preset.title);
      const badge = node(
        "span",
        "kbd",
        preset.transparent ? "RGBA" : preset.category,
      );
      item.append(title, badge);
      item.addEventListener("click", () => {
        ctx.prompt.value = preset.prompt;
        if (preset.transparent) ctx.settings.setTransparent(true);
        ctx.ribbon.closeDropdowns();
        ctx.scheduleRefresh();
        ctx.prompt.focus();
      });
      menu.append(item);
    }
    menu.append(node("div", "dropdown-divider"));
    const browseAll = node("button", "dropdown-item");
    browseAll.type = "button";
    browseAll.setAttribute("role", "menuitem");
    browseAll.append(
      node("span", "", "Browse all 24 presets…"),
      node("span", "kbd", "↗"),
    );
    browseAll.addEventListener("click", () => {
      ctx.ribbon.closeDropdowns();
      $("#prompt-presets-open").click();
    });
    menu.append(browseAll);
  }

  async function refreshProjectsDropdown() {
    const menu = document.querySelector<HTMLElement>("#projects-dropdown-menu");
    const label = document.querySelector<HTMLElement>(
      "#projects-dropdown-label",
    );
    const badge = document.querySelector<HTMLElement>("#projects-tab-badge");
    if (!menu) return;
    try {
      const [projects, jobs] = await Promise.all([
        list<Project>("projects"),
        jobSummaries(),
      ]);
      const seriesRecords = ctx.getSeriesRecords();
      const totalSaved = projects.length + seriesRecords.length;
      if (label) label.textContent = `Saved projects / series (${totalSaved})`;
      if (badge) badge.textContent = String(totalSaved);
      const historyBtn =
        document.querySelector<HTMLButtonElement>("#history-open");
      if (historyBtn) {
        historyBtn.textContent = jobs.length
          ? `↶ Job history (${jobs.length})`
          : "↶ Job history";
      }

      menu.replaceChildren();
      if (projects.length) {
        menu.append(node("div", "dropdown-section-label", "Projects"));
        for (const project of projects.slice(0, 6)) {
          const item = node("button", "dropdown-item");
          item.type = "button";
          item.setAttribute("role", "menuitem");
          item.append(
            node("span", "", project.title || "Untitled project"),
            node("span", "kbd", project.mode),
          );
          item.addEventListener("click", () => {
            ctx.ribbon.closeDropdowns();
            void ctx.restoreProject(project).catch((error) =>
              toast(
                error instanceof Error ? error.message : String(error),
                true,
              ),
            );
          });
          menu.append(item);
        }
      }
      if (seriesRecords.length) {
        menu.append(node("div", "dropdown-section-label", "Saved series"));
        for (const s of seriesRecords.slice(0, 4)) {
          const item = node("button", "dropdown-item");
          item.type = "button";
          item.setAttribute("role", "menuitem");
          const done = Object.values(s.value.cells).filter(
            (c) => c.status === "completed",
          ).length;
          const total = Object.keys(s.value.cells).length;
          item.append(
            node("span", "", s.value.title || s.value.id),
            node("span", "kbd", `${done}/${total}`),
          );
          item.addEventListener("click", () => {
            ctx.ribbon.closeDropdowns();
            void ctx.reopenSeries(s.value.id);
          });
          menu.append(item);
        }
      }
      if (!projects.length && !seriesRecords.length) {
        menu.append(
          node("div", "dropdown-section-label", "No saved projects yet"),
        );
      }
      menu.append(node("div", "dropdown-divider"));
      const manage = node("button", "dropdown-item");
      manage.type = "button";
      manage.setAttribute("role", "menuitem");
      manage.append(
        node("span", "", "Manage saved projects…"),
        node("span", "kbd", "▤"),
      );
      manage.addEventListener("click", () => {
        ctx.ribbon.closeDropdowns();
        $("#project-open").click();
      });
      menu.append(manage);
    } catch {
      /* Optional storage listing. */
    }
  }

  document
    .querySelector("#projects-dropdown-trigger")
    ?.addEventListener("click", () => {
      void refreshProjectsDropdown();
    });

  document
    .querySelector("#ribbon-image-history")
    ?.addEventListener("click", () => {
      const historySection = $("#image-history");
      if (ctx.imageHistory.hasImages) {
        if (historySection.hidden) {
          historySection.hidden = false;
        } else {
          $("#history-toggle").click();
        }
      } else {
        $("#history-open").click();
      }
    });

  document
    .querySelector("#browse-images-btn")
    ?.addEventListener("click", () => {
      const viewResultsBtn = $<HTMLButtonElement>("#view-results");
      if (!viewResultsBtn.disabled) {
        viewResultsBtn.click();
      } else {
        $("#history-open").click();
      }
    });

  document.querySelector("#shortcuts-open")?.addEventListener("click", () => {
    const body = ctx.dialog("Keyboard shortcuts");
    const listEl = node("div", "ribbon-col");
    listEl.style.gap = "8px";
    const shortcuts: [string, string][] = [
      ["Ctrl / Cmd + Enter", "Generate image / run current plan"],
      ["Alt + 1", "Create mode (Image Generation tab)"],
      ["Alt + 2", "Edit: Whole image"],
      ["Alt + 3", "Edit: Paint an area (Inpaint, Edit & Mask tab)"],
      ["Alt + 4", "Edit: Extend edges (Outpaint, Edit & Mask tab)"],
      [
        "B / E / R / O / H",
        "Brush, Erase, Rectangle, Ellipse, Pan (canvas focused)",
      ],
      ["[ / ]", "Decrease / increase brush size"],
      ["Hold Space + drag", "Temporary pan on canvas"],
      ["Ctrl / Cmd + Z", "Undo mask stroke"],
      ["Ctrl / Cmd + Shift + Z", "Redo mask stroke"],
      ["Ctrl / Cmd + Wheel", "Zoom canvas around pointer"],
    ];
    for (const [key, desc] of shortcuts) {
      const row = node("div", "history-item");
      row.append(node("strong", "mono", key), node("span", "subtle", desc));
      listEl.append(row);
    }
    body.append(listEl);
  });

  return {
    populatePresetsDropdown,
    refreshProjectsDropdown,
  };
}
