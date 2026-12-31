# Qwen Image Studio 2.1 — Editorial Ribbon Redesign Handoff Package (`templete/`)

Welcome! This folder is the **complete, self-contained design and architecture handoff package** for rebuilding the **Qwen Image Studio 2.1** web UI (originally served at `http://192.168.2.5/`) into the approved **Editorial Ribbon Workstation** layout.

It is written so thoroughly that anyone—whether the original engineering team or a brand-new developer—can rebuild the entire UI from scratch with 100% visual fidelity and wire it directly to the existing RunPod worker backend (`Qwen-Image 2.1 Turbo` & `Base`).

---

## Folder Contents

```text
templete/
├── README.md                                # You are here — master index & visual tour
├── qwen-studio-v2.html                      # FINAL ACCEPTED HTML/CSS/UI reference build (standalone)
├── reference-wabi-sabi.html                 # Saved aesthetic inspiration (Old Style 6 — Wabi-Sabi)
├── 01-design-philosophy.md                  # Why this design exists, color rules & 1080p ergonomics
├── 02-design-tokens-and-style-guide.md      # Every hex color, font, border, radius & component state
├── 03-layout-and-spatial-blueprint.md       # Exact pixel/grid math for the 3-band shell & 2x2 refs
├── 04-feature-inventory-and-ribbon-map.md   # 1-to-1 mapping of EVERY original feature into the 6 tabs
├── 05-rebuild-from-scratch-guide.md         # Step-by-step beginner-proof build & API wiring guide
├── 00-original-before.png                   # Original 3-column dark UI (http://192.168.2.5/)
├── 01-image-generation.png                  # Tab 1: Image Generation (default view, 1920x1080)
├── 02-edit-and-mask.png                     # Tab 2: Edit & Mask (Inpaint Alt+3 & Outpaint Alt+4)
├── 03-compare-grid.png                      # Tab 3: Compare Grid (XY Parameter Sweep)
├── 04-size-and-vram.png                     # Tab 4: Size & VRAM Estimator (high-legibility 1080p)
├── 05-projects.png                          # Tab 5: Projects, History, JSON & Prompt Library
└── 06-technicals.png                        # Tab 6: Technicals, RunPod Auth, Recovery & API JSON
```

---

## Quick Preview

To open the final accepted reference UI immediately, simply open `qwen-studio-v2.html` in any browser (no build step or server required), or serve this folder locally:

```bash
python3 -m http.server 8765
# Open http://localhost:8765/qwen-studio-v2.html
```

---

## Visual Tour (Before → After at 1920×1080)

### Before: Original 3-Column Dark UI (`http://192.168.2.5/`)
![Original Qwen Image Studio UI](./00-original-before.png)

### After: Tab 1 — Image Generation (Default View)
![Image Generation Tab](./01-image-generation.png)

### After: Tab 2 — Edit & Mask (Inpaint `Alt+3` & Outpaint `Alt+4`)
![Edit and Mask Tab](./02-edit-and-mask.png)

### After: Tab 3 — Compare Grid (XY Parameter Sweep)
![Compare Grid Tab](./03-compare-grid.png)

### After: Tab 4 — Size & VRAM Estimator (Built for 24" 1080p Readability)
![Size and VRAM Tab](./04-size-and-vram.png)

### After: Tab 5 — Projects, History & Prompt Library
![Projects Tab](./05-projects.png)

### After: Tab 6 — Technicals, RunPod Endpoint & Job Recovery
![Technicals Tab](./06-technicals.png)

---

## Where to Start Reading
1. **Product Designers / Leads:** Read `01-design-philosophy.md` and `02-design-tokens-and-style-guide.md`.
2. **Frontend Engineers:** Read `03-layout-and-spatial-blueprint.md`, `04-feature-inventory-and-ribbon-map.md`, and inspect `qwen-studio-v2.html`.
3. **Rebuilding From Scratch:** Follow `05-rebuild-from-scratch-guide.md` step by step.
