---
title: UI/UX Specification, Astryx Workflow & Fluid Motion
description: Design system workflow (@astryxdesign/core), state architecture, virtualization, desktop interactions, accessibility, and motion rules.
type: reference
quadrant: reference
status: active
updated: 2026-12-01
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

> [!note] Target UI Contract
> This document defines the required UI/UX for planned and existing screens; it does not mean every screen or interaction is implemented. The current frontend contains setup/authentication pages and a basic drive shell. See [[Implementation-Roadmap]] for delivery status.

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

- **Aesthetic Archetype:** Precision Desktop-Class Cloud Workspace (clean, structured, high-craft utility inspired by Microsoft OneDrive, Linear, and Apple iCloud Drive - zero decorative SaaS fluff).
- **Consumer-Simple Client Law (Invisible Complexity):** Advanced engineering belongs beneath the surface, never in the user's face. Never expose internal terminology (`Multipart`, `Chunk`, `Presigned URL`, `Node`, `Materialized Path`, `UUID`, `SQLite/S3`) in user-facing copy. Show calm, human-centered actions (`Upload Files`, `New Folder`, `Share Link`, `Restore`) and hide advanced options behind progressive disclosure (e.g., optional password/expiry toggles inside the Share modal).
- **Anti-Slop Pre-Flight Rules:**
  1. **Single Locked Accent Hue:** One primary brand blue token (`--color-primary` / Astryx primary token) reserved strictly for primary CTAs, active navigation indicators, selection rings, and upload progress. Semantic tokens (`destructive`, `warning`, `success`) are used only for status.
  2. **Single Neutral Family:** Cool slate neutrals with high-legibility foreground contrast ($\ge 4.5:1$ WCAG AA in both Light and Dark themes).
  3. **Zero Emoji in Chrome:** Never render emoji (`📁`, `🗑️`, `✨`) as UI icons. Use Astryx icons or `react-icons` SVGs with `aria-hidden="true"` on decorative icons and explicit `aria-label` on icon-only buttons.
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

### 3.1 OneDrive-Inspired Drive Table, Sorting & Selection Action Bar

The authenticated `/drive` workspace follows a calm, structured **Microsoft OneDrive** interaction model:

1. **Three-Tier Vertical Rhythm:**
   - **Directory Header:** Displays the active destination heading (`My Files`, `Starred`, `Trash`) or heading-scale `Breadcrumbs` (`My Files > Documents`) on the left, with Search and the primary `+ New` dropdown on the right.
   - **Contextual Selection Action Bar:** Positioned directly **between** the directory header and the file table container. It appears only when one or more items are selected, exposing relevant single/batch actions (`Download`, `Star`/`Unstar`, `Rename` when 1 item is selected, `Move to Trash` - or `Restore` and `Delete permanently` in Trash) on the left and a dismissible `× N selected` chip on the right.
   - **Elevated File/Folder Table Container:** Rounded surface holding the tabular file list with generous row breathing room.
2. **Zero Per-Row Action Clutter:**
   - Do **not** render three-dots (`...`) menus or action buttons on every row. Keeping rows free of repeated controls reduces DOM overhead and preserves visual calm.
3. **Clear Navigation vs. Selection Targets:**
   - Clicking a **folder or file name** opens the folder or downloads/previews the file.
   - Clicking **anywhere else on the row** (or its leading selection checkbox) selects/toggles the row, applying an accent-tinted row highlight and active checkmark indicator.
   - On hover-capable devices, keep unchecked selection markers quiet until a row is hovered or focused; keep selected markers visible. Keep markers visible on coarse pointers so selection never depends on hover.
   - Support multi-select, `Shift + Click` range selection, `Ctrl/Cmd + A` select all, and `Escape` to clear selection.
4. **Server-Backed Column Sorting:**
   - Column headers (`Name`, `Modified` / `Deleted`, `File size`) toggle `ASC` / `DESC` sorting via `GET /api/nodes?sortBy=...&sortDir=...` while keeping folders grouped before files.
