---
title: Mobile & Portrait Tablet UI/UX Specification
description: Responsive breakpoints, touch-first ergonomics, portrait navigation, gesture rules, and Astryx adaptations for phones and portrait tablets.
type: reference
quadrant: reference
status: active
updated: 2027-01-01
tags:
  - vexel/reference
  - vexel/ui
  - vexel/mobile
aliases:
  - Mobile UI Specification
  - Portrait Tablet UX
  - Responsive Touch Guidelines
related:
  - "[[00-Home]]"
  - "[[UI-UX-and-Astryx-Design-System]]"
  - "[[Implementation-Roadmap]]"
  - "[[ADR-0005-Astryx-Design-System-and-Fluid-UI]]"
---

# Mobile & Portrait Tablet UI/UX Specification

> [!note] Delivery Status
> Core Phase 5 mobile & portrait adaptations (responsive `AppShell` navigation drawer below `1024px`, phone portrait bottom destination bar `< 640px`, collapsible mobile search bar, coarse-pointer tap-to-open & disabled marquee/DnD, 2-column portrait Tile Grid, compact 2-line Phone List layout, responsive `DriveDetailsPane` Drawer/BottomSheet, upload tray safe-area offset, collapsed-by-default PDF/Office thumbnail rails below `768px`, native Back history stack with Home-Rooted Single-Top Secondary Tabs, Flutter-style Pull-to-Refresh, and custom Astryx `"Leave Vexel?"` exit confirmation dialog) are **implemented** and verified across unit tests and live Chrome mobile (`390x844` touch) E2E. Full tablet (`768x1024`) viewport E2E coverage remains tracked in [[Implementation-Roadmap]].

> [!important] Core Principle: One Calm Workspace, Zero Compromised Touch Ergonomics
> Keep the consumer-simple OneDrive/iCloud Drive clarity on every screen size. Never shrink desktop tables, `580px` dialogs, or hover-dependent interactions onto a `390px` portrait screen - adapt the layout shell, touch targets, and gesture rules cleanly using **Astryx Design System** components and tokens.

---

## 1. Breakpoints, Pointer Classes & Viewport Units

Design and test all responsive rules across three layout tiers and two pointer classes:

| Tier | Viewport Width | Target Devices | Primary Navigation Shell |
| :--- | :--- | :--- | :--- |
| **Phone Portrait** | `< 640px` (`< 40rem`) | iPhone, Android phones (`360px–430px`) | Top compact header + **Bottom Navigation Bar** (`My Files`, `Starred`, `Shared`, `Trash`) + slide-over account/storage drawer |
| **Tablet Portrait / Large Phone** | `640px – 1023px` (`40rem – 63.9rem`) | iPad / Android tablets in portrait (`768px–834px`), foldables | Top compact header + **Slide-over Navigation Drawer** (toggled via menu button) |
| **Desktop / Tablet Landscape** | `>= 1024px` (`>= 64rem`) | Laptops, desktops, iPad landscape | Persistent collapsible & resizable `DriveSidebar` (existing v1.0.0 behavior) |

### Mandatory Viewport & Safe-Area Rules
1. **Dynamic Viewport Height (`100dvh`):** Use `100dvh` (never static `100vh`) for the workspace shell, fullscreen modals (`FilePreviewModal`), and drawers so mobile browser address bars and virtual keyboards (`visualViewport`) never clip bottom controls.
2. **Safe-Area Insets:** Apply `env(safe-area-inset-top)`, `env(safe-area-inset-bottom)`, `env(safe-area-inset-left)`, and `env(safe-area-inset-right)` padding to pinned headers, bottom navigation bars, floating selection docks, and fullscreen preview toolbars (supporting iPhone/Android notches and home indicators).
3. **Zero Horizontal Overflow:** Document root and `/drive` / `/s/:token` shells must never produce horizontal page scroll (`scrollWidth <= innerWidth`) at `360px` width.

---

## 2. Touch-First Ergonomics & Gesture Rules

