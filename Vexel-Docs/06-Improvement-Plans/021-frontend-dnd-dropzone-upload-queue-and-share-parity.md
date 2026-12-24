---
title: "Plan 021: Frontend Global Drop Guard, Folder Upload Parity, Queue Session Cleanup & Paused Transfer Protection"
description: Prevent OS file drops from navigating away from Vexel on non-upload views/chrome, add OS drag-and-drop uploads to Public Share EDITOR mode, abort live server upload sessions on Dismiss transfers, detect duplicate batch filenames, preserve empty dropped folders while filtering OS junk, protect paused uploads with beforeunload, and harden sharedFolderCache.
type: plan
status: done
priority: P0
effort: M
risk: LOW
planned_at: 7037d48
updated: 2026-12-24
tags:
  - vexel/plans
  - vexel/frontend
  - vexel/uploads
  - vexel/wave-3
---

# Plan 021: Frontend Global Drop Guard, Folder Upload Parity, Queue Session Cleanup & Paused Transfer Protection

> **Executor instructions**: Follow this plan step by step. Read `astryx` and `apps/web/.agents/skills/astryx-project/SKILL.md` before changing UI components. After closing each defect, execute **both** the closure tests and the **Related-Feature Regression Matrix** (including `astryx doctor --built .`). When done, update Plan `021` status to `DONE` in [[06-Improvement-Plans/README|README]].
>
> **Drift check (run first)**: `git diff --stat 7037d48..HEAD -- apps/web/src/features/drive/uploads/ apps/web/src/stores/upload.store.ts apps/web/src/features/drive/DriveWorkspaceShell.tsx apps/web/src/features/public-share/PublicShareWorkspace.tsx`
> If any in-scope file changed since `7037d48`, compare against live code before proceeding.

## Status

- **Priority**: P0
- **Effort**: M
- **Risk**: LOW
- **Depends on**: [[017-head-request-semaphore-deadlock-and-guest-quota-lockout|Plan 017]]
- **Category**: frontend, ux, uploads, file-manager
- **Planned at**: commit `7037d48` (`v1.5.0`), 2026-12-24

## Why this matters

Five critical/high frontend upload & dropzone edge cases can destroy active user sessions, leak server quota, silently drop user folders, or trap users in broken retry loops:

1. **OS file drops navigate the tab away from Vexel**:
   - `useDriveDropzone` (`use-drive-dropzone.ts:55-87`) returns early *without* `event.preventDefault()` when `isEnabled === false` (Trash, Starred, Search), and no global `window` listener prevents default browser drop behavior on sidebar/header/Shared Links/Public Share. Dropping a local PDF/image/HTML file navigates the tab to `file://...` and kills all active transfers.
   - Public Share `EDITOR` mode (`PublicShareWorkspace.tsx`) also has no OS drag-and-drop upload support.
2. **"Dismiss transfers" leaks server upload sessions & pending quota**:
   - `UploadQueueCard.tsx:379-384` calls `dismissFinished()` directly, removing `"error"` tasks that still hold a live server `uploadId` **without** calling `DELETE /api/uploads/:uploadId`, leaking pending quota reservations and active upload session slots for up to 24 hours.
3. **Duplicate filenames in the same upload batch waste 100% bandwidth & create an infinite Retry loop**:
   - `upload.store.ts:54-85` never checks duplicate case-insensitive filenames targeting the same `parentId` within the batch. Two identical filenames upload concurrently to 100%, the second fails at `/complete` with `409 NAME_CONFLICT`, its live `uploadId` is never aborted, and the UI shows a **Retry** button that loops on `409` forever.
4. **Empty dropped folders silently vanish, OS junk pollutes uploads, and huge drops freeze the UI**:
   - `dropped-items.ts:27-79` only emits `File` entries, silently swallowing empty folders and empty subfolders without creating them or notifying the user.
   - OS metadata junk (`.DS_Store`, `Thumbs.db`, `desktop.ini`, `._*`) is uploaded verbatim.
   - Unbounded sequential traversal and unvirtualized `uploadTasks.map(...)` (`UploadQueueCard.tsx:439-441`) freeze the browser when dropping huge directories like `node_modules`.
5. **Paused uploads & `sharedFolderCache` defects**:
   - `UploadQueueCard.tsx:271-309` omits `pausedCount` from `beforeunload`, yet `pagehide` immediately aborts paused uploads on refresh/close with zero warning.
   - `sharedFolderCache` (`upload-engine.ts:300-304, 588-646, 696-700`) retains deleted folder IDs while another upload is active (making Retry permanently fail with `404`), uses case-sensitive path keys, and scans up to 20 pages (5,000 items) on *any* non-OK error (including `400`/`429`/`500`) instead of `409 NAME_CONFLICT` only.

## Current state

