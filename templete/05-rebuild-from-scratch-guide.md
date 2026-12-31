# 05 — Rebuild From Scratch Guide (Step-by-Step)

This guide walks through rebuilding the entire **Qwen Image Studio 2.1 — Editorial Ribbon Workstation** from an empty file, and then wiring it into the existing `http://192.168.2.5/` RunPod frontend logic.

> **Tip:** You can open `qwen-studio-v2.html` side-by-side as the working reference while following these steps.

---

## Step 1: Create the Page Skeleton (`100vw × 100vh`)

Start with a strict 3-band vertical flexbox shell so the page never scrolls as a whole:

```html
<div class="app-shell">
  <header class="top-chrome">
    <div class="title-bar">...</div>
    <div class="ribbon-deck">...</div>
  </header>

  <main class="stage-band">
    <div class="stage-frame">...</div>
  </main>

  <section class="bottom-deck">
    <aside class="refs-pane">...</aside>
    <div class="prompt-pane">...</div>
  </section>
</div>
```

Apply the core layout CSS:
- `.app-shell`: `display: flex; flex-direction: column; width: 100vw; height: 100vh; overflow: hidden;`
- `.top-chrome`: `flex-shrink: 0;`
- `.stage-band`: `flex: 1; min-height: 180px;`
- `.bottom-deck`: `height: 332px; flex-shrink: 0; display: grid; grid-template-columns: 380px 1fr;`

---

## Step 2: Load Fonts & Paste the `:root` Design Tokens

1. Include Google Fonts for `Cormorant Garamond` (500, 600), `Inter` (400–700), and `IBM Plex Mono` (400–600).
2. Paste the exact `:root` tokens from `02-design-tokens-and-style-guide.md` (`#F6F6F6`, `#FFFFFF`, `#111111`, `#E4E4E4`, `#CCCCCC`, and the `#1D4ED8` / `#2563EB` / `#EFF6FF` blue scale).

---

## Step 3: Build the MS Office Title Bar & 6 Ribbon Tabs

1. Inside `.title-bar` (`height: 40px`), place the brand on the left, the 6 `<button class="office-tab" data-tab="...">` buttons right next to it, and the workspace/model pills on the right.
2. Inside `.ribbon-deck` (`min-height: 124px`), create 6 `<div class="ribbon-panel" id="panel-...">` containers (`generation`, `edit`, `grid`, `vram`, `projects`, `technicals`).
3. Toggle visibility with 10 lines of JS:
   ```js
   document.querySelectorAll('.office-tab').forEach(tab => {
     tab.addEventListener('click', () => {
       document.querySelectorAll('.office-tab').forEach(t => t.classList.remove('active'));
       document.querySelectorAll('.ribbon-panel').forEach(p => p.classList.remove('active'));
       tab.classList.add('active');
       document.getElementById('panel-' + tab.dataset.tab).classList.add('active');
     });
   });
   ```
4. Inside each panel, group controls inside `.ribbon-group` blocks (`border-right: 1px solid var(--border-light)`) with a `.ribbon-group-label` footer (`font-size: 10.5px; text-transform: uppercase;`).

---

## Step 4: Build the High-Legibility VRAM Estimator (`#panel-vram`)

1. Left two groups: `GPU Budget` (`GPU Preset`, `VRAM (GiB)`, `Safety GiB`) and `Memory Strategy` (`CPU Offload`, `Reference KV cache`).
2. Right group (`flex: 1`): `.vram-meter-box` containing:
   - Top row: `18px` bold monospace peak (`22.40 GiB / 48.00 GiB buffered peak (46.7%)`) + blue-tinted route pill (`Parallel · 1× physical batch · Fits (+25.60 GiB)`).
   - Middle: `12px` tall `.vram-bar-track` with 3 inline flex bars whose `width` percentages equal `(weights / gpuGiB) * 100`, `(tensors / gpuGiB) * 100`, and `(safety / gpuGiB) * 100`.
   - Bottom legend: Weights, Worker tensors, Safety, and live Payload (`1.48 / 10 MB`).
3. **Important:** When `vramEstimator()` recalculates, also update the badge inside the `Size & VRAM` tab button (`22.4 / 48 GiB`) so the user always sees their VRAM headroom even while working on the `Image Generation` tab!

---

## Step 5: Build the Lower-Left 2-Column Scrollable References Pane

1. Set `.refs-pane` to `380px` wide (via `.bottom-deck`'s `grid-template-columns: 380px 1fr`).
2. Header (`.refs-header`): `References` + `5 / 10` blue badge on left; `Auto-fit 10 MB` + `+ Add` buttons on right.
3. Scroll body (`.refs-scroll`): `flex: 1; overflow-y: auto; padding: 12px 14px;`.
4. Grid (`.refs-grid`): `display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px;`.
5. Each `.ref-card` (`height: 118px`):
   - `.ref-thumb` (`flex: 1`, `position: relative`) with the thumbnail image and a top-left `[imgN]` `.ref-tag-badge`.
   - `.ref-meta` (`height: 28px`) with file size (`312 KB`) on the left and **`Insert`** + **`Delete`** buttons on the right.

---

## Step 6: Build the Prompt Composer & Stage

1. `.stage-frame` (`max-width: 980px; height: 100%`) holds the empty-state starter chips before generation, and swaps to the rendered image gallery or Inpaint/Outpaint canvas when active.
2. `.prompt-pane` holds the header (`Your prompt` + `0 / 20,000` counter), `flex: 1` `<textarea>`, collapsible negative prompt row, and footer with `+ Negative prompt · enable with CFG 2`, `+ Image tag`, `✧ Prompts`, payload summary, and `#1D4ED8` **`Generate image ↗`** button.

---

## Step 7: Wiring to the Original Qwen Image Studio Backend (`http://192.168.2.5/`)

For the original team integrating this layout into the existing JS codebase:
1. **Model Switching (`Turbo` vs `Base`):** Bind the `Technicals` segmented model switch to `config.json` (`models.turbo.endpointId = "kvvrwkisxhk8h7"`, `models.base.endpointId = "as53m6a03455tj"`). When `Turbo` is active, lock `Steps = 8` and dim `Fast · 25` / `Quality · 40`.
2. **Mode Shortcuts (`Alt+1`–`Alt+4`):**
   - `Alt+1` → `Create` (activates `Image Generation` tab)
   - `Alt+2` → `Edit: Whole image`
   - `Alt+3` → `Edit: Paint an area` (automatically switches ribbon to `Edit & Mask` tab!)
   - `Alt+4` → `Edit: Extend edges` (automatically switches ribbon to `Edit & Mask` tab!)
3. **Reference Card `Insert` & `Delete`:**
   - `Insert`: inserts `[imgN]` at the current cursor position in `#promptInput` and updates character count.
   - `Delete`: removes the reference from the array, re-indexes `[img1]`–`[imgN]`, recalculates the `MB / 10 MB` payload counter, and updates the `N / 10` badge.
4. **Negative Prompt Auto-CFG:** Clicking `+ Negative prompt · enable with CFG 2` reveals `.neg-prompt-row` and bumps `true_cfg_scale` from `1.0` to `2.0`, triggering a VRAM recalculation (second transformer pass).
5. **Over-VRAM Warning State:** If `predictedPeak > gpuGiB`, switch `.vram-route-badge` to a high-contrast `#111111` ink fill with `#FFFFFF` text (or subtle warning border) and display `Over configured VRAM · Sequential fallback`.
