---
title: UI/UX Specification, Astryx Workflow & Fluid Motion
description: Design system workflow (@astryxdesign/core), state architecture, virtualization, desktop interactions, accessibility, and motion rules.
type: reference
quadrant: reference
status: active
updated: 2026-12-04
tags:
  - vexel/reference
  - vexel/ui
aliases:
  - UI/UX Specification
  - Astryx Design System
  - Frontend Architecture
related:
  - "[[00-Home]]"
  - "[[Mobile-and-Portrait-UI-UX]]"
  - "[[ADR-0005-Astryx-Design-System-and-Fluid-UI]]"
---

# UI/UX Specification, Astryx Workflow & Fluid Motion

> [!note] Target UI Contract & Delivery Status
> This document defines the binding UI/UX architecture for Vexel. All core Phase 4 frontend surfaces (setup/auth, `/drive` workspace with Optimistic UI, internal DnD, keyboard shortcuts, chunked uploads, in-app previews, `/s/:token` public share, and shared `WorkspaceSettingsDialog` with role-gated Admin panels) are implemented; formal browser E2E suites, 5,000+ node performance benchmarks, and dedicated touch/portrait adaptations (specified in [[Mobile-and-Portrait-UI-UX]]) remain tracked in [[Implementation-Roadmap]].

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

### 2.1 Server State (`@tanstack/react-query`) & Optimistic UI Architecture

- **Canonical Query Keys:**
  - `['system', 'status']` & `['system', 'storage']`
  - `['auth', 'me']`
  - `['nodes', 'list', { parentId, sortBy, sortDir, starred, trashed }, 'infinite']`
  - `['nodes', 'search', q]`
  - `['shares', 'owner']` & `['shares', 'node', nodeId]`
  - `['public-share', token, 'info']` & `['public-share', token, 'nodes', parentId | 'root']`
  - `['admin', 'overview']`, `['admin', 'settings']`, `['admin', 'users', params]`, `['admin', 'invites']`
- **4-Step Optimistic Mutation Contract (*Implemented*):** Every optimistic mutation follows the TanStack Query lifecycle without exception:
  1. **`onMutate`:** `cancelQueries` on every affected query key prefix to prevent stale inflight responses from overwriting the optimistic state, capture a complete rollback snapshot, and apply pure immutable cache transforms (`apps/web/src/lib/queries/nodes-cache.ts` for Drive infinite lists & search; dedicated snapshots for Shares, Public Shares, Auth, and Admin).
  2. **`onError`:** Restore the exact pre-mutation snapshot (reverting cache entries and synchronized store state such as `useAuthStore`) and surface a calm, jargon-free error toast or inline banner.
  3. **`onSuccess` (where applicable):** Splice server-authoritative payloads directly into cached views for zero-refetch-lag updates.
  4. **`onSettled`:** Trigger background `invalidateQueries` on affected scopes to reconcile derived server state (breadcrumbs, quota usage, inherited share flags, cursor pagination).
- **3-Tier Mutation Policy Matrix:**
  | Tier | Strategy | Covered Mutations |
  | :--- | :--- | :--- |
  | **Tier A - Optimistic (`<16ms` + Rollback)** | Instant cache patch in `onMutate`, immediate dialog close & selection clear, automatic snapshot rollback on `onError`, background reconcile on `onSettled`. | Drive `rename`, batch `star`/`unstar` (`useToggleStarNodes`), `move` (picker & DnD), `trash`, `restore`, `permanent delete`, `empty trash`; Owner `updateShare`, `revokeShare`, batch `revokeShares`; Guest `rename` & batch `delete`; Profile `updateProfile`; Admin `updateSettings`, `updateUser`, `deleteInvite`. |
  | **Tier B - Hybrid (Direct Cache Patch on `onSuccess`)** | Waits for server-generated identifiers/tokens or quota/conflict resolution, then immediately splices the returned DTO into cached lists before background invalidation. | `createFolder`, `createPublicShareFolder`, `createShare` (CSPRNG token), `copyNodes` (server-side blob duplication, quota check, and name disambiguation). |
  | **Tier C - Strictly Server-Authoritative** | Never optimistic; requires server verification, cookie issuance, or CSPRNG token minting before updating UI state. | Auth (`login`, `register`, `setup`, `logout`, `changePassword`, `resetPassword`), `unlockPublicShare`, chunked upload completion, `createAdminInvite`, `createPasswordResetLink`. |