- `apps/web/src/features/drive/uploads/use-drive-dropzone.ts:55-97` — no `preventDefault()` when disabled; ignores empty folder drops.
- `apps/web/src/features/drive/uploads/dropped-items.ts:27-79` — drops empty directories; no OS junk filter; no traversal file/depth cap.
- `apps/web/src/features/drive/uploads/upload-engine.ts:300-304, 425-443, 588-700` — stale `sharedFolderCache`, case-sensitive `pathKey`, non-409 20-page scan, un-aborted 409 upload sessions.
- `apps/web/src/features/drive/uploads/UploadQueueCard.tsx:148-156, 271-309, 379-441` — `handleDismissAll` skips server abort; `beforeunload` ignores `pausedCount`; unvirtualized/unbounded task rendering; Retry button shown on non-retryable `409 NAME_CONFLICT`.
- `apps/web/src/stores/upload.store.ts:54-98` — no same-batch duplicate filename check.
- `apps/web/src/features/public-share/PublicShareWorkspace.tsx` — no OS file dropzone (neither navigation guard for `VIEWER` nor upload dropzone for `EDITOR`).

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Web unit tests | `bun test apps/web` | all pass |
| Build & Astryx doctor | `$env:NODE_OPTIONS='--max-old-space-size=4096'; bun run build; bunx --cwd apps/web astryx doctor --built .` | exit 0, `fail: 0` |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `astryx`, `apps/web/.agents/skills/astryx-project/SKILL.md`, `tanstack-virtual`, `ui-taste`, `ponytail`.

## Scope

**In scope**:
- `apps/web/src/app/` or root workspace layout (global `window` file-drop navigation guard)
- `apps/web/src/features/drive/uploads/use-drive-dropzone.ts`
- `apps/web/src/features/drive/uploads/dropped-items.ts`
- `apps/web/src/features/drive/uploads/upload-engine.ts`
- `apps/web/src/features/drive/uploads/UploadQueueCard.tsx`
- `apps/web/src/stores/upload.store.ts`
- `apps/web/src/features/public-share/PublicShareWorkspace.tsx`
- Frontend unit tests under `apps/web/src/__tests__/`
- `Vexel-Docs/06-Improvement-Plans/README.md`

**Out of scope**:
- Backend upload protocol changes (already hardened in Plans `017`–`020`).
- Move/Copy picker, Rename/Create modals, keyboard shortcuts, and preview modal (handled in [[022-frontend-dialogs-picker-selection-shortcuts-and-preview-hygiene|Plan 022]]).

## Git workflow

Work on `main` or branch `fix/021-frontend-dropzone-upload-queue`. Commit cleanly after `bun run verify` passes.

## Step-by-step

### Step 1: Install global OS file-drop navigation guard & Public Share `EDITOR` dropzone
- Add a lightweight global `window` listener (in the top-level app shell / hook) for `dragover` and `drop` when `event.dataTransfer?.types.includes("Files")`:
  - Always call `event.preventDefault()` and set `event.dataTransfer.dropEffect = "none"` when the drop is *not* handled by an active upload dropzone, so dropping a file on Trash, Starred, Search, Shared Links, Public Share `VIEWER`, sidebar, or header **never** navigates the tab away from Vexel.
  - Ensure active dropzones (`useDriveDropzone` when `isEnabled`) still set `dropEffect = "copy"` and handle drops cleanly without interference with internal `@dnd-kit` drag-and-drop!
- Wire `useDriveDropzone` into `PublicShareWorkspace.tsx` when `isEditor` is true (targeting active `currentFolderId` + `shareToken`), so guests with `EDITOR` permission get seamless OS drag-and-drop uploads while `VIEWER` shares remain strictly drop-blocked without navigating away.
- **Verify**: `bun test apps/web`

### Step 2: Fix `handleDismissAll` session leak, `beforeunload` for paused uploads & duplicate batch filename handling
- In `apps/web/src/features/drive/uploads/UploadQueueCard.tsx` & `upload-engine.ts`:
  - Update `handleDismissAll` so any `"error"` task with a live `uploadId` fires `abortServerUpload(...)` (`DELETE /api/uploads/:uploadId`, `keepalive: true`) before clearing it from Zustand.
  - Include `pausedCount > 0` in the `beforeunload` condition (`activeTotalCount > 0 || pausedCount > 0`) so refreshing/closing a tab with paused uploads prompts the browser confirmation dialog consistently with `pagehide`.
  - When a task fails with `409 NAME_CONFLICT` (or non-retryable `400`/`403`/`413`), immediately abort any lingering `uploadId` on the server, mark `retryable: false`, and hide the broken Retry button.
- In `apps/web/src/stores/upload.store.ts`:
  - Detect case-insensitive duplicate filenames targeting the same `(parentId, folderSegments, shareToken)` inside `addTasks` (and against already queued/uploading tasks) and mark duplicates cleanly as skipped/errored upfront without wasting bandwidth uploading 100% to a guaranteed `409`.
- **Verify**: `bun test apps/web`

### Step 3: Preserve empty dropped folders, filter OS junk, bound traversal/queue & fix `sharedFolderCache`
- In `apps/web/src/features/drive/uploads/dropped-items.ts`:
  - Return `{ files: StructuredUploadFile[], emptyFolders: string[][], skippedJunkCount: number, truncated: boolean }`:
    - Record empty directories and empty subdirectories so `enqueueStructuredUpload` creates them via the folder creation endpoint (with a friendly toast when empty folders are created).
    - Filter OS metadata junk files (`.DS_Store`, `Thumbs.db`, `desktop.ini`, `._*`).
    - Enforce a safe traversal cap (e.g., max 5,000 files and max depth 50 matching `MAX_FOLDER_DEPTH`) with a clear user-facing warning if a massive folder exceeds the limit instead of hanging the tab.
