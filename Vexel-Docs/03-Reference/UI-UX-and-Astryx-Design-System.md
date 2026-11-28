---
title: UI/UX Specification, Astryx Workflow & Fluid Motion
description: Design system workflow (@astryxdesign/core), state architecture, virtualization, desktop interactions, accessibility, and motion rules.
type: reference
quadrant: reference
status: active
updated: 2026-11-28
tags:
  - vexel/reference
  - vexel/ui
aliases:
  - UI/UX Specification
  - Astryx Design System
  - Frontend Architecture
related:
  - "[[00-Home]]"
  - "[[ADR-0005-Astryx-Design-System-and-Fluid-UI]]"
---

# UI/UX Specification, Astryx Workflow & Fluid Motion

> [!important] Language & Design System Mandate
> 1. **100% Professional English UI:** Every button, menu item, breadcrumb, empty state, tooltip, error message, and `aria-label` must use crisp, active-voice English (Chicago Title Case for primary actions/headings, Sentence case for descriptions and helper text).
> 2. **Mandatory Astryx CLI Workflow (`v0.7.17`):** Never hand-code pages from raw `<div>`/`<span>`, imported `.css`/`@apply`, or hardcoded `#hex`/`px`. Always run inside `apps/web`:
>    - `bunx astryx build "<what the page is for>"`
>    - `bunx astryx template <name> <path>`
>    - `bunx astryx component <Name>` (inspect props before using; buttons/badges/tabs/tokens take `label`, booleans start with `is`/`has`, inputs take `value` and `onChange`, numeric `<Text>` uses `hasTabularNumbers`).
>    - Required CSS & Theme Setup: `@astryxdesign/core/reset.css` + `@astryxdesign/core/astryx.css` in `src/styles/globals.css`, `@astryxdesign/theme-neutral@0.7.17` wired via `src/astryx-themes.ts` (`<Theme theme={themes[defaultThemeSlug]}>`), and `bunx astryx doctor --built dist` verified before delivery.

---

## 1. Visual Direction & Anti-Slop Discipline

Synthesizing our `astryx`, `ui-taste`, `ui-ux-pro-max`, `apple-design`, and `web-design-guidelines` standards:

- **Aesthetic Archetype:** Precision Desktop-Class Cloud Workspace (clean, structured, high-craft utility inspired by Microsoft OneDrive, Linear, and Apple iCloud Drive — zero decorative SaaS fluff).
- **Consumer-Simple Client Law (Invisible Complexity):** Advanced engineering belongs beneath the surface, never in the user's face. Never expose internal terminology (`Multipart`, `Chunk`, `Presigned URL`, `Node`, `Materialized Path`, `UUID`, `SQLite/S3`) in user-facing copy. Show calm, human-centered actions (`Upload Files`, `New Folder`, `Share Link`, `Restore`) and hide advanced options behind progressive disclosure (e.g., optional password/expiry toggles inside the Share modal).
- **Anti-Slop Pre-Flight Rules:**
  1. **Single Locked Accent Hue:** One primary brand blue token (`--color-primary` / Astryx primary token) reserved strictly for primary CTAs, active navigation indicators, selection rings, and upload progress. Semantic tokens (`destructive`, `warning`, `success`) are used only for status.
  2. **Single Neutral Family:** Cool slate neutrals with high-legibility foreground contrast ($\ge 4.5:1$ WCAG AA in both Light and Dark themes).
  3. **Zero Emoji in Chrome:** Never render emoji (`📁`, `🗑️`, `✨`) as UI icons. Use Astryx icons / `lucide-react` SVGs with `aria-hidden="true"` on decorative icons and explicit `aria-label` on icon-only buttons.
  4. **Tabular Numerals:** Apply `font-variant-numeric: tabular-nums` on all file sizes, upload transfer speeds, progress percentages, and modified timestamps so columns never jitter.
  5. **Complete State Cycles:** Every data view implements 4 states:
     - *Loading:* Geometry-matched skeletons (never spinning full-screen blockers on folder navigation).
     - *Empty:* Composed empty state with clear explanation + primary drop/upload CTA.
     - *Populated:* Virtualized 60 FPS canvas.
     - *Error:* Inline actionable error banner with retry button.

---

## 2. State Management Architecture