```mermaid
flowchart LR
    Pointer{"Pointer Type<br/>(@media pointer: coarse)"} -->|Touch / Coarse| TouchRules["44x44px hit targets<br/>Tap row to open, tap checkbox or long-press (350ms) to select<br/>Disable marquee & DnD drag"]
    Pointer -->|Mouse / Fine| DesktopRules["Desktop click-row-to-select<br/>Shift/Ctrl multi-select<br/>Marquee & DnD enabled"]
```

1. **Minimum `44×44px` Touch Targets:** Under `@media (pointer: coarse)`, all interactive controls (toolbar buttons, checkboxes, breadcrumb segments, preview dock controls, dialog close buttons, and menu items) must provide at least a `44×44px` touch hit area (even when the visual icon remains `16px–20px`).
2. **Clear Tap vs. Select Behavior on Touch:**
   - **Default (No active selection):** Tapping anywhere on a file or folder row/card **opens** it (navigates into folder or opens `FilePreviewModal`). Tapping the leading selection checkbox (or **long-pressing `350ms`** on a row/tile) enters multi-select mode.
   - **Selection Mode Active (`selectedIds.size > 0`):** Tapping any row/tile toggles its selection immediately, and a sticky **Selection Action Bar** appears with a clear `Cancel` / `× N selected` exit control.
   - **Always-Visible Touch Markers:** On `@media (pointer: coarse)`, keep leading selection markers visible (or cleanly aligned) rather than hiding them behind `:hover`.
3. **Disable Desktop Pointer Conflicts on Touch:**
   - Disable `useMarqueeSelection` on coarse pointers so vertical finger scrolling never draws a selection box.
   - Disable `@dnd-kit` `MouseSensor` / `PointerSensor` row dragging on `< 1024px` or coarse pointers so finger scrolling never accidentally drags files into folders (use `Move to` in the Selection Action Bar instead).
4. **Native Touch Scrolling & Calm Tap Feedback:** Preserve native momentum scrolling (`-webkit-overflow-scrolling: touch`, `overscroll-behavior-y: contain` inside modals/drawers and pull-to-refresh hosts) and keep custom scrollbars scoped to `@media (hover: hover) and (pointer: fine)`. On `@media (pointer: coarse)`, suppress separate text-button underline/pill/scale feedback on `[data-vexel-node-open]` and apply a unified, scroll-safe whole-row/whole-tile Astryx `usePressFeedback()` tint plus `-webkit-touch-callout: none` while keeping desktop (`pointer: fine`) hover and click behavior unchanged.
5. **Native Back Navigation, Pull-to-Refresh & Mobile Exit Guard (`history-navigation.ts`, `PullToRefreshSurface`):**
   - **Preview Back Stack:** Opening `FilePreviewModal` records `vexelPreviewPushed` in TanStack Router `HistoryState`. Pressing Back closes the preview without re-opening it (cold-loaded `?preview=` links fall back to `replace: true`), and `FilePreviewModal` reserves a `24px` horizontal edge margin so image swipes never conflict with OS Back gestures.
   - **Home-Rooted Single-Top Secondary Tabs:** `My Files` acts as Home; switching between secondary tabs (`Starred`, `Shared`, `Trash`) replaces the active secondary entry so one Back press returns directly to `My Files`.
   - **Custom Mobile Exit Confirmation (`useMobileExitGuard`):** Active only on coarse-pointer devices at `My Files` root (gated on `!router.history.canGoBack()`), presenting an Astryx `<Dialog role="alertdialog">` (`"Leave Vexel?"`, primary auto-focused **Stay** using `router.history.forward()`, secondary **Leave**, transfer-aware warning + `beforeunload` suppression when uploads are active, and a non-modal `"Press Back again to close"` toast fallback for fresh tabs / standalone PWAs).
   - **Flutter-Style Pull-to-Refresh (`PullToRefreshSurface`):** On touch devices in Private Drive and Public Share, pulling down at `scrollTop <= 1` drops a `44x44px` circular floating indicator from `env(safe-area-inset-top)` (single clockwise `RotateRightIcon` rotating with pull progress -> Astryx `<Spinner size="md" aria-label="Refreshing" />` with zero visible text). Disabled while any `dialog[open]` is active and attaches zero listeners on desktop.