5. **Explicit Column Alignment:**
   - Keep row selection in its own centered checkbox column, followed by a narrow centered file-type icon column. Give the icon header and each row icon accessible names; the `Name` column contains the file or folder name, not its type icon.
   - Give `Name` the majority of the table width; keep `Modified` / `Deleted` and `File size` compact at the right side of the table, with their headings and values left-aligned, including folder size placeholders (`-`).
   - Use the same horizontal content inset for the directory toolbar and table so their edges align.
   - Keep selection indicators visually compact while preserving the row's full interaction area; use primary text contrast for metadata in selected rows.
   - Allow users to resize the `Name`, `Modified` / `Deleted`, and `File size` columns with Astryx's accessible pointer and keyboard controls; maintain pointer capture until the drag ends, keep selection and file-type columns fixed, and retain adjusted widths for the mounted table view. Keep resize lines hidden until their handles are hovered or focused, and constrain them to the header.
   - Show geometry-matched skeleton rows during list and search loading while keeping the table headings visible.

### 3.2 Virtualization, Drag & Drop & Upload Engine

1. **Virtualized Canvas (`@tanstack/react-virtual`):**
   - *List View:* Row virtualization over tabular columns (`Name`, `Modified`, `Size`, `Actions`).
   - *Grid View:* Row virtualization with dynamic column count computed via `ResizeObserver` so folders with `10,000+` photos maintain 60 FPS and minimal DOM nodes.
2. **Desktop-Grade Manipulation:**
   - **OS Drag & Drop:** Full-window dropzone overlay supporting recursive directory trees via `DataTransferItem.webkitGetAsEntry()`.
   - **Internal Drag & Drop (`@dnd-kit`):** Drag single or multi-selected items onto target folders or any ancestor segment in the `BreadcrumbBar` (with keyboard alternative via "Move to…" modal for WCAG compliance).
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

- **Immediate Press Feedback:** Respond on `pointerdown` (`:active` subtle scale `0.98` on buttons/cards, background tint on list rows - never scale list rows).
- **Interruptible Compositor Motion:** Animate `transform` and `opacity` only (`never transition: all`). Standard modal dialogs stay centered and enter with a center-origin scale/fade under `200ms`; menus and popovers originate from their trigger. Dialog motion must not travel diagonally from the trigger. Keep exits faster (`120–150ms`) and honor reduced-motion preferences.
- **Dialog Dismissal, Alignment & Surfaces:** Use Astryx `Dialog` and its `purpose` behavior. Align the dialog title and body content to the same internal inset. Ordinary, short forms such as **New folder** may use `purpose="info"` so users can dismiss with Escape or a backdrop click; use `purpose="form"` when protecting in-progress edits from accidental backdrop dismissal matters, and `purpose="required"` only when a response is mandatory. Keep standard dialog surfaces opaque and token-based, without glass blur. Keep the semantic `--color-overlay` scrim strong enough to distinguish the modal without obscuring the page, including in dark mode.
- **Accessibility Non-Negotiables:**
  - Respect `@media (prefers-reduced-motion: reduce)` (collapse spatial transforms to crisp opacity cross-fades) and `@media (prefers-reduced-transparency: reduce)`.
  - Visible `:focus-visible` rings on every interactive control (`never outline: none` without replacement).
  - Minimum `44×44px` touch hit targets on coarse pointers (`@media (pointer: coarse)`), `touch-action: manipulation`, and safe-area padding (`env(safe-area-inset-*)`) for mobile/tablet browsers.

---

## 5. Shared Settings Dialog & Admin Dashboard Entry

> [!note] Target UI Contract - Not Yet Implemented
> The settings dialog and its admin-only dashboard entry are planned frontend work. Their presence here does not mean they are available in the current app.

- Provide one Settings dialog to every authenticated user, including administrators. Administrators use the same user settings as everyone else; do not create a separate admin-only settings dialog.
- Use a two-pane dialog: searchable, grouped settings navigation on the left and the selected settings page on the right, with a clear close control. Keep the controls focused on Vexel's actual capabilities rather than copying unrelated categories from visual references.
- Place the theme preference in **Settings → Appearance** when the dialog is implemented. Keep the theme control out of the Drive toolbar. Until then, an unset theme preference defaults to **System** and follows the operating system's `prefers-color-scheme`; an existing saved preference remains in effect.
- Show administrators one additional, role-gated **Admin Dashboard** navigation action that opens the separate `/admin` console. The shared Settings dialog remains available to administrators, while `/admin` continues to use its own admin authorization.
