# Campus Drop — Design System (`DESIGN.md`)

## 1. Visual Direction & Brand Identity

- **App name:** Campus Drop (simple geometric drop-pin inline SVG mark; zero Swiggy branding, orange palette, remote images, fonts, or CDNs).
- **Palette:** Calm **teal** (`--cd-primary`: `#0d6e6e` light / `#2dd4bf` dark) paired with **indigo** (`--cd-accent`: `#3730a3` light / `#818cf8` dark) on cool neutral surfaces.
- **Typography & scale:** System UI stack (`--cd-font-sans`) + monospace (`--cd-font-mono` for QR countdowns/fallback tokens). Clear visual hierarchy with one `<h1>` (`1.5rem`) per page.
- **Geometry & motion:** Rounded `14px` cards (`--cd-radius-md`), subtle elevation shadows, minimum `44px` touch targets (`--cd-touch-min`), and `160ms` transitions that collapse to `0ms` under `prefers-reduced-motion: reduce`.
- **Theme support:** Automatic `prefers-color-scheme: dark` plus a manual theme toggle saved strictly under the single `cd_theme` `localStorage` key. All text/surface pairs meet **≥ 4.5:1** contrast and UI/border pairs meet **≥ 3.0:1** (`U-UI-01`).

## 2. Design Tokens (`apps/web/src/design/tokens.css`)

| Role | Light | Dark | Contrast Target |
|---|---|---|---|
| `--cd-surface` | `#f4f7f8` | `#0b1418` | Base canvas |
| `--cd-surface-raised` | `#ffffff` | `#132228` | Card surface |
| `--cd-surface-subtle` | `#e7eef0` | `#1c3038` | Interactive/selection fill |
| `--cd-text` / `--cd-text-muted` | `#102027` / `#43575e` | `#eef5f7` / `#9eb3b9` | ≥ 4.5:1 on surfaces |
| `--cd-primary` / `--cd-primary-contrast` | `#0d6e6e` / `#ffffff` | `#2dd4bf` / `#06211f` | ≥ 4.5:1 button label |
| `--cd-danger` / `--cd-danger-contrast` | `#be123c` / `#ffffff` | `#fb7185` / `#2a0610` | ≥ 4.5:1 alert/CTA |
| `--cd-border` | `#6f8389` | `#5e7880` | ≥ 3.0:1 against raised surface |

Semantic tones (`info`, `success`, `warning`, `danger`, `accent`) pair `-soft` backgrounds with `-text` foregrounds (all ≥ 4.5:1).

## 3. Core Primitives (`apps/web/src/components/`)

- **`AppShell`**: Sticky brand header on desktop (`≥ 768px`), single-row compact topbar on mobile (`390px`), skip-to-content link, role badge, `ConnectionDot`, theme toggle, logout action, desktop sidebar, and mobile bottom tab bar (`student` & `rider` only).
- **`StatusChip` & `Stepper`**: Driven from `ORDER_STATUS_META` (`apps/web/src/design/status.ts`). Always renders icon + plain-English label + tone (never color alone).
- **`Meter`**: Accessible capacity `role="progressbar"` switching cleanly between normal teal, `Low` warning (`≤ 20%`), and `Full` danger (`0` left, card disabled).
- **`Banner`**: `aria-live` status/alert banners and dismissible toast notifications (`risk.redirect`).
- **`Sheet`**: Focus-trapped modal dialog (`role="dialog"`, `aria-modal="true"`, `Tab`/`Shift+Tab` wrap, `Escape` closes, focus restoration on close).
- **`QrCard` & `CountdownRing`**: Client-rendered QR data URL (`qrcode`), server-driven countdown ring (`expiresAt`), one-click copy (`navigator.clipboard` with read-only select fallback).
- **`Fields` (`Input`, `Select`, `TextArea`), `QtyStepper`, `Button`, `Card`, `EmptyState`, `Skeleton`, `Icon`**: Self-contained inline SVGs (`~24` icons), accessible labels/descriptions, `44px` controls.

## 4. Layout & Copy Guidelines

- **Viewport split:** Student and rider experiences are designed mobile-first (`390×844`) with stacked cards, sticky order summary bar, and bottom tabs. Hub desk and metrics remain desktop-first inside the sidebar shell (restyled in U2).
- **Copy tone:** Short, friendly, plain English. Raw enum/error codes (`SLOT_FULL`, `TOKEN_USED`) and HTTP status numbers never appear in the UI (`U-UI-02`). Totals carry the explicit label `"Pay at pickup (demo)"`.
- **Reference patterns:** `docs/design/reference/` did not exist in the workspace (confirmed in `P8U1-preflight.txt`), so layout patterns were designed directly from the mobile-first hierarchy rules above.

## 5. Visual Review Findings & Fixes Applied

After capturing all 51 initial screenshots (`light-390`, `dark-390`, `light-1280`) and reviewing them directly:
1. Tightened the mobile topbar so `"Campus Drop"` (`white-space: nowrap`) and action controls fit in a single `56px` row without wrapping or causing horizontal overflow at `390px` (verified by `T-UI-07` `scrollWidth <= innerWidth`).
2. Added `flex-shrink: 0` on `.cd-banner svg` so warning/danger icons keep their crisp `18px` size inside multi-line banners (`FAILED_PICKUP` and `SLOT_FULL`).
3. Added `--cd-danger-contrast` so solid danger actions meet ≥ 4.5:1 contrast in dark mode as well as light mode.
