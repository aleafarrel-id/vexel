---
title: "Plan 022: Frontend Folder Picker, Rename/Create/Delete Dialogs, Paginated Selection, Keyboard Shortcuts & Preview Hygiene"
description: Fix FolderPickerDialog opening inside selected folders from Search and swallowing errors, validate Rename/Create names with sanitizeNodeName before closing, prevent sticky Rename lockup and double-submits, make paginated Ctrl+A honest, block Delete shortcut in Starred, disable Toolbar New in Search, fix virtualized End/Home scroll and Public Share EDITOR marquee, and clean orphaned ?preview URL params.
type: plan
status: done
priority: P1
effort: M
risk: LOW
planned_at: 7037d48
updated: 2026-12-24
tags:
  - vexel/plans
  - vexel/frontend
  - vexel/ux
  - vexel/wave-3
---

# Plan 022: Frontend Folder Picker, Rename/Create/Delete Dialogs, Paginated Selection, Keyboard Shortcuts & Preview Hygiene

> **Executor instructions**: Follow this plan step by step. Read `astryx` and `apps/web/.agents/skills/astryx-project/SKILL.md` before changing UI components. Preserve all existing keyboard UX (Shift-range selection, tile Left/Right navigation, `Ctrl/Cmd + Alt + D` smart download, dialog arrow-key focus, image-only preview next/prev). After closing each defect, execute **both** the closure tests and the **Related-Feature Regression Matrix**. When done, update Plan `022` status to `DONE` in [[06-Improvement-Plans/README|README]].
>
> **Drift check (run first)**: `git diff --stat 7037d48..HEAD -- apps/web/src/features/drive/dialogs/ apps/web/src/features/drive/browser/ apps/web/src/features/drive/DriveWorkspaceShell.tsx apps/web/src/features/drive/DriveWorkspaceOverlays.tsx apps/web/src/features/drive/use-drive-actions.ts apps/web/src/features/drive/layout/DriveToolbarHeader.tsx apps/web/src/features/public-share/`
> If any in-scope file changed since `7037d48`, compare against live code before proceeding.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW
- **Depends on**: [[019-filename-sanitization-unicode-surrogates-bidi-and-copy-safety|Plan 019]], [[021-frontend-dnd-dropzone-upload-queue-and-share-parity|Plan 021]]
- **Category**: frontend, ux, a11y, file-manager
- **Planned at**: commit `7037d48` (`v1.5.0`), 2026-12-24

## Why this matters

Nine verified frontend file-manager edge cases cause confusing errors, silent data mistakes, stuck modals, or misleading UI states:

1. **Move/Copy picker opens inside a selected folder from Search & swallows list errors (`FolderPickerDialog.tsx:100-108, 405-429, 517-524`)**:
   - Searching from inside `Work > 2026`, selecting `Work`, and clicking Move/Copy opens the picker inside `2026` with **"Move here / Copy here" enabled** (failing with `400`).
   - `listQuery.isError` renders `"This folder is empty"` with Confirm still enabled; hiding selected folders instead of disabling them also shows misleading empty states.
   - Dragging a folder onto its child or own parent in Search/Starred highlights invalid drops or shows a false `"Moved to ..."` toast when `movedCount === 0` (`drive-dnd.ts:101-111`, `use-drive-actions.ts:197-230`).
2. **Rename/Create modals lack `sanitizeNodeName` validation & have lifecycle/double-submit bugs (`DriveDialogs.tsx:31-185`, `PublicShareDialogs.tsx:39-149`, `DriveWorkspaceOverlays.tsx:218`)**:
   - Rename closes immediately and optimistically flashes illegal names (`..`, `a/b`, BiDi, >255 chars) before rollback, losing user input.
   - Reopening sticky-mounted `RenameNodeDialog` (`F2`) while a previous rename is still pending freezes the modal completely (Save/Cancel/Escape all disabled).
   - `CreateFolderDialog`, `GuestCreateFolderDialog`, `ConfirmDeleteDialog` (`isPending={false}`), and Copy confirm lack same-tick double-submit guards; closing Create while pending and reopening lets the old `onSuccess` abruptly close the new dialog.
3. **Paginated `Ctrl+A` misleads users (`use-drive-selection.ts:285-329`, `DriveSelectionBar.tsx:321`)**:
   - On a 500-item folder (100 loaded), `Ctrl+A` checks "All selected" and hides `"100+ items"`, misleading users into deleting/moving/downloading only 100 of 500 items.
4. **`Delete`/`Backspace` trashes items in Starred view (`DriveWorkspaceShell.tsx:462-505`)**:
   - Toolbar, context menu, and details pane deliberately remove Delete in Starred, but `keyboardShortcutsProps` omits `canDelete: selectedId !== "starred"`.