- **Rollback-Safe Dialog & Form Discipline:**
  - Confirmation and rename dialogs backed by Tier A mutations (`RenameNodeDialog`, `GuestRenameDialog`, `FolderPickerDialog` in `move` mode, `ConfirmDeleteDialog` for Trash / Delete / Empty Trash / Revoke) close immediately on confirm so users never wait on network round-trips; failures roll back the list automatically and display an error toast.
  - Inline settings/share forms (`ShareDialog`, `AdminUsersPanel`, `AdminWorkspacePanel`) keep their rollback error banners intact when `useEffect` re-syncs form inputs from restored server snapshots.
  - Batch mutations (`useToggleStarNodes`, `useRevokeShares`, `useDeletePublicShareNode`) execute in parallel (`Promise.all`) within a single optimistic lifecycle to avoid `N×` invalidation storms.

### 2.2 Client UI State (`zustand`)
- `useSelectionStore`: `selectedIds: Set<string>`, `anchorId: string | null`, supporting single click, `Ctrl/Cmd + Click` toggle, `Shift + Click` contiguous range selection, `Ctrl/Cmd + A` select all, and `Escape` clear.
- `useViewStore`: `viewMode: 'list' | 'tiles'`, `sortBy`, `sortDir`, `columnWidths` (persisted via versioned key `vexel:view:v1` in `localStorage`).
- `useUploadStore`: Global background queue surviving route navigation (`queued | uploading | paused | completed | error`, byte progress, smoothed `bytesPerSec`, retry counter, abort controller).

---

## 3. High-Performance Workspace Interactions

### 3.1 OneDrive-Inspired Drive Table, Sorting & Selection Action Bar

The authenticated `/drive` workspace follows a calm, structured **Microsoft OneDrive** interaction model:

