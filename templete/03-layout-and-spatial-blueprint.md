# 03 — Layout & Spatial Blueprint

This document gives the exact pixel dimensions, CSS Grid/Flex rules, and spatial math of the **3-Band Vertical Workstation**. Follow these exact numbers to preserve the visual proportions at `1920×1080` (24" 1080p) and `1440×900`.

---

## 1. High-Level Wireframe (100vw × 100vh, Zero Page Scroll)

```text
+------------------------------------------------------------------------------+
| [Q] Qwen / Image Studio 2.1   [Image Gen] [Edit] [Grid] [VRAM] [Proj] [Tech] |  40px  (.title-bar)
+------------------------------------------------------------------------------+
|  MODE  |  BATCH & RUN  |  CANVAS SIZE  |  SAMPLING  |  OUTPUT & ALPHA        | 124px  (.ribbon-deck)
+------------------------------------------------------------------------------+
|                                                                              |
|        +------------------------------------------------------------+        |
|        | STAGE · 1024×1024 · 1K · PNG    [Current gen | Results] {} |        | flex:1 (.stage-band)
|        |                                                            |        | (~584px at 1080p,
|        |                 What will you create?                      |        |  ~404px at 900p)
|        |       [Still life ↗] [Small worlds ↗] [Portrait ↗]         |        |
|        +------------------------------------------------------------+        |
|                                                                              |
+-------------------------------+----------------------------------------------+
| References [5/10] [Auto][+Add]| Your prompt  0 / 20,000                      |
| +------------+ +------------+ | +------------------------------------------+ |
| |   [img1]   | |   [img2]   | | | Describe an image...                     | |
| | 312K [I][D]| | 284K [I][D]| | |                                          | | 332px  (.bottom-deck)
| +------------+ +------------+ | |                                          | |
| +------------+ +------------+ | +------------------------------------------+ |
| |   [img3]   | |   [img4]   | | [+ Negative] [+ Tag] [✧ Prompts]             |
| | 340K [I][D]| | 265K [I][D]| |               1 img · 1 req [Generate ↗]     |
| +------------+ +------------+ |                                              |
|  ↕ scrolls smoothly for 5+    |                                              |
+-------------------------------+----------------------------------------------+
  <-------- 380px fixed -------> <------------------ 1fr --------------------->
```

---

## 2. Exact Band-by-Band CSS Specifications

### Root Container (`.app-shell`)
```css
.app-shell {
  display: flex;
  flex-direction: column;
  width: 100vw;
  height: 100vh;
  overflow: hidden;
}
```

### Band 1: Top Chrome (`.top-chrome`) — `~165px` total height
1. **`.title-bar`**: `height: 40px`, `padding: 0 20px`, `display: flex; align-items: center; justify-content: space-between;`, `border-bottom: 1px solid #E4E4E4`.
   - Left: Brand mark (`18×18px`) + Serif title + `2.1` version badge + `.office-tabs` (`height: 40px; align-items: flex-end; gap: 4px;`).
   - Right: `Independent workspace` status pill + active model pill (`Qwen-Image 2.1 Turbo · kvvrwkisxhk8h7`).
2. **`.ribbon-deck`**: `min-height: 124px`, `padding: 10px 20px 12px`, `background: #FFFFFF`.
   - Contains 6 `.ribbon-panel` elements (`display: none`, `.active { display: flex }`).
   - Inside each active panel, `.ribbon-group` blocks sit side-by-side separated by `1px solid #E4E4E4` right borders (`padding: 0 16px`), each with a bottom `.ribbon-group-label`.

### Band 2: Compact Editorial Stage (`.stage-band`) — `flex: 1; min-height: 180px;`
- Background: `#F6F6F6`, `padding: 14px 24px`, centered flex container.
- Inner **`.stage-frame`**: `width: 100%; max-width: 980px; height: 100%; background: #FFFFFF; border: 1px solid #E4E4E4; border-radius: 8px;`.
- Top-left corner: Monospace telemetry (`STAGE · 1024 × 1024 · 1K · PNG · 8 STEPS`).
- Top-right corner: `Current generation` / `Results` segmented toggle + `{ } API` button.
- Center: Kicker, `Cormorant Garamond` `32px` headline, subtitle, and 4 starter prompt chips. (When an image is generated or an edit source is loaded, the generated image / mask canvas renders inside `.stage-frame`.)

### Band 3: Generous Bottom Deck (`.bottom-deck`) — `height: 332px; flex-shrink: 0;`
- CSS Grid: `grid-template-columns: 380px 1fr;`
- Top border: `1px solid #CCCCCC` (crisp separation from the stage).

#### Lower-Left: References Pane (`.refs-pane`) — `380px × 332px`
Why these exact pixel numbers? **To satisfy the exact 2×2 scrolling rule:**
- Header (`.refs-header`): `height: ~46px` (`padding: 10px 14px`).
- Remaining scroll viewport (`.refs-scroll`): `332px - 46px = 286px` height, `padding: 12px 14px` → **`262px` inner content height**.
- Grid (`.refs-grid`): `display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px;`
- Each `.ref-card` height: **`118px`** (`90px` thumbnail + `28px` footer with file size + `Insert` & `Delete` buttons).
- **Exact Math:**
  - **2 images (1 row):** `118px` ≤ `262px` → No scroll.
  - **4 images (2 rows):** `118px + 10px + 118px = 246px` ≤ `262px` → **All 4 images fit cleanly in a 2×2 grid with ZERO scroll needed!**
  - **5+ images (3+ rows):** `3 rows = 374px` > `262px` → **Vertical scrollbar activates automatically**, allowing smooth scrolling down to `[img5]`–`[img10]`.

#### Lower-Right: Prompt Composer Pane (`.prompt-pane`) — `1fr × 332px`
- Flex column (`padding: 14px 20px; gap: 10px;`):
  1. `.prompt-header` — `Your prompt`, live `0 / 20,000` counter, and `[img1]–[img5]` tag hint.
  2. `.prompt-textarea` — `flex: 1` (fills all vertical space comfortably), `14px` font.
  3. `.neg-prompt-row` — Hidden by default; toggles visible cleanly when `+ Negative prompt · enable with CFG 2` is clicked.
  4. `.prompt-footer` — Left tools (`+ Negative prompt`, `+ Image tag`, `✧ Prompts`), right payload readout (`1 image · 1 request` / `1.48 / 10 MB · PNG 1K`) + `38px` tall `#1D4ED8` **`Generate image ↗`** button.