5. **Toolbar "New" button stays active in Search (`DriveToolbarHeader.tsx:241-247`)**:
   - Silently creates folders/uploads into the hidden previous `currentFolderId` while the user is looking at global Search results.
6. **Selection, virtualization, optimistic rollback & `?preview` URL hygiene**:
   - Stale selection survives entering/exiting Search (`DriveWorkspaceShell.tsx:571`).
   - Virtualized `End`/`Home` keyboard navigation fails to scroll off-screen items (`use-drive-selection.ts:116-126`).
   - Public Share `EDITOR` with `allowDownload: false` disables marquee selection (`PublicShareWorkspace.tsx:180`).
   - Overlapping optimistic mutations can clobber each other's rollback snapshots (`use-drive-actions.ts:62, 300-457`).
   - Orphaned `?preview=<id>` silently closes without feedback when a file is deleted/moved, pops open unexpectedly when scrolling to page 2, and opens on trashed items via `/drive?tab=trash&preview=<id>` (`DriveWorkspaceShell.tsx:157-163`, `PublicShareWorkspace.tsx:165-172`).

## Current state

- `apps/web/src/features/drive/dialogs/FolderPickerDialog.tsx:100-108, 405-429, 517-524` — no ancestor/self destination check; hides selected folders; ignores `listQuery.isError`.
- `apps/web/src/features/drive/browser/drive-dnd.ts:101-111`, `apps/web/src/features/drive/use-drive-actions.ts:197-230, 300-457` — false `"Moved to ..."` on `movedCount === 0`; Move closes picker + clears selection before server validation; Copy/Delete lack double-submit guards; `isMutating` only checks `isCopying`.
- `apps/web/src/features/drive/dialogs/DriveDialogs.tsx:31-185`, `apps/web/src/features/public-share/PublicShareDialogs.tsx:39-149`, `apps/web/src/features/drive/dialogs/FolderPickerNewFolderBar.tsx` — no `sanitizeNodeName`; immediate close on Rename; sticky pending freeze; Create lacks pending lock & request-token guard.
- `apps/web/src/features/drive/DriveWorkspaceShell.tsx:82, 157-163, 462-505, 571` — Search passes stale `currentFolderId` to picker; `canDelete` missing for Starred; `?preview` lacks `!isTrashView` and orphan cleanup; Search transition preserves stale selection.
- `apps/web/src/features/drive/layout/DriveToolbarHeader.tsx:241-247` — missing `!isSearchActive` guard on desktop **New** menu.
- `apps/web/src/features/drive/DriveWorkspaceOverlays.tsx:257, 272, 281` — `isPending={false}` hardcoded on `ConfirmDeleteDialog`.
- `apps/web/src/features/drive/browser/use-drive-selection.ts:116-126, 285-329`, `DriveSelectionBar.tsx:321` — `End`/`Home` DOM query fails when virtualized; `Ctrl+A` doesn't distinguish loaded vs total when `hasNextPage`.
- `apps/web/src/features/public-share/PublicShareWorkspace.tsx:165-186` — marquee gated on `allowDownload` instead of `canSelectItems`; orphaned `?preview`.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Web unit tests | `bun test apps/web` | all pass |
| Build & Astryx doctor | `$env:NODE_OPTIONS='--max-old-space-size=4096'; bun run build; bunx --cwd apps/web astryx doctor --built .` | exit 0, `fail: 0` |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `astryx`, `apps/web/.agents/skills/astryx-project/SKILL.md`, `tanstack-virtual`, `ui-taste`, `web-design-guidelines`, `ponytail`.

## Scope

**In scope**:
- `apps/web/src/features/drive/dialogs/FolderPickerDialog.tsx`
- `apps/web/src/features/drive/dialogs/FolderPickerNewFolderBar.tsx`
- `apps/web/src/features/drive/dialogs/DriveDialogs.tsx`
- `apps/web/src/features/public-share/PublicShareDialogs.tsx`
- `apps/web/src/features/drive/DriveWorkspaceShell.tsx`
- `apps/web/src/features/drive/DriveWorkspaceOverlays.tsx`
- `apps/web/src/features/drive/use-drive-actions.ts`
- `apps/web/src/features/drive/layout/DriveToolbarHeader.tsx`
- `apps/web/src/features/drive/browser/drive-dnd.ts`
- `apps/web/src/features/drive/browser/use-drive-selection.ts`
- `apps/web/src/features/drive/browser/DriveSelectionBar.tsx`
- `apps/web/src/features/drive/browser/DriveFileTable.tsx` / `DriveTileGrid.tsx` (virtualizer `scrollToIndex` callback for `End`/`Home`)
- `apps/web/src/features/public-share/PublicShareWorkspace.tsx`
- Frontend unit tests under `apps/web/src/__tests__/`
- `Vexel-Docs/06-Improvement-Plans/README.md`