### 2.1 Server State (`@tanstack/react-query`)
- Canonical Query Keys:
  - `['system', 'status']`
  - `['auth', 'me']`
  - `['nodes', 'list', { parentId, sortBy, sortDir, starred, trashed }]`
  - `['nodes', 'search', { q, type }]`
  - `['shares', 'owner']`
  - `['public-share', token, 'info']` & `['public-share', token, 'nodes', { parentId }]`
- **Optimistic Mutations (`< 16ms` perceived latency):** `rename`, `star`, `move`, and `trash` update the cached `['nodes', 'list', ...]` immediately and roll back with an error toast only on server failure.

### 2.2 Client UI State (`zustand`)
- `useSelectionStore`: `selectedIds: Set<string>`, `anchorId: string | null`, supporting single click, `Ctrl/Cmd + Click` toggle, `Shift + Click` contiguous range selection, `Ctrl/Cmd + A` select all, and `Escape` clear.
- `useViewStore`: `viewMode: 'grid' | 'list'`, `sortBy`, `sortDir`, `isSidebarCollapsed`, `isDetailsPaneOpen` (persisted via versioned key `vexel:view:v1` in `localStorage`).
- `useUploadStore`: Global background queue surviving route navigation (`queued | uploading | paused | completed | error`, byte progress, smoothed `bytesPerSec`, retry counter, abort controller).

---

## 3. High-Performance Workspace Interactions

1. **Virtualized Canvas (`@tanstack/react-virtual`):**
   - *List View:* Row virtualization over tabular columns (`Name`, `Modified`, `Size`, `Actions`).
   - *Grid View:* Row virtualization with dynamic column count computed via `ResizeObserver` so folders with `10,000+` photos maintain 60 FPS and minimal DOM nodes.
2. **Desktop-Grade Manipulation:**
   - **OS Drag & Drop:** Full-window dropzone overlay supporting recursive directory trees via `DataTransferItem.webkitGetAsEntry()`.
   - **Internal Drag & Drop (`@dnd-kit`):** Drag single or multi-selected items onto target folders or any ancestor segment in the `BreadcrumbBar` (with keyboard alternative via "Move to…" modal for WCAG compliance).
   - **Rubber-Band Marquee Selection:** Pointer-drag on empty canvas space draws a translucent selection rectangle with `setPointerCapture` and 1:1 tracking.
   - **Keyboard Shortcuts:**
     | Shortcut | Action |
     | :--- | :--- |
     | `Enter` | Open selected folder or launch `PreviewModal` for selected file |
     | `Space` | Quick-toggle `PreviewModal` on focused node |
     | `F2` | Open inline/modal Rename for selected node |
     | `Delete` / `Backspace` | Move selected nodes to Trash (with Undo toast) |
     | `Ctrl/Cmd + A` | Select all items in active folder |
     | `Escape` | Dismiss active modal / context menu, or clear selection |
3. **Resumable Chunked Upload Engine:**
   - Slices files via `Blob.prototype.slice` into `5 MiB` chunks.
   - Bounded concurrency: max `2` active files × max `3` concurrent chunks per file.
   - Automatic retry (`3` attempts with `1s -> 2s -> 4s` exponential backoff) on transient network errors.
   - `beforeunload` browser guard active whenever `uploading` tasks exist.

---

## 4. Fluid Motion & Accessibility Standards (`apple-design` + `web-design-guidelines`)

- **Immediate Press Feedback:** Respond on `pointerdown` (`:active` subtle scale `0.98` on buttons/cards, background tint on list rows — never scale list rows).
- **Interruptible Compositor Motion:** Animate `transform` and `opacity` only (`never transition: all`). Modals and context menus originate from their trigger (`transform-origin`), enter under `200ms` strong ease-out or critically damped spring (`bounce: 0`), and exit faster (`120–150ms`).
- **Accessibility Non-Negotiables:**
  - Respect `@media (prefers-reduced-motion: reduce)` (collapse spatial transforms to crisp opacity cross-fades) and `@media (prefers-reduced-transparency: reduce)`.
  - Visible `:focus-visible` rings on every interactive control (`never outline: none` without replacement).
  - Minimum `44×44px` touch hit targets on coarse pointers (`@media (pointer: coarse)`), `touch-action: manipulation`, and safe-area padding (`env(safe-area-inset-*)`) for mobile/tablet browsers.
