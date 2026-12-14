---
title: "Plan 016: Frontend Preview Lifecycle, Accessibility, Keyboard Navigation & Bounded Polling"
description: Fix video/audio Space key double-toggle, PptxPreview orientation unlock, document viewer double-destroy, collapsed thumbnail sidebar inert a11y, streaming byte caps in audio-metadata and TextPreview, Prism json5/error eviction, bounded thumbnail polling backoff, ArchivePreview virtualizer/scroll resets, folder-drop resilience, download URL revocation delay, real loading flags, and Arrow-key scroll-into-view.
type: plan
status: todo
priority: P1
effort: M
risk: LOW
planned_at: 42594ff
updated: 2026-12-14
tags:
  - vexel/plans
  - vexel/frontend
  - vexel/a11y
  - vexel/wave-2
---

# Plan 016: Frontend Preview Lifecycle, Accessibility, Keyboard Navigation & Bounded Polling

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `016` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 42594ff..HEAD -- apps/web/src/features/preview/video/VideoPreview.tsx apps/web/src/features/preview/audio/AudioPreview.tsx apps/web/src/features/preview/office/PptxPreview.tsx apps/web/src/features/preview/office/DocxPreview.tsx apps/web/src/features/preview/office/XlsxPreview.tsx apps/web/src/features/preview/pdf/PdfPreview.tsx apps/web/src/lib/document-thumbnail.ts apps/web/src/styles/features/file-preview.css apps/web/src/lib/audio-metadata.ts apps/web/src/features/preview/text/TextPreview.tsx apps/web/src/lib/prism-highlighter.ts apps/web/src/features/drive/nodes.queries.ts apps/web/src/features/preview/archive/ArchivePreview.tsx apps/web/src/lib/dropped-items.ts apps/web/src/lib/download-engine.ts apps/web/src/features/drive/DriveWorkspaceShell.tsx apps/web/src/features/public-share/PublicShareWorkspace.tsx apps/web/src/features/drive/use-drive-keyboard-shortcuts.ts apps/web/src/features/drive/use-drive-selection.ts`
> If any in-scope file changed since `42594ff`, compare "Current state" excerpts against live code before proceeding; on mismatch, treat as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: M
- **Risk**: LOW
- **Depends on**: [[007-frontend-scroll-upload-race-and-logout-hygiene|Plan 007]], [[015-frontend-session-hygiene-folder-upload-and-public-share|Plan 015]]
- **Category**: bug, a11y, perf, frontend
- **Planned at**: commit `42594ff`, 2026-12-14

## Why this matters

A deep audit of frontend previewers, accessibility, keyboard navigation, and background polling identified 11 user-visible polish, memory, and reliability bugs:
1. **Video/Audio `Space` double-toggle**: `VideoPreview.tsx:244-278, 382-387` (and `AudioPreview.tsx:158`) handle `Space` at both the `<video>`/slider control and the window keydown listener, causing play/pause to toggle twice or hijack `[role="slider"]` keyboard interaction.
2. **`PptxPreview` stuck screen orientation lock**: `PptxPreview.tsx:58-84, 228-235` locks `screen.orientation` to landscape in fullscreen but does not unlock and reset `isLandscape(false)` when exiting fullscreen (`!document.fullscreenElement`) or on unmount.
3. **Document viewer double `.destroy()`**: `DocxPreview.tsx:132-194`, `PptxPreview.tsx:162-225`, `XlsxPreview.tsx:128-205`, `PdfPreview.tsx:198-224`, and `document-thumbnail.ts:148-186` can call `.destroy()` twice during unmount/error teardown, throwing unhandled worker/PDF.js errors.
4. **Collapsed thumbnail sidebar keyboard trap**: `PdfPreview.tsx:643-694`, `DocxPreview.tsx:517-565`, `PptxPreview.tsx:558-607`, and `file-preview.css:287-294` hide collapsed thumbnail sidebars visually via width/opacity without `inert` or `visibility: hidden`, so Tab still focuses dozens of invisible thumbnail buttons.
5. **Unbounded `response.arrayBuffer()` / `response.text()` in `audio-metadata.ts` & `TextPreview.tsx` + Prism cache leaks**: `audio-metadata.ts:48-58` and `TextPreview.tsx:32-43` buffer full responses without a streaming byte cap; `prism-highlighter.ts:166-285` is missing `json5: ["json"]` dependency and caches rejected language-load promises permanently.
6. **Unbounded `PENDING`/`PROCESSING` thumbnail polling**: `nodes.queries.ts:100-130` polls indefinitely at a fixed interval even if a thumbnail job stalls on a server with `ENABLE_WORKERS=false`, draining battery and server quota.
7. **`ArchivePreview` scroll & row-height drift**: `ArchivePreview.tsx:215-287` does not reset `scrollTop` when the search filter changes and does not call `rowVirtualizer.measure()` when responsive `rowHeight` changes.
8. **Single unreadable file aborts entire folder drop**: `dropped-items.ts:14-40` lets one `fileEntry.file()` error reject the entire folder traversal instead of skipping/isolating the unreadable entry.
9. **Premature `URL.revokeObjectURL` in `download-engine.ts`**: `download-engine.ts:62-74` revokes blob URLs after `1000ms`, which can break downloads on slow mobile browsers before the OS download manager finishes reading the blob.
10. **Hardcoded/stale `isDownloading` & `isDeleting` flags**: `DriveWorkspaceShell.tsx:476, 605` and `PublicShareWorkspace.tsx:686-687, 799` pass placeholder booleans instead of real mutation/download state.
11. **Arrow-key navigation off-screen & stuck checkbox focus**: `use-drive-keyboard-shortcuts.ts:288-292, 413-422` and `use-drive-selection.ts:131-148, 311-325` move selection with Arrow keys without scrolling the active row/tile into view or blurring a previously focused checkbox.

## Current state

- `apps/web/src/features/preview/video/VideoPreview.tsx:244-278, 382-387` & `apps/web/src/features/preview/audio/AudioPreview.tsx:158` — missing `defaultPrevented` / slider guard and `<video>` Space propagation stop.
- `apps/web/src/features/preview/office/PptxPreview.tsx:58-84, 162-235, 558-607` — orientation lock not unlocked on fullscreen exit/unmount; double `.destroy()`; sidebar missing `inert`.
- `apps/web/src/features/preview/office/DocxPreview.tsx:132-194, 517-565`, `XlsxPreview.tsx:128-205`, `PdfPreview.tsx:198-224, 643-694`, `apps/web/src/lib/document-thumbnail.ts:148-186` — double `.destroy()` and missing `inert`.
- `apps/web/src/styles/features/file-preview.css:287-294` — collapsed sidebar lacks `visibility: hidden`.
- `apps/web/src/lib/audio-metadata.ts:48-58`, `apps/web/src/features/preview/text/TextPreview.tsx:32-43`, `apps/web/src/lib/prism-highlighter.ts:166-285` — unbounded reads; missing `json5` dep and rejected-promise eviction.
- `apps/web/src/features/drive/nodes.queries.ts:100-130` — fixed-interval polling without backoff or cap.
- `apps/web/src/features/preview/archive/ArchivePreview.tsx:215-287`, `apps/web/src/lib/dropped-items.ts:14-40`, `apps/web/src/lib/download-engine.ts:62-74`, `apps/web/src/features/drive/DriveWorkspaceShell.tsx:476, 605`, `apps/web/src/features/public-share/PublicShareWorkspace.tsx:686-687, 799`, `apps/web/src/features/drive/use-drive-keyboard-shortcuts.ts:288-292, 413-422`, `apps/web/src/features/drive/use-drive-selection.ts:131-148, 311-325`.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Frontend unit tests | `bun test apps/web/src/__tests__/` | all pass |
| Astryx doctor check | `bunx --cwd apps/web astryx doctor --built .` | 0 errors |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `web-design-guidelines`, `vercel-react-best-practices`, `tanstack-query-best-practices`, `tanstack-virtual`, `ponytail`.

## Scope

**In scope**:
- `apps/web/src/features/preview/video/VideoPreview.tsx`
- `apps/web/src/features/preview/audio/AudioPreview.tsx`
- `apps/web/src/features/preview/office/PptxPreview.tsx`
- `apps/web/src/features/preview/office/DocxPreview.tsx`
- `apps/web/src/features/preview/office/XlsxPreview.tsx`
- `apps/web/src/features/preview/pdf/PdfPreview.tsx`
- `apps/web/src/lib/document-thumbnail.ts`
- `apps/web/src/styles/features/file-preview.css`
- `apps/web/src/lib/audio-metadata.ts`
- `apps/web/src/features/preview/text/TextPreview.tsx`
- `apps/web/src/lib/prism-highlighter.ts`
- `apps/web/src/features/drive/nodes.queries.ts`
- `apps/web/src/features/preview/archive/ArchivePreview.tsx`
- `apps/web/src/lib/dropped-items.ts`
- `apps/web/src/lib/download-engine.ts`
- `apps/web/src/features/drive/DriveWorkspaceShell.tsx`
- `apps/web/src/features/public-share/PublicShareWorkspace.tsx`
- `apps/web/src/features/drive/use-drive-keyboard-shortcuts.ts`
- `apps/web/src/features/drive/use-drive-selection.ts`
- Unit tests under `apps/web/src/__tests__/`
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Backend API routes or services.
- Session cache and upload engine changes (handled in [[015-frontend-session-hygiene-folder-upload-and-public-share|Plan 015]]).

## Git workflow

Run from `main` (or branch `fix/016-frontend-preview-a11y-polling`). Commit cleanly after `bun run verify` passes.

## Step-by-step

### Step 1: Fix media keyboard handling, PPTX orientation lock, document viewer teardown, and collapsed sidebar `inert`
- In `VideoPreview.tsx:244-278, 382-387` and `AudioPreview.tsx:158`:
  - Return early in the keyboard handler when `event.defaultPrevented` is true or `(event.target as Element | null)?.closest('[role="slider"]')` matches.
  - On `<video onKeyDown>`, prevent duplicate `Space` propagation when handled at the player level.
- In `PptxPreview.tsx:58-84, 228-235`:
  - In the `fullscreenchange` handler, when `!document.fullscreenElement`, call `screen.orientation?.unlock?.()` (wrapped in `try/catch`) and `setIsLandscape(false)`.
  - Also unlock `screen.orientation` in the unmount cleanup effect.
- In `DocxPreview.tsx:132-194`, `PptxPreview.tsx:162-225`, `XlsxPreview.tsx:128-205`, `PdfPreview.tsx:198-224`, and `document-thumbnail.ts:148-186`:
  - Guard `.destroy()` calls with a local `destroyed` boolean (or null out the ref before calling `.destroy()`) so teardown is strictly idempotent.
- In `PdfPreview.tsx:643-694`, `DocxPreview.tsx:517-565`, `PptxPreview.tsx:558-607`, and `file-preview.css:287-294`:
  - Set `inert={!showThumbnails}` (using React 19 boolean `inert` prop) on the collapsed thumbnail sidebar container, and add `visibility: hidden;` to the collapsed CSS state in `file-preview.css`.
- **Verify**: `bun run typecheck && bunx --cwd apps/web astryx doctor --built .`

### Step 2: Add streaming byte caps, Prism fixes, and bounded thumbnail polling
- In `apps/web/src/lib/audio-metadata.ts:48-58` and `apps/web/src/features/preview/text/TextPreview.tsx:32-43`:
  - Read `res.body.getReader()` in a loop enforcing a hard byte cap (matching the existing max metadata / max text preview byte limit) and calling `await reader.cancel()` if exceeded, rather than calling unbounded `res.arrayBuffer()` / `res.text()`.
- In `apps/web/src/lib/prism-highlighter.ts:166-285`:
  - Add `json5: ["json"]` to the language dependency map.
  - On rejected language-load promises, delete the key from the loader cache map in `.catch(...)` so transient network errors can retry.
- In `apps/web/src/features/drive/nodes.queries.ts:100-130`:
  - Replace the fixed `PENDING`/`PROCESSING` `refetchInterval` with exponential backoff (`2_500ms -> 5_000ms -> 10_000ms`) and a hard max polling window of 2 minutes (`120_000ms`, returning `false` once exceeded). Reset the backoff timer when the query key or node list changes.
- **Verify**: `bun test apps/web/src/__tests__/`

### Step 3: Fix `ArchivePreview` virtualizer, `dropped-items`, `download-engine`, loading flags, and Arrow-key navigation
- In `apps/web/src/features/preview/archive/ArchivePreview.tsx:215-287`:
  - Reset `scrollContainerRef.current.scrollTop = 0` when the search query changes.
  - Call `rowVirtualizer.measure()` in a `useEffect` whenever `rowHeight` changes.
- In `apps/web/src/lib/dropped-items.ts:14-40`:
  - Wrap per-entry `fileEntry.file(...)` / directory traversal reads in `try/catch` so a single unreadable file logs/skips cleanly without aborting the entire folder drop.
- In `apps/web/src/lib/download-engine.ts:62-74`:
  - Extend the `URL.revokeObjectURL` timeout from `1_000ms` to `60_000ms`.
- In `apps/web/src/features/drive/DriveWorkspaceShell.tsx:476, 605` and `apps/web/src/features/public-share/PublicShareWorkspace.tsx:686-687, 799`:
  - Wire real `isDownloading` (from download store / active download state) and `isDeleting` (from mutation `.isPending`) instead of hardcoded booleans.
- In `apps/web/src/features/drive/use-drive-keyboard-shortcuts.ts:288-292, 413-422` and `apps/web/src/features/drive/use-drive-selection.ts:131-148, 311-325`:
  - When moving selection via Arrow keys, blur any currently focused row checkbox (`document.activeElement` matching checkbox input) and scroll the newly active item into view (`scrollIntoView({ block: "nearest" })` or virtualizer `scrollToIndex`).
- **Verify**: `bun run typecheck && bun test apps/web/src/__tests__/`

### Step 4: Add targeted unit tests and run full verification
- Add unit tests in `apps/web/src/__tests__/` covering:
  1. `prism-highlighter` evicts rejected loader promises and includes `json5 -> json` dependency.
  2. `dropped-items` continues collecting remaining files when one entry throws.
  3. Bounded thumbnail polling backoff helper caps at 2 minutes.
- Update Plan `016` status to `DONE` in `Vexel-Docs/06-Improvement-Plans/README.md`.
- **Verify**: `bun run verify`

## Test plan

- `bun test apps/web/src/__tests__/`
- `bunx --cwd apps/web astryx doctor --built .`
- `bun run verify`

## Done criteria

- [ ] `VideoPreview` and `AudioPreview` do not double-toggle on `Space` or hijack `[role="slider"]`.
- [ ] `PptxPreview` unlocks `screen.orientation` on fullscreen exit and unmount.
- [ ] Document viewers and `document-thumbnail.ts` never call `.destroy()` twice.
- [ ] Collapsed thumbnail sidebars set `inert` and `visibility: hidden`.
- [ ] `audio-metadata.ts` and `TextPreview.tsx` enforce streaming byte caps; `prism-highlighter.ts` maps `json5 -> json` and evicts rejected promises.
- [ ] Thumbnail `refetchInterval` uses exponential backoff capped at 2 minutes.
- [ ] `ArchivePreview` resets scroll on filter change and re-measures on `rowHeight` change; `dropped-items` isolates per-file errors; `download-engine` waits `60_000ms` before revoking blob URLs; `isDownloading`/`isDeleting` reflect real state; Arrow navigation blurs checkboxes and scrolls active item into view.
- [ ] `bun run verify` exits 0 and `README.md` marks Plan `016` as `DONE`.

## STOP conditions

- Do not introduce raw `<div>`/`<span>`, `#hex`, or `px` values in Astryx TSX components; `bunx --cwd apps/web astryx doctor --built .` must pass with 0 errors.
- If `bun run verify` fails after two targeted fix attempts, stop and report the failing test and diff.

## Maintenance notes

- When adding new document preview formats in the future, always wrap `.destroy()` in an idempotent guard and mark collapsed sidebars `inert`.