- In `apps/web/src/features/drive/uploads/upload-engine.ts`:
  - Normalize `pathKey` case-insensitively (`segment.toLowerCase()`).
  - Restrict the 20-page folder lookup fallback in `createOrLookupSingleFolder()` strictly to `res.status === 409` (fail fast on `400`/`403`/`429`/`500`).
  - Keep original `folderSegments` (or `originalParentId`) intact until upload completes, and invalidate `sharedFolderCache` entries on `404` / folder deletion so Retry recreates the missing folder cleanly instead of looping on stale `404`.
- In `apps/web/src/features/drive/uploads/UploadQueueCard.tsx`:
  - Virtualize or cap rendered rows (e.g., `@tanstack/react-virtual` or windowed display for >50 tasks) so large folder drops stay 60 FPS without DOM freeze.
- **Verify**: `bun test apps/web`

### Step 4: Closure proofs, related-feature regression checks & full verification
- Add unit tests under `apps/web/src/__tests__/` proving:
  1. `dropped-items.ts` extracts empty root folders and empty nested subfolders, filters `.DS_Store`/`Thumbs.db`/`desktop.ini`/`._*`, and enforces the traversal cap cleanly.
  2. `upload.store.ts` flags case-insensitive duplicate filenames in the same batch upfront without enqueueing conflicting parallel uploads.
  3. `handleDismissAll` / dismiss helper aborts live `uploadId`s on dismissed error tasks; `409 NAME_CONFLICT` marks task non-retryable and aborts session.
  4. `createOrLookupSingleFolder` only falls back to folder lookup on `409`, uses case-insensitive cache keys, and invalidates stale cached folder IDs on `404`.
  5. `beforeunload` activates for both active AND paused uploads.
- Update Plan `021` status to `DONE` in `Vexel-Docs/06-Improvement-Plans/README.md`.
- **Verify**: `bun run verify`

## Closure Proof & Related-Feature Regression Matrix

| Check Type | Target Feature / Edge Case | Verification Method |
| :--- | :--- | :--- |
| **Closure Proof** | OS file drop on Trash/Starred/Search/Public Share `VIEWER`/chrome calls `preventDefault()` & never navigates tab | Unit test + manual/browser check |
| **Closure Proof** | Public Share `EDITOR` supports OS drag-and-drop upload into active subfolder | Code & integration test |
| **Closure Proof** | "Dismiss transfers" calls `DELETE /api/uploads/:id` for failed tasks with `uploadId` | New unit test in `apps/web/src/__tests__/` |
| **Closure Proof** | Same-batch duplicate filenames (`a.txt` + `A.TXT`) flagged upfront; `409` aborts session & disables Retry | New unit test in `apps/web/src/__tests__/` |
| **Closure Proof** | Empty dropped folders created; `.DS_Store`/`Thumbs.db` skipped; huge drop bounded; `UploadQueueCard` stays responsive | New unit test in `apps/web/src/__tests__/` |
| **Closure Proof** | Paused uploads trigger `beforeunload`; `sharedFolderCache` recovers from deleted folder `404` & only scans on `409` | New unit test in `apps/web/src/__tests__/` |
| **Related Regression** | Internal `@dnd-kit` drag-and-drop (moving files/folders inside Drive) is completely unaffected by global OS file drop guard | Verify `dataTransfer.types.includes("Files")` guard & existing DnD tests |
| **Related Regression** | Normal multi-file & nested folder uploads, Pause/Resume, per-row Cancel, and folder navigation during queued upload | Existing upload tests & Astryx check |
| **Related Regression** | Astryx Design System compliance (`fail: 0`) | `bunx --cwd apps/web astryx doctor --built .` |

## Done criteria

- [x] Global OS file-drop guard prevents accidental browser navigation everywhere outside active upload dropzones, without interfering with internal `@dnd-kit` drag-and-drop.
- [x] Public Share `EDITOR` mode supports OS drag-and-drop uploads.
- [x] Dismissing failed uploads aborts live server sessions; duplicate batch filenames are caught upfront; `409` tasks do not loop Retry.
- [x] Empty dropped folders are created, OS junk is filtered, traversal & queue rendering are bounded, paused uploads trigger `beforeunload`, and `sharedFolderCache` handles `404`/case-insensitivity/`409`-only lookup.
- [x] All closure tests and related-feature regression tests pass; `bun run verify` exits 0; `README.md` updated.

## STOP conditions

- If the global `window` drop guard interferes with `@dnd-kit` pointer/drag events in any browser, restrict it strictly to native `dataTransfer?.types.includes("Files")` events and verify both internal DnD and external OS drops.
- If `bunx --cwd apps/web astryx doctor --built .` reports any `[fail]` (e.g., raw HTML/CSS violation), fix using Astryx primitives before completing.
