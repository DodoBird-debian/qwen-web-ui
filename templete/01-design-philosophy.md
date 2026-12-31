# 01 — Design Philosophy & Evolution

This document explains **why** the redesign looks and works the way it does, what problems it solves from the original UI (`http://192.168.2.5/`), and the strict visual rules that keep it calm, fast, and professional.

---

## 1. Problems in the Original UI (`http://192.168.2.5/`)

1. **Cramped 3-Column Squeeze:** Placing both a left workspace sidebar and a tall right settings sidebar squeezed the center workspace and forced constant vertical scrolling inside the right column to reach `True CFG`, `Reference processing`, `Delivery policy`, and `Technical details`.
2. **Unreadable VRAM Estimator at 24" 1080p:** The VRAM estimate breakdown was tucked into a narrow sidebar column with tiny low-contrast text, making it hard to read quickly on a standard 24-inch `1920×1080` desktop monitor.
3. **Hidden Power Features:** Advanced tools like Inpaint (`Alt+3`), Outpaint (`Alt+4`), XY Parameter Sweep (`Columns`/`Rows`), RunPod health/recovery controls, and Prompt Library were buried behind small toggles or modal dialogs.
4. **Over-Allocated Empty Stage vs Under-Allocated References:** When working with multi-reference prompts (`[img1]`–`[img10]`), reference thumbnails needed fast visual scanning and one-click `Insert` / `Delete` actions right next to the prompt box.

---

## 2. The Hybrid Lineage: Old Style 6 + New Style 6

The accepted design is a deliberate fusion of two concepts selected during rapid prototyping:

- **From Old Style 6 (`reference-wabi-sabi.html` — Wabi-Sabi Paper):**
  - Calm, gallery-like editorial restraint and generous breathing room.
  - High-craft serif display typography (`Cormorant Garamond`) for the brand and stage headline paired with crisp geometric sans (`Inter`) for controls and monospace (`IBM Plex Mono`) for telemetry/numbers.
  - Razor-clean `1px` hairlines instead of heavy drop shadows or noisy gradients.
- **From New Style 6 (`Top-Ribbon Pro Workstation`):**
  - **Zero left/right sidebars.** Replacing sidebars with a **Microsoft Office–style Top Ribbon** groups related controls horizontally into scannable, labeled clusters (`Mode`, `Batch & Run`, `Canvas Size`, `Sampling`, `Output & Alpha`).
  - Full-width stage in the middle and a dedicated, generous bottom deck for **References** + **Prompt Composition**.

---

## 3. The Strict Color Philosophy: Black & White + Blue Only When Needed

> **Golden Rule:** 95% of the screen is **pure black, pure white, and neutral grays**. **Blue** is used *strictly* to answer one question: *"What is active, selected, or the primary action right now?"*

### What stays strictly Monochrome (Black / White / Gray)
- Page canvas (`#F6F6F6`), elevated panels (`#FFFFFF`), subtle fills (`#F0F0F0`), hairlines (`#E4E4E4` / `#CCCCCC`).
- All body text (`#111111`), secondary labels (`#4A4A4A`), muted hints (`#767676`).
- Inactive tabs, inactive buttons, inputs, dropdown menus, reference frames, and `Delete` actions.
- Model weights segment in the VRAM bar (`#111111`).

### Where Blue (`#1D4ED8` / `#2563EB` / `#EFF6FF`) IS Allowed
1. **Active MS Office Ribbon Tab** (top 2px indicator bar + active tab label + active badge tint).
2. **Active Segmented Buttons** (`Create Alt+1`, Batch `1`, `Current generation`, active `Brush` tool).
3. **Active Toggle Switches & Range Sliders** (`Reference KV cache`, `CFG` slider thumb/track).
4. **Primary Action CTA** (`Generate image ↗`) and hover state of reference **`Insert`** buttons.
5. **VRAM Bar Telemetry** (Worker Tensors `#1D4ED8`, Safety Buffer translucent `#3B82F6`, and the "Fits" route pill).
6. **Focus Rings** (`box-shadow: 0 0 0 2px #DBEAFE`) so keyboard focus is unmistakable.

---

## 4. Ergonomic Principles for 24" 1080p (`1920×1080`)

- **No Tiny Text:** Minimum readable control text is `12px`–`13px`; primary VRAM numbers are `18px` bold monospace so they can be read from arm's length without squinting.
- **Zero Page Scroll:** The entire application locks to `100vw × 100vh`. Only the lower-left `References` grid (when >4 images exist) and the prompt `<textarea>` ever scroll.
- **Compact Stage, Generous Controls:** The middle stage intentionally takes only the remaining middle space (`flex: 1`) while the top ribbon (`~164px` total chrome) and bottom deck (`332px`) give comfortable room to options, 2-column references, and multi-line prompts.
- **Predictable Spatial Memory:** Just like MS Office or Lightroom, every category has a fixed tab (`Image Generation`, `Edit & Mask`, `Compare Grid`, `Size & VRAM`, `Projects`, `Technicals`) and every group inside a tab has a bottom uppercase label (`MODE`, `BATCH & RUN`, `CANVAS SIZE`, etc.).
