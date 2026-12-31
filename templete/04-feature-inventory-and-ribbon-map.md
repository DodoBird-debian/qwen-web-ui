# 04 — Complete Feature Inventory & Ribbon Map

Every single control, modal, endpoint parameter, and shortcut from the original `http://192.168.2.5/` (`config.json` + `/assets/index-BUWW16JO.js`) has been audited and mapped to its exact location in the new UI.

---

## 1. Top Title Bar (Always Visible)

| Control | Original Equivalent | Notes for Wiring |
| :--- | :--- | :--- |
| `Qwen / Image Studio 2.1` | Top-left brand header | Resets view or returns to default stage |
| 6 MS Office Main Tabs | Replaced both left & right sidebars | Switches active `.ribbon-panel` (`generation`, `edit`, `grid`, `vram`, `projects`, `technicals`) |
| `Size & VRAM` badge (`22.4 / 48 GiB`) | Sidebar VRAM summary | Live-updated from `vramEstimator()` so user sees VRAM even while on other tabs |
| `Projects` badge (`12`) | `historyLimit: 12` | Shows count of saved/recent items |
| `Independent workspace` pill | Header workspace indicator | Reflects local session status |
| Model pill (`Qwen-Image 2.1 Turbo · kvvrwkisxhk8h7`) | Header endpoint pill | Clicking jumps to `Technicals` tab or opens RunPod connection dialog |

---

## 2. Ribbon Tab 1: `Image Generation` (Default Active)

| Group | Controls Included | Original Feature / Field |
| :--- | :--- | :--- |
| **MODE** | `Create Alt+1` / `Edit` segmented toggle; Dropdown: `Whole image Alt+2`, `Paint an area Alt+3`, `Extend edges Alt+4` | Left sidebar mode switcher & keyboard shortcuts |
| **BATCH & RUN** | Count segmented buttons (`1`, `4`, `10`, `20`); `Images / request` select (`Up to 4 / req`, `Up to 3`, `Up to 2`, `1 · separate`); `Separate output jobs` toggle | `Images & requests`, `num_images`, `Images per request`, `Separate output jobs` |
| **CANVAS SIZE** | Ratio/resolution select (`1024 × 1024 · 1K`, `512 × 512 · Draft`, `1328 × 1328 · 2K Native`, `1664 × 928 · 16:9`, `928 × 1664 · 9:16`, `Custom`); `W` & `H` numeric inputs | `Canvas size`, `width`, `height` |
| **SAMPLING** | `Steps` numeric input (`8` locked on Turbo); Base presets (`Fast · 25`, `Quality · 40`); `CFG` slider (`1.0`–`4.0`); `Seed` input (`-1`) + randomize (`⤨`) button | `num_inference_steps`, `true_cfg_scale`, `seed` |
| **OUTPUT & ALPHA** | `Format` select (`PNG`, `WebP`, `JPEG`); `Quality` numeric input (`95`, disabled for PNG); `Transparent (RGBA)` toggle; `Wrap RGBA prompt` toggle | `output_format`, `quality`, `transparent`, `transparent_prompt_wrap` |

---

## 3. Ribbon Tab 2: `Edit & Mask`

| Group | Controls Included | Original Feature / Field |
| :--- | :--- | :--- |
| **PAINT & CANVAS TOOLS (ALT+3)** | `Load source`; Tool segmented group (`Brush`, `Erase`, `Rect`, `Ellipse`, `Pan`); `↶ Undo`, `↷ Redo`, `Invert`, `Clear`; `Zoom` select (`50%`, `Fit`, `150%`, `200%`, `400%`) | `#view-editor` inpaint toolbar |
| **MASK GEOMETRY** | `Size (60)`, `Feather (12)`, `Context (64)` numeric inputs; `Crop around mask` toggle; `Import mask`, `Export mask` | Mask brush & composite controls |
| **EXTEND EDGES / OUTPAINT (ALT+4)** | `T`, `R`, `B`, `L` padding (px); `Blend px` (`0` preserves original); `Anchor` (`Centre`, `Top / left`, `Bottom / right`); `Target ratio` (`1:1`, `16:9`, `9:16`, `3:2`) + `Apply target ratio` | Outpaint / Extend canvas controls |

---

## 4. Ribbon Tab 3: `Compare Grid`

