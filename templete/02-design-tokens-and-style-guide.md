# 02 — Design Tokens & Complete Style Guide

Copy these exact CSS custom properties (`:root`) and component rules to reproduce the visual system with 100% precision.

---

## 1. Color Tokens

| Token | Hex Value | Usage |
| :--- | :--- | :--- |
| `--bg-page` | `#F6F6F6` | Outer stage backdrop, status pills, VRAM meter card fill |
| `--bg-surface` | `#FFFFFF` | Top chrome, ribbon deck, stage artboard, prompt pane, cards, buttons |
| `--bg-subtle` | `#F0F0F0` | Hover state for tabs/buttons, inactive tab badges |
| `--bg-hover` | `#EAEAEA` | Secondary hover surface |
| `--ink-primary` | `#111111` | Primary text, brand mark border, VRAM weights bar, `Delete` hover |
| `--ink-secondary` | `#4A4A4A` | Labels, inactive tab text, subtitle copy |
| `--ink-muted` | `#767676` | Group labels, char counters, keyboard hints, file sizes |
| `--border-light` | `#E4E4E4` | Section dividers, ribbon group separators, card inner dividers |
| `--border-strong` | `#CCCCCC` | Interactive control borders (buttons, inputs, selects, ref cards) |
| `--border-ink` | `#111111` | Hover border on standard buttons |
| `--blue-600` | `#1D4ED8` | Primary CTA (`Generate image ↗`), active tab top bar & text, active seg-btn, toggles, VRAM tensors |
| `--blue-500` | `#2563EB` | Hover CTA, focus border, live status dot |
| `--blue-400` | `#3B82F6` | VRAM safety buffer segment (at `opacity: 0.45`) |
| `--blue-100` | `#DBEAFE` | Focus ring (`0 0 0 2px #DBEAFE`), route badge border |
| `--blue-50` | `#EFF6FF` | Active badge tint, hover dropdown item fill, chip hover fill |

---

## 2. Typography Stack

Load from Google Fonts (or self-host WOFF2 for offline LAN deployments):

```html
<link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:ital,wght@0,500;0,600;1,500&family=IBM+Plex+Mono:wght@400;500;600&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
```

| Role | Font Family | Size | Weight | Notes |
| :--- | :--- | :--- | :--- | :--- |
| **Stage Headline** (`What will you create?`) | `Cormorant Garamond`, Georgia, serif | `32px` | `500` | Line-height `1.15`, letter-spacing `-0.01em` |
| **Brand Name** (`Qwen / Image Studio`) | `Cormorant Garamond`, Georgia, serif | `20px` | `600` | Letter-spacing `-0.01em` |
| **VRAM Primary Readout** (`22.40 GiB`) | `IBM Plex Mono`, monospace | `18px` | `600` | High-contrast 24" 1080p readability |
| **Prompt Textarea** | `Inter`, sans-serif | `14px` | `400` | Line-height `1.55` |
| **Primary CTA Button** | `Inter`, sans-serif | `13.5px` | `600` | Height `38px`, padding `0 22px` |
| **MS Office Main Tabs** | `Inter`, sans-serif | `13px` | `500` (`600` active) | Height `34px`, padding `0 16px` |
| **Standard Controls / Inputs / Selects** | `Inter`, sans-serif | `12px` | `500` | Height `28px`–`30px` |
| **Numeric Inputs & Telemetry** | `IBM Plex Mono`, monospace | `11px`–`12px` | `400`–`600` | Right-aligned for numbers |
| **Ribbon Group Labels** (`MODE`, `SAMPLING`) | `Inter`, sans-serif | `10.5px` | `600` | Uppercase, `letter-spacing: 0.06em`, `#767676` |
| **Ref Card Buttons** (`Insert`, `Delete`) | `Inter`, sans-serif | `10.5px` | `500` | Height `20px`, padding `0 6px` |

---

## 3. Border Radii & Elevation

- `--radius-sm: 4px` — Buttons, inputs, selects, segmented groups, badges.
- `--radius-md: 6px` — Main tabs (top corners only), dropdown menus, reference cards, prompt textarea, VRAM box, Generate button.
- `--radius-lg: 8px` — Central Stage artboard frame.
- `999px` — Toggle switches, starter prompt chips, VRAM progress bar track.
- **Elevation:** Flat `1px` hairlines everywhere. Only open dropdown menus use a soft shadow (`0 10px 28px rgba(0, 0, 0, 0.12)`).

---

## 4. Core Component Specifications

### A. MS Office Main Tab (`.office-tab`)
- Inactive: transparent background, `#4A4A4A` text, `1px solid transparent`.
- Hover: `#F0F0F0` background, `#111111` text.
- Active (`.active`): `#FFFFFF` background, `#1D4ED8` bold text, `1px solid #E4E4E4` left/top/right border, `margin-bottom: -1px` to seamlessly merge into the ribbon deck below, plus a `2px` `#1D4ED8` top accent bar (`::after`).

### B. Segmented Control (`.seg-group` / `.seg-btn`)
- Wrapper: `1px solid #CCCCCC`, `border-radius: 4px`, `overflow: hidden`.
- Each button: `height: 28px`, `padding: 0 10px`, `1px solid #E4E4E4` right divider.
- Active segment: `background: #1D4ED8`, `color: #FFFFFF`, `font-weight: 600`.

### C. Toggle Switch (`.toggle-input`)
- `32px × 18px` pill (`border-radius: 999px`), `#D4D4D4` when off, `#1D4ED8` when checked.
- White `14px × 14px` circular knob (`top: 2px; left: 2px`), translates `14px` right when checked.

### D. Reference Card Buttons (`Insert` & `Delete`)
- Placed in the `28px` `.ref-meta` footer of each reference card alongside the file size (`312 KB`).
- **`Insert` (`.ref-btn-insert`):** Monochrome at rest; turns `#1D4ED8` fill with `#FFFFFF` text on hover.
- **`Delete` (`.ref-btn-delete`):** Monochrome `#4A4A4A` at rest; turns `#111111` fill with `#FFFFFF` text on hover (no loud red needed—stays true to B&W + Blue).

### E. Custom Scrollbars
- `6px` width/height, transparent track, `#CCCCCC` rounded thumb (`#999999` on hover).