1. **Three-Tier Vertical Rhythm:**
   - **Directory Header:** Displays the active destination heading (`My Files`, `Starred`, `Trash`) or heading-scale `Breadcrumbs` (`My Files > Documents`) on the left, with Search and the primary `+ New` dropdown on the right.
   - **File-list counts and empty Trash:** Keep the current item count visible for file-list destinations, including `0 items` after an empty result has loaded; do not show a false zero while the result is still loading. Keep `Empty trash` in the Trash header regardless of the item count, disabling it only while the list is unavailable or the request is pending. When Trash is empty, activating the button shows an informational toast and does not open the confirmation dialog or send a delete request. When items exist, require confirmation before permanently deleting them.
   - **Contextual Selection Action Bar & Details Inspector (`DriveDetailsPane` - *Implemented*):** Positioned directly **between** the directory header and the file table container. It appears only when one or more items are selected, exposing relevant single/batch actions (`Share` when 1 non-trashed item is selected, `Download`, `Move to`, `Copy to`, `Star`/`Unstar`, `Rename` when 1 item is selected, `Move to Trash` - or `Restore` and `Delete permanently` in Trash) on the left and a dismissible `× N selected` chip plus a `Details` pane toggle button on the right (with a compact `Details` icon toggle also available in `DriveViewBar` when nothing is selected). Clicking `Details` opens a right-docked Astryx `LayoutPanel` (`> 1024px`, adapting to a `Drawer` on `640px–1024px` and a touch `BottomSheet` on `< 640px`) displaying the selected item's live preview thumbnail or format icon fallback, quick `Open` action, `Has access` sharing status with a `Manage access` trigger, and structured `MetadataList` properties (`Type`, `Modified`/`Deleted`, `Date created`, copyable breadcrumb `Path`, `Size`), as well as multi-selection byte summaries. When horizontal toolbar space is tight, lower-priority actions spill into Astryx `MoreMenu` using `variant: "destructive"` for destructive items.
   - **Share Dialog (`ShareDialog` - *Implemented*):** Selecting `Share` in the selection bar (or clicking `Shared` in the table's `Sharing` column) opens a fixed-width (`580px`) Astryx `Dialog` connected to `/api/shares`. Users can create a shareable link, copy the URL, toggle access level (`Can view` / `Can edit` for folders; single files are view-only), toggle downloads, choose an expiration preset (`Never`, `24 hours`, `7 days`, `30 days`), enable/replace/remove password protection, set a download limit, or stop sharing immediately. Items shared solely via an ancestor folder display a calm inherited-share notice with the option to create a dedicated link.
   - **Public Share Guest Route (`/s/:token` - *Implemented*):** Opening a generated share link renders `PublicSharePage` without requiring a workspace account: handles `404`/`410` expired or download-capped links, password-protected unlock gates (`POST /api/s/:token/unlock`), single-file preview/download cards, and scoped folder browsing with List/Tiles views, in-app previews via `NodeMediaSourceProvider`, ZIP archive downloads (when `allowDownload` is enabled), and `EDITOR` guest actions (create folder, chunked file upload, rename, delete).
   - **Shared Links Tab (`/drive?tab=shared` - *Implemented*):** Renders `SharedLinksView` with a sortable, resizable Astryx table (`Name`, `Access`, `Status`, `Downloads`, `Expires`, `Created`), live target item previews/thumbnails, `Active` / `Expired` / `Download limit reached` / `In Trash` status badges, click-name-to-manage via `ShareDialog`, and a contextual selection action bar (`Copy link`, `Settings`, `Open link`, `Show in files`, and batch `Stop sharing` with confirmation).
   - **Elevated File/Folder Table Container:** Rounded surface holding the tabular file list with generous row breathing room.
2. **Zero Per-Row Action Clutter:**
   - Do **not** render three-dots (`...`) menus or action buttons on every row. Keeping rows free of repeated controls reduces DOM overhead and preserves visual calm.
3. **Clear Navigation vs. Selection Targets:**
   - Clicking a **folder or file name** opens the folder or downloads/previews the file.
   - Clicking **anywhere else on the row** (or its leading selection checkbox) selects/toggles the row, applying an accent-tinted row highlight and active checkmark indicator.
   - On hover-capable devices, keep unchecked selection markers quiet until a row is hovered or receives keyboard `:focus-visible` (`:has(:focus-visible)`); never keep unchecked markers visible after mouse clicks (`:focus-within`). Keep selected markers visible, and keep markers visible on coarse pointers so selection never depends on hover.
   - Support multi-select, `Shift + Click` range selection, `Ctrl/Cmd + A` select all, and `Escape` to clear selection.
4. **Server-Backed Column Sorting:**
   - Column headers (`Name`, `Modified` / `Deleted`, `File size`) toggle `ASC` / `DESC` sorting via `GET /api/nodes?sortBy=...&sortDir=...` while keeping folders grouped before files.
5. **Explicit Column Alignment:**
   - Keep row selection in its own centered checkbox column, followed by a narrow centered file-type icon column. Give the icon header and each row icon accessible names; the `Name` column contains the file or folder name, not its type icon.
   - Use semantic theme colors for format badges and keep the document silhouette distinct from the list surface in both themes.
   - Give `Name` the majority of the table width; keep `Modified` / `Deleted`, `File size`, and (in non-Trash views) `Sharing` compact at the right side of the table, with their headings and values left-aligned, including folder size placeholders (`-`). The rightmost `Sharing` column displays two calm states matching OneDrive: `Private` (supporting text) or clickable `Shared` (people icon + label) that opens `ShareDialog`.
   - Use the same horizontal content inset for the directory toolbar and table so their edges align.
   - Keep selection indicators visually compact while preserving the row's full interaction area; use primary text contrast for metadata in selected rows.
   - Allow users to resize the `Name`, `Modified` / `Deleted`, `File size`, and `Sharing` columns with Astryx's accessible pointer and keyboard controls; maintain pointer capture until the drag ends, keep selection and file-type columns fixed, and retain adjusted widths for the mounted table view. Keep resize lines hidden until their handles are hovered or focused, and constrain them to the header.
   - Show geometry-matched skeleton rows during list and search loading while keeping the table headings visible.

### 3.2 In-App File Previewer (`FilePreviewModal`)

Clicking a file name (or pressing `Enter`/`Space` on a single selected file) opens a fullscreen Astryx `Dialog` previewer matching the workspace theme - never hijacking the page with raw browser chrome or SPA 404 navigation:

- **Supported Inline Preview Categories:**
  - **Raster Images (`PNG`, `JPG`, `WebP`, `GIF`, `AVIF`):** Full-canvas viewer with a single top header and a floating bottom dock pill (`-`, editable `%` zoom input, presets, `+`, fit to screen, fullscreen), smooth pan/scroll, and prev/next file navigation (`←` / `→`) within the active folder.
  - **PDF Documents (`application/pdf`):** Powered by headless **Mozilla PDF.js (`pdfjs-dist`)** rendered to `<canvas>` with an overlaid selectable `TextLayer` (allowing users to highlight and copy text natively) inside custom Astryx-themed controls (continuous scroll, collapsible page thumbnail rail, page navigation `1 / N`, editable zoom `-`/`+`/presets/fit, fullscreen, download) with automatic same-origin `?proxy=1` fallback if S3/R2 bucket CORS is unconfigured.
  - **PDF & Office Thumbnail Previews (`PDF`, `DOCX`, `PPTX`, `XLSX`):** When viewing large cards (`Tiles` or `Details` pane) with `thumbnailStatus === "NONE"` and size `<= 16 MiB`, visible files lazily extract page/slide/sheet #1 inside `document-thumbnail.ts` via bounded sequential queues (`client-thumbnail.ts`, max `1` concurrent document job, `IntersectionObserver` + scroll-away abort, white page backing, immediate `.destroy()`/`.close()` cleanup) and persist the sanitized `400×400` WebP server-side via `PUT /api/nodes/:id/thumbnail` (or record permanent `FAILED` via `POST /api/nodes/:id/thumbnail/unavailable` for corrupt/encrypted files), then patch React Query caches so List, Tiles, Search, and Public Shares reuse the cached WebP without re-parsing; plain text/code/audio/legacy binary files keep their crisp `FileTypeIcon`.
  - **Video (`MP4`, `WebM`, `M4V`, `MOV`):** Custom Astryx-themed HTML5 video player (`VideoPreview.tsx`) streaming with HTTP `Range` (`206 Partial Content`) seeking and automatic `?proxy=1` stream recovery, featuring click-to-play/double-click fullscreen, a clean text-free frosted buffering spinner (`Spinner shade="onMedia"`), an auto-hiding floating Astryx control dock (interactive `Slider` scrubber with safe EOF seek clamping, `±10s` skip, mute + volume `Slider`, tabular timestamps, repeat toggle, playback speed menu, Picture-in-Picture, and fullscreen), and keyboard shortcuts (`Space`/`K`, `J`/`L`, `M`, `F`, `↑`/`↓`). Visible video items in Drive also lazily extract a single poster frame in the browser (`video-thumbnail.ts` via `client-thumbnail.ts`) and persist it once via `PUT /api/nodes/:id/thumbnail` (server-sanitized via `sharp` into a `400×400` WebP) so Drive Tiles & List views display crisp video thumbnails without requiring `ffmpeg` in Docker.
  - **Audio (`FLAC`, `MP3`, `M4A`, `WAV`, `OGG`, `OPUS`):** Lazy-loaded custom Astryx audio player (`AudioPreview.tsx`) streaming with HTTP `Range` seeking, featuring bounded `2 MiB` Range metadata & embedded album artwork extraction via `music-metadata` (falling back to a calm music icon when no cover art is embedded), Astryx `Slider` scrubber and volume control, skip `±10s`, repeat toggle, and playback speed selector.
  - **Plain Text, Markdown & Code (`TXT`, `MD`, `JSON`, `TS/JS`, `CSS`, `YAML`, `SQL`, `CSV`, `LOG`, etc.):** Bounded `1 MiB` `Range` fetch rendered strictly as escaped plain text inside `<pre><code>` (zero HTML/SVG execution, preserving Anti-XSS guarantees).
  - **Read-Only Office Documents (`.docx`, `.xlsx`, `.pptx` - *Implemented*):** Client-side, read-only Office document previews powered by **`@silurus/ooxml`** (MIT, Rust parsers compiled to WebAssembly + HTML5 Canvas 2D via lazy-loaded format subpaths `@silurus/ooxml/docx`, `@silurus/ooxml/xlsx`, and `@silurus/ooxml/pptx`) running in Web Workers (`mode: "worker"`, with automatic main-thread fallback). Each viewer streams through same-origin `?proxy=1` with a strict `32 MiB` client preview limit, local/embedded font defaults (zero external font CDN requests), selectable text / spreadsheet clipboard copy, collapsible lazy page/slide thumbnails (`.docx`/`.pptx`, rasterized via worker `renderPageToBitmap`/`renderSlideToBitmap` into 2D `<canvas>` with immediate `ImageBitmap.close()` cleanup), immediate first visible worksheet activation with bottom worksheet tabs (`.xlsx`), editable zoom controls, and fullscreen - keeping Docker containers free of heavy LibreOffice dependencies and preventing untrusted raw HTML/DOM injection.
  - **Unsupported Formats (`ZIP`, `EXE`, `PSD`, legacy binary `.doc`/`.xls`/`.ppt`, etc.):** Clean Astryx fallback panel displaying the rounded `FileTypeIcon`, metadata, and a primary **Download** button.
- **Anti-XSS Rule Preserved:** `.svg`, `.html`, `.xml`, and `.js` are **never** rendered as live HTML/SVG documents; they are either shown as escaped source text or offered for download.

### 3.3 Virtualization, Cursor Pagination, Drag & Drop & Upload Engine

1. **Virtualized Canvas & Infinite Cursor Pagination (`useInfiniteQuery`) - *Implemented*:**
   - **Pinned Workspace Command Slot:** `LayoutContent` uses `isScrollable={false}` so the Directory Header and the contextual View/Selection bar (`DriveViewBar` / `DriveSelectionBar`) remain pinned above the scrollable file viewport in both List and Grid modes.
   - **List View (`DriveFileList.tsx`):** Uses a passive scroll-and-resize hysteresis-buffered window (`computeStableListWindow` in `virtual-layout.ts`) inside Astryx `Table`'s scroll wrapper (`transformScrollWrapper`, composing prior plugin refs such as `useTableColumnResize`'s scroll gate with a stable cached callback ref) with a sticky `<thead>`, preserving column resizing, sorting, selection checkboxes, and ARIA `aria-rowindex`/`aria-rowcount`. Folders up to `80` items render without scroll-driven React updates; larger lists snap `start` to even step multiples with imperative ref-driven spacers (`topSpacerRef`/`bottomSpacerRef`) so `plugins` stays referentially stable and row `data-parity` never thrashes on scroll. Custom `::-webkit-scrollbar` styling is scoped to `@media (hover: hover) and (pointer: fine)` so coarse pointers and DevTools mobile emulation keep native overlay scrollbars matching Astryx's `scrollEdgeFade`.
   - **Grid View (`DriveTileGrid.tsx`):** Virtualizes responsive tile rows via `@tanstack/react-virtual` with dynamic column counts computed by `ResizeObserver` (`minmax(11.5rem, 1fr)`).
   - **Cursor Pagination (`useInfiniteNodesList`):** Sends the server `cursor` via `useInfiniteQuery` and automatically prefetches subsequent pages as the viewport approaches the bottom of loaded items (displaying `N+ items` while additional pages remain).
   - *Verification note:* The target `10,000+` items at `60 FPS` throughput claim remains a target performance goal until formally benchmarked against a `10,000+` real dataset.