---

## 3. Navigation Shell & Workspace Chrome (`DriveWorkspaceShell`)

### 3.1 Top Header & Search Adaptation (`< 1024px`)
- **Left:** Hamburger menu button (opening the slide-over `DriveSidebar` drawer with account info, `Storage` meter, `Workspace Settings`, and `Sign out`), followed by a truncated single-line current folder title (or horizontal scrollable `Breadcrumbs` showing parent + current folder).
- **Right:** Icon-only **Search** button (expands a full-width inline search bar with `×` dismiss when tapped on `< 640px`). On tablet (`640px–1023px`), the primary **`+ New`** dropdown remains in the top toolbar; on phone portrait (`< 640px`), creation moves to a thumb-reachable bottom-right **`MobileCreateFab`** speed-dial (`56×56px` circular Astryx `IconButton` expanding into pill sub-actions: `New folder`, `Upload files`, `Upload folder` in `/drive`, and `New folder` / `Upload files` for `EDITOR` guests on `/s/:token`).
- **Phone Portrait (`< 640px`) Bottom Navigation & Zero-Collision Floating Stack:** Pin a 4-item bottom bar (`My Files`, `Starred`, `Shared`, `Trash`) above `env(safe-area-inset-bottom)` with `44px+` tap targets so core destinations are one thumb-tap away. Position phone toasts at the top center (`LayerProvider` `position="topEnd"`, `maxVisible: 2`) and lift `MobileCreateFab` automatically above `UploadQueueCard` using its `ResizeObserver`-measured `--vexel-upload-tray-height` so toasts, transfer progress, and the FAB never overlap.

### 3.2 Contextual Selection Bar, Details Inspector & `UploadQueueCard`
- **Selection Action Bar (`DriveSelectionBar`):** On `< 640px`, dock the selection bar cleanly at the bottom (or pinned below the header) as a single horizontal row displaying the top 2–3 context actions (`Share`, `Download`, `Move to` / `Trash`) and spilling remaining actions (`Copy to`, `Star`, `Rename`, `Restore`) into an Astryx `MoreMenu` - never wrapping into multi-line button walls.
- **Details Inspector (`DriveDetailsPane` - *Implemented*):** Already adapts cleanly across breakpoints - docked right `LayoutPanel` above `1024px`, overlay `Drawer` (`side="end"`, `360px`) at `640px–1024px`, and touch `BottomSheet` (`height="tall"`) below `640px`.
- **Upload Progress (`UploadQueueCard`):** On `< 640px`, render as a full-width compact bottom pill/sheet (`calc(100vw - 1rem)`) above the bottom nav/safe-area with tap-to-expand details, rather than a fixed-width floating desktop card that obscures file rows.

---

## 4. Portrait File List & Tile Grid

### 4.1 Portrait File List (`DriveFileList`)
Do not force 5 desktop columns (`Checkbox | Icon | Name | Modified | Size | Sharing`) onto a `390px` screen:

- **Phone Portrait (`< 640px`):**
  - Render a clean 2-line row layout inside the virtualized list:
    - **Leading:** `44×44px` checkbox hit area + `FileTypeIcon` / `FolderGlyph` (`32px–36px`).
    - **Primary Line:** File/folder name (single-line ellipsis, readable `>= 15px` / `0.9375rem` font size to prevent iOS auto-zoom and improve legibility).
    - **Secondary Line (Supporting Text, `hasTabularNumbers`):** Compact metadata string (`1.4 MiB · Dec 4` for files, `Folder · Dec 4` for folders, plus a subtle `Shared` badge/icon when shared).
  - Hide desktop column resize handles and `Sharing` / `Modified` / `File size` standalone columns.
- **Tablet Portrait (`640px – 1023px`):**
  - Show `Checkbox`, `Icon`, `Name`, `Modified`, and `File size` cleanly within `100%` width; keep `Sharing` accessible as a compact badge or via `Share` in the selection bar.