| Group | Controls Included | Original Feature / Field |
| :--- | :--- | :--- |
| **X-AXIS (COLUMNS)** | `Columns` select (`Steps`, `CFG`, `Seed`); `Values` comma-separated text input (`8, 16, 25, 40`) | XY Grid column sweep |
| **Y-AXIS (ROWS)** | `Rows` select (`None · one-axis strip`, `CFG`, `Steps`, `Seed`); `Values` comma-separated text input (`1.0, 2.0, 3.0`) | XY Grid row sweep |
| **COMPARISON TOOLS** | `Compare prompts`, `Edit guide instruction` | Prompt comparison & edit instruction builder |

---

## 5. Ribbon Tab 4: `Size & VRAM` (Designed for 24" 1080p Legibility)

| Group | Controls Included | Original Feature / Field |
| :--- | :--- | :--- |
| **GPU BUDGET** | `GPU Preset` (`48 GiB · AMPERE_48`, `24 GiB · L4/4090`, `80 GiB · A100/H100`, `Custom`); `VRAM (GiB)` (`48`); `Safety` (`3` GiB, `0–10`) | `config.json` (`gpuGiB: 48`, `gpuPool: "AMPERE_48"`, `safetyGiB: 3`) + `#profile-dialog` |
| **MEMORY STRATEGY** | `CPU Offload` select (`Model offload`, `Sequential offload (conservative)`, `None`); `Reference KV cache` toggle (`faster, +VRAM`) | `offload` / `workerOffload`, Reference KV cache |
| **PREDICTED VRAM & PAYLOAD BREAKDOWN** | `18px` bold peak readout (`22.40 GiB / 48.00 GiB buffered peak (46.7%)`); Route pill (`Parallel · 1× physical batch · Fits (+25.60 GiB)`); 3-segment bar (`Weights #111`, `Worker tensors #1D4ED8`, `Safety #3B82F6/45%`); Legend + `Payload: 1.48 / 10 MB` | Original `VRAM estimate` breakdown (rebuilt for instant scannability) |

---

## 6. Ribbon Tab 5: `Projects`

| Group | Controls Included | Original Feature / Field |
| :--- | :--- | :--- |
| **WORKSPACE PERSISTENCE** | `Saved projects / series (4) ▾` dropdown; `▤ Save project locally`; `Image history ▾`; `↶ Job history (12)`; `All jobs ↗`; `Enable browser storage` toggle | Left sidebar project persistence + `historyLimit: 12` |
| **PORTABILITY** | `Import JSON`, `Export JSON`, `Shortcuts` | Project JSON export/import (`max 10 MB`, includes base64 images) |
| **PROMPT LIBRARY** | `✧ Ready-to-use prompts ▾` dropdown (`Isolated Product Packshot (RGBA)`, `3D Sticker Asset (RGBA)`, `Game & UI Asset (RGBA)`, `Minimalist Still Life`, `Small Worlds Diorama`); `Browse images` | Original `Prompts` modal presets |

---

## 7. Ribbon Tab 6: `Technicals`

| Group | Controls Included | Original Feature / Field |
| :--- | :--- | :--- |
| **RUNPOD CONNECTION** | Model switcher (`Turbo kvvrwkisxhk8h7` / `Base as53m6a03455tj`); `Check endpoint health`; `RunPod API key` password input; `Connect RunPod ↗`; `Use endpoint default` | `#connection-dialog` + `config.json` `models.turbo` & `models.base` |
| **PIPELINE POLICY** | `Reference proc.` (`1024 · default`, `512 · lower memory`); `Delivery policy` (`fit · auto-fit ≤ 8 MB`, `original · full-size`) | `output_resolution` / `reference_processing`, `delivery_policy` |
| **RECOVERY & DIAGNOSTICS** | `Resume RunPod job ID...` input; `Check job`, `Retry failed`, `Continue missing`; `{ } Preview API JSON`; `Use model defaults`; `Reset all` | Job recovery actions + `Preview API request JSON` + `Reset` |

---

## 8. Stage & Bottom Deck

- **Stage Top-Right:** `Current generation` / `Results` segmented toggle + `{ } API` button.
- **Stage Center:** Empty-state prompt starters (`Still life ↗`, `Small worlds ↗`, `Portrait ↗`, `Isolated Product (RGBA) ↗`).
- **Lower-Left References (`380px`):** `References 5 / 10`, `Auto-fit 10 MB`, `+ Add`, 2-column scrollable grid where each card displays `[imgN]` badge, size (`312 KB`), **`Insert`**, and **`Delete`**.
- **Lower-Right Prompt Composer (`1fr`):** `Your prompt (0 / 20,000)`, textarea, expandable `Negative:` input, `+ Negative prompt · enable with CFG 2`, `+ Image tag`, `✧ Prompts`, payload readout (`1 image · 1 request` / `1.48 / 10 MB · PNG 1K`), and primary **`Generate image ↗`** CTA.