2. **Desktop-Grade Manipulation:**
   - **OS Drag & Drop (*Implemented*):** Show a dashed accent outline around the AppShell main content only, with no full-screen scrim or centered card. Keep recursive directory support via `DataTransferItem.webkitGetAsEntry()`.
   - **Internal Drag & Drop (`@dnd-kit`, *Implemented*):** Drag single or multi-selected items from List rows or Tile cards onto target folders, sidebar destinations (`My Files`, `Starred`, `Trash`), or any ancestor segment in the `BreadcrumbBar` (`My Files` or parent folders) with `pointerWithin` collision detection, self-drop/no-op guards, a floating Astryx drag pill, and zero interference with OS drag-and-drop uploads or canvas marquee selection. Uses **`MouseSensor` (`distance: 8`)** only - avoiding `@dnd-kit`'s `TouchSensor`, whose global non-passive `window` `touchmove` listener blocks compositor-thread touch scrolling - so touch devices and DevTools mobile emulation scroll natively while using always-visible coarse-pointer checkboxes and the Selection Command Bar (`Move to`, `Copy to`, `Star`, `Trash`) to organize items. (Accessible Move & Copy via `FolderPickerDialog` remains available alongside DnD.)
   - **Browser-Safe Keyboard Shortcuts (*Implemented*):** Active in Drive views while guarding editable inputs, open dialogs/menus, and focused interactive buttons (never conflicting with browser `Ctrl/Cmd+T/W/N/R/F/S/P` or `Alt+Arrow` defaults):
     | Shortcut | Action |
     | :--- | :--- |
     | `ArrowUp` / `ArrowDown` / `Home` / `End` | Move selection through items (`Shift + Arrow` extends range) |
     | `Enter` / `Space` | Open selected folder or launch `FilePreviewModal` for single selected file |
     | `F2` | Open Rename dialog for single selected item |
     | `Ctrl/Cmd + C` | Open Copy destination picker for selected item(s) (non-Trash, when no page text is highlighted) |
     | `Ctrl/Cmd + X` | Open Move destination picker for selected item(s) (non-Trash, when no page text is highlighted) |
     | `Delete` / `Backspace` | Move selected items to Trash (or confirm permanent delete in Trash) |
     | `Ctrl/Cmd + A` | Select all items in active folder |
     | `Escape` | Clear active selection |
     | `/` | Focus the Drive search input (`My Files`) |
     | `S` | Toggle Star on selected item(s) (non-Trash) |
     | `Shift + N` | Open New folder dialog (`My Files`) |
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