**Out of scope**:
- Backend API/schema changes (completed in Plans `017`–`020`).
- OS dropzone and upload queue internals (completed in [[021-frontend-dnd-dropzone-upload-queue-and-share-parity|Plan 021]]).

## Git workflow

Work on `main` or branch `fix/022-frontend-dialogs-picker-selection-preview`. Commit cleanly after `bun run verify` passes.

## Step-by-step

### Step 1: Fix `FolderPickerDialog` & Search/Starred DnD guards
- In `apps/web/src/features/drive/DriveWorkspaceShell.tsx` (`line 795`) & `FolderPickerDialog.tsx`:
  - When `isSearchActive` is true (or `selectedTab !== "my-files"`), open `FolderPickerDialog` at root (`initialFolderId = null`) instead of the hidden `currentFolderId`.
  - Compute `isInvalidSelfOrDescendantTarget = browseFolderId !== null && (selectedFolderIds.has(browseFolderId) || breadcrumbs.some((c) => selectedFolderIds.has(c.id)))`. Disable **"Move here" / "Copy here"** whenever `isInvalidSelfOrDescendantTarget || listQuery.isError` is true.
  - Render selected folders as **disabled** rows (cannot be opened into) rather than silently filtering them out into a fake `"This folder is empty"` state.
  - Render an explicit inline error + Retry state when `listQuery.isError` is true instead of `"This folder is empty"`.
- In `apps/web/src/features/drive/browser/drive-dnd.ts` & `use-drive-actions.ts`:
  - Reject same-parent drops when all dragged nodes already have `node.parentId === parsed.targetParentId` (even in Search/Starred), and only display the `"Moved to ..."` toast when `result.movedCount > 0`.
  - In `handleConfirmFolderPicker`, keep the picker open (or preserve selection) until Move validates or clearly report `409`/`400`, and add a ref-based same-tick guard so double-clicking Copy/Move cannot fire twice.
- **Verify**: `bun test apps/web`

### Step 2: Add client-side `sanitizeNodeName` validation & fix dialog pending/double-submit bugs
- In `DriveDialogs.tsx`, `PublicShareDialogs.tsx`, and `FolderPickerNewFolderBar.tsx`:
  - Validate the final filename/folder name via `sanitizeNodeName()` from `@vexel/shared/core` before firing any API mutation; show the clear inline validation error immediately without closing the modal or flashing an illegal optimistic name.
  - Fix sticky-mounted `RenameNodeDialog` lockup: track submission via a local in-flight ref scoped to the open modal instance (or key/reset per `node.id` session) and keep the dialog open cleanly while submitting (or ensure reopening for a new node never inherits stale `isPending` from a prior node).
  - Gate `CreateFolderDialog` and `GuestCreateFolderDialog` against Escape/backdrop close while submitting (`!isPending`), guard `handleSubmit` with a synchronous ref against same-tick double-submit, and tag each submit with a session counter so an old request cannot close a newly reopened dialog.
- In `DriveWorkspaceOverlays.tsx` & `use-drive-actions.ts`:
  - Pass real pending states (`isMovingToTrash`, `isDeletingPermanently`, `isEmptyingTrash`) to `ConfirmDeleteDialog` and add synchronous ref guards in their confirm handlers.
  - Prevent overlapping optimistic cache rollbacks from clobbering newer mutations (either disable concurrent conflicting mutations while one is pending or avoid blanket snapshot overwrites when another mutation is in flight).
- **Verify**: `bun test apps/web`

### Step 3: Fix paginated `Ctrl+A`, Starred `Delete` shortcut, Search "New" button & selection/virtualizer/preview hygiene
- In `DriveWorkspaceShell.tsx` & `DriveToolbarHeader.tsx`:
  - Pass `canDelete: selectedId !== "starred"` into `useDriveKeyboardShortcuts`.
  - Disable/hide the desktop **New** button in `DriveToolbarHeader.tsx` when `isSearchActive` is true (matching `canUploadHere`).
  - Clear selection when transitioning into/out of Search or switching primary tabs (`my-files` / `starred` / `trash`).
- In `use-drive-selection.ts` & `DriveSelectionBar.tsx`:
  - When `hasNextPage` is true and the user clicks Select All / presses `Ctrl+A`, display an honest label (e.g., `"100 loaded selected"` with a subtle note/action to load more items rather than claiming all items in the folder are selected).
- In `DriveFileTable.tsx`, `DriveTileGrid.tsx`, and `use-drive-selection.ts`:
  - Pass an optional `scrollToIndex(index)` callback wired to TanStack Virtual's `rowVirtualizer.scrollToIndex` so `Home`/`End`/arrow keys reliably scroll off-screen rows/tiles into view even when >80/120 items are virtualized.