### 4.2 Portrait Tile Grid (`DriveTileGrid`)
- **Phone Portrait (`< 640px`):** Use a **2-column** grid (`minmax(9.5rem, 1fr)`, `12px` gap) so 4–6 thumbnails remain visible above the fold with comfortable touch spacing.
- **Tablet Portrait (`640px – 1023px`):** Use a **3–4 column** grid (`minmax(11rem, 1fr)`), preserving `@tanstack/react-virtual` row virtualization.

---

## 5. Dialogs, Settings & Public Share (`/s/:token`)

1. **Responsive Modal Sizing (`ShareDialog`, `FolderPickerDialog`, `CreateFolderDialog`, `RenameNodeDialog`, `ConfirmDeleteDialog`):**
   - Never hardcode `width: 580px` without `max-width: calc(100vw - 1.5rem)`.
   - On `< 640px`, render multi-section dialogs (`ShareDialog`, `FolderPickerDialog`) as full-height sheets (`height: 92dvh`, rounded top corners, sticky header + sticky primary action footer) so form controls and confirm buttons remain reachable above the virtual keyboard.
2. **Settings & Admin (`WorkspaceSettingsDialog`):**
   - On `< 768px`, collapse the left settings navigation rail into a horizontal scrollable tab strip or top section dropdown (`Account`, `Security`, `Appearance`, `Shortcuts`, `Administration`) so the content pane receives `100%` of portrait width.
   - Ensure Admin tables (`Users`, `Invites`) adapt cleanly into stacked cards or horizontally scrollable containers scoped strictly inside the card (`overflow-x: auto`).
3. **Public Share Page (`/s/:token`):**
   - Apply the same portrait List/Grid rules, `44×44px` guest action buttons (`Download`, `Upload`, `New Folder`), and mobile-sized password unlock card.

---

## 6. Mobile In-App Previewer (`FilePreviewModal`)

1. **Edge-to-Edge Fullscreen Sheet:** Occupy `100dvw × 100dvh` with safe-area padding and a single compact top bar (`Back/Close`, truncated filename, `Download` button).
2. **Images:** Support pinch-to-zoom, double-tap to toggle `1×` / `2×` zoom, and horizontal swipe (`←` / `→`) between sibling images when at `1×` fit scale; replace the wide desktop zoom dock with a compact bottom pill.
3. **Video & Audio (`VideoPreview`, `AudioPreview`):**
   - Include `playsInline` on `<video>` so iOS Safari plays inline inside the custom Astryx player rather than hijacking into native fullscreen unexpectedly.
   - Give the scrubber `Slider` a `44px` vertical touch area and collapse secondary controls (playback speed, repeat, PiP) into an overflow menu on `< 480px`.
4. **PDF & Office Documents (`.docx`, `.xlsx`, `.pptx`):**
   - Keep the page/slide thumbnail rail **collapsed by default** on `< 768px` (openable via a toolbar button as an overlay drawer) so the document canvas fills portrait width.
   - Support smooth pinch/touch pan and a compact bottom page-counter + zoom pill.

---

## 7. Verification & Acceptance Checklist

Before marking mobile/portrait support complete in [[Implementation-Roadmap]]:
- [ ] Zero horizontal page overflow (`scrollWidth <= innerWidth`) across `/login`, `/drive` (List & Tiles), `/drive?tab=shared`, `/s/:token`, and `WorkspaceSettingsDialog` at **`390×844`** (Phone Portrait) and **`768×1024`** (Tablet Portrait).
- [ ] All primary touch controls meet `>= 44×44px` hit target size under coarse-pointer inspection.
- [ ] Touch scrolling (`390×844`) never triggers desktop marquee selection or unintended drag-and-drop moves.
- [ ] `FilePreviewModal` (Image, PDF, Video `Range`, Audio, Office) renders cleanly at `390×844` with thumbnail rails collapsed by default and accessible controls.
- [ ] Passes `bun run lint`, `bun run typecheck`, `bun run build`, and `bunx --cwd apps/web astryx doctor --built .` (`fail: 0`).