## 5. Shared Workspace Settings Dialog & Admin Management (*Implemented*)

- One shared two-pane Astryx Settings Dialog (`WorkspaceSettingsDialog`) is provided to every authenticated user from the Drive sidebar (`Workspace Settings` for admins, `Account Settings` for members), with a searchable grouped navigation rail on the left, a scrollable content pane with a pinned close button on the right, and a responsive narrow-viewport tab layout below `640px`.
- **Account & Preferences (All Users):**
  - **Profile:** Update display name (`PATCH /api/auth/profile`), view email, role, join date, and personal storage usage bar.
  - **Login & security:** Rotate password (`POST /api/auth/change-password`, revoking all other device sessions) and sign out.
  - **Appearance:** Live `SelectableCard` color theme preview (`Light`, `Dark`, `System` - defaulting to `System` when unset, kept out of the Drive toolbar) and default file view (`List` / `Tiles`).
  - **Keyboard shortcuts:** Read-only reference listing all built-in browser-safe Drive keyboard shortcuts grouped by Navigation & selection, Item actions, and Workspace & search.
- **Administration (Role-Gated strictly to `ADMIN`):**
  - **Overview:** Live workspace storage & member metrics (`GET /api/admin/overview`, `GET /api/system/storage`, `GET /api/admin/users`), interactive `7d` / `14d` / `30d` upload & write activity area/line chart (`Volume` bytes written and `Files` added per UTC day), auto-detected host disk capacity bar (on local storage), optional workspace storage limit / S3/R2 cloud storage plan capacity bar, and per-member storage breakdown with timestamps.
  - **Workspace:** Configure workspace name, registration mode (`INVITE_ONLY`, `OPEN`, `CLOSED`), workspace storage limit / cloud storage plan (`Auto (Full host disk)` on local disk or a fixed server allocation cap; monthly bucket plan capacity on `STORAGE_DRIVER=s3` - enforced on uploads/copies and powering the sidebar & Overview meters), default member quota, and maximum upload file size (`GET`/`PATCH /api/admin/settings`).
  - **Users:** Search members, update roles/quotas/active status with self-lockout protection (`PATCH /api/admin/users/:id`), and generate one-time 1-hour password reset links (`POST /api/admin/users/:id/reset-link`).
  - **Invites:** Create registration invite links with configurable max uses & expiration (`POST /api/admin/invites`), copy one-time invite URLs, and revoke active invites (`DELETE /api/admin/invites/:id`).
- *(Admin management is consolidated inside `WorkspaceSettingsDialog`; a separate full-page `/admin` route is not planned. All backend admin endpoints remain strictly guarded by `requireAuth` + `requireAdmin`.)*