- In `PublicShareWorkspace.tsx`:
  - Gate marquee selection on `canSelectItems` (`info.allowDownload || isEditor`) so `EDITOR` shares without download permission still support marquee selection.
- In `DriveWorkspaceShell.tsx` & `PublicShareWorkspace.tsx` (`?preview=<id>`):
  - Never resolve `previewNode` when `isTrashView` is true.
  - When `previewId` is set in URL, data has finished loading (not `isLoading` / not `isFetchingNextPage`), and `previewNode` is missing: clear `?preview` from the URL cleanly (and show a subtle toast if a currently open preview disappeared because the file was deleted/moved), preventing both silent modal vanish with orphaned URL param and surprise page-2 modal pop-open on scroll.
- **Verify**: `bun test apps/web`

### Step 4: Closure proofs, related-feature regression checks & full verification
- Add frontend unit tests under `apps/web/src/__tests__/` covering:
  1. `FolderPickerDialog` destination-guard helper (rejecting self & breadcrumb descendants, disabling confirm on `isError`).
  2. `RenameNodeDialog` / `CreateFolderDialog` validation helper rejecting `..`, `a/b`, BiDi RTLO, and Windows reserved names via `sanitizeNodeName` without submitting.
  3. `DriveWorkspaceShell` shortcut gating (`canDelete: false` in Starred; `canUploadHere` false in Search) and paginated `Ctrl+A` honesty indicator.
  4. `drive-dnd.ts` rejecting same-parent drops in Search/Starred.
  5. Virtualizer `scrollToIndex` invocation on `End`/`Home` selection.
- Update Plan `022` status to `DONE` in `Vexel-Docs/06-Improvement-Plans/README.md`.
- **Verify**: `bun run verify`

## Closure Proof & Related-Feature Regression Matrix

| Check Type | Target Feature / Edge Case | Verification Method |
| :--- | :--- | :--- |
| **Closure Proof** | Move/Copy from Search opens at root, blocks self/descendant target, renders error state safely | New unit test + build check |
| **Closure Proof** | Rename/Create rejects `..`, `/`, `\`, BiDi, Windows reserved names inline via `sanitizeNodeName`; no frozen sticky modal or double-submit | New unit test in `apps/web/src/__tests__/` |
| **Closure Proof** | Paginated `Ctrl+A` clearly states `"N loaded selected"` when `hasNextPage` is true | Unit test + UI verification |
| **Closure Proof** | `Delete`/`Backspace` blocked in Starred; desktop **New** disabled in Search; selection clears on Search switch | Unit test in `apps/web/src/__tests__/` |
| **Closure Proof** | Virtualized `End`/`Home` scrolls via `scrollToIndex`; Public Share `EDITOR` marquee works; orphaned `?preview` cleaned & Trash `?preview` blocked | Unit test + UI verification |
| **Related Regression** | Shift-range selection, Grid Left/Right & List Up/Down keyboard navigation (both Drive & Public Share) | Existing keyboard & selection tests |
| **Related Regression** | `Ctrl/Cmd + Alt + D` smart download shortcut (respects `allowDownload`) | Existing shortcut tests |
| **Related Regression** | Image-only next/prev navigation in `FilePreviewModal` & Delete dialog initial focus on Cancel + Arrow-key focus cycling | Existing preview & dialog tests |
| **Related Regression** | Case-only rename (`a.txt` -> `A.txt`) & exact-same-name short-circuit still work | Existing rename tests |
| **Related Regression** | Astryx Design System purity (`fail: 0`) | `bunx --cwd apps/web astryx doctor --built .` |

## Done criteria

- [x] `FolderPickerDialog` cannot target self/descendants from Search, renders selected folders disabled, and displays error states without keeping Confirm enabled.
- [x] Rename/Create/Delete dialogs validate via `sanitizeNodeName`, show real pending states, and cannot freeze or double-submit.
- [x] Paginated `Ctrl+A` is honest when `hasNextPage` is true; `Delete` is disabled in Starred; desktop **New** is disabled in Search; stale selection clears on Search transitions.
- [x] Virtualized `Home`/`End` scrolls via virtualizer; Public Share `EDITOR` marquee works; `?preview=<id>` is cleaned when orphaned and blocked in Trash.
- [x] All closure tests and related-feature regression tests pass; `bun run verify` exits 0; `README.md` updated.

## STOP conditions

- If any UI edit introduces raw HTML elements, inline styles, or custom CSS that causes `bunx --cwd apps/web astryx doctor --built .` to report `[fail]`, refactor using Astryx Core components/tokens before completing.
- If `bun run verify` fails after two targeted fix attempts, stop and report.
