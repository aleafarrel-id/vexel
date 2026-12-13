---
title: "Plan 007: Fix List Scroll-Snap, Upload Pause/Resume Race, Logout Cache Leak & UI Bugs"
description: Fix DriveFileList scroll reset on infinite-scroll/mutations, fix upload-engine pause/resume race and stale uploadId retry, clear TanStack Query cache on logout, and fix ShareDialog/PdfPageSlot/Admin optimistic/Markdown safety bugs.
type: plan
status: todo
priority: P1
effort: S-M
risk: LOW
planned_at: 13c3094
updated: 2026-12-13
tags:
  - vexel/plans
  - vexel/frontend
  - vexel/security
---

# Plan 007: Fix List Scroll-Snap, Upload Pause/Resume Race, Logout Cache Leak & UI Bugs

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `007` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 13c3094..HEAD -- apps/web/src/features/drive/browser/DriveFileList.tsx apps/web/src/features/drive/uploads/upload-engine.ts apps/web/src/lib/queries/auth.queries.ts apps/web/src/lib/queries/admin.queries.ts apps/web/src/features/share/ShareDialog.tsx apps/web/src/features/preview/pdf/PdfPageSlot.tsx apps/web/src/features/preview/text/markdown-safety.ts apps/web/src/features/preview/text/MarkdownRenderedPane.tsx`
> Compare the "Current state" excerpts below against live files before editing; on a mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S–M
- **Risk**: LOW
- **Depends on**: [[001-ci-gate-and-supply-chain-pinning|Plan 001]]
- **Category**: bug, security
- **Planned at**: commit `13c3094`, 2026-12-13

## Why this matters

Seven concrete, user-visible frontend correctness and security bugs degrade everyday Drive usage:
1. **List View scroll-snap bug**: In `DriveFileList.tsx:160-199,245-250`, the `scrollResetKey` `useEffect` depends on `syncListWindow`, which depends on `items.length`. Every time infinite scroll loads page 2+ or any item is added/deleted, `scrollTop` snaps back to `0`!
2. **Upload pause/resume race & dead-session retry**: Fast pause+resume in `upload-engine.ts:263-467` spawns two overlapping `runUploadTask` runs where the older `finally` deletes the newer run's `AbortController`; `retryUploadTask` keeps a dead `uploadId` after `404`/`410`.
3. **Cross-user TanStack Query cache leak on logout**: `useLogout` and `useDeleteOwnAccount` (`auth.queries.ts:96-101,236-241`) only reset `authKeys.me()` to `null` without clearing cached `nodes`, `shares`, and `admin` queries, transiently exposing User A's filenames and share tokens if User B signs in on the same browser tab.
4. **Unsaved `ShareDialog` draft wipe**: `ShareDialog.tsx:93-96` resets `draft` on every background refetch of `activeNode`/`activeShare`.
5. **Stale PDF page height on zoom**: `PdfPageSlot.tsx:37,86-90,128-129` retains off-screen `renderedSize` from the previous zoom scale, corrupting scroll height and active page tracking.
6. **Admin archive settings optimistic flicker**: `useUpdateAdminSettings` `onMutate` (`admin.queries.ts:92-109`) omits `archiveMaxExtractBytes`, `archiveRarEnabled`, and `archiveRarMaxBytes`.
7. **Markdown `/\` backslash & uppercase `HTTPS://` URL bypass**: `markdown-safety.ts:53-63` allows `/\evil.example` (treated as protocol-relative by Chromium/WebKit), and `MarkdownRenderedPane.tsx:24` checks `http://`/`https://` case-sensitively.

## Current state

- `apps/web/src/features/drive/browser/DriveFileList.tsx:245-250`:
```ts
  useEffect(() => {
    if (tableScrollEl && scrollResetKey !== undefined) {
      tableScrollEl.scrollTop = 0;
      syncListWindow(true);
    }
  }, [scrollResetKey, syncListWindow, tableScrollEl]);
```
- `apps/web/src/features/drive/uploads/upload-engine.ts:423-467`: `activeControllers.delete(taskId)` runs unconditionally in `finally` (even if overwritten by a resumed run), and `retryUploadTask` does not clear stale `uploadId` on 404/410.
- `apps/web/src/lib/queries/auth.queries.ts:96-101`: calls `cleanupSessionCaches()`, `queryClient.cancelQueries()`, `setUser(null)`, `queryClient.setQueryData(authKeys.me(), null)` — never clears other queries.
- `apps/web/src/features/share/ShareDialog.tsx:93-96`: `useEffect(() => { ... setDraft(...); }, [activeNode, activeShare, isOpen]);`
- `apps/web/src/features/preview/pdf/PdfPageSlot.tsx:37,128-129`: `renderedSize` is never reset when `scale` or `pdfDoc` changes.
- `apps/web/src/lib/queries/admin.queries.ts:92-109`: `onMutate` patches 5 fields, omitting the 3 archive fields.
- `apps/web/src/features/preview/text/markdown-safety.ts:53-63` & `MarkdownRenderedPane.tsx:24`.

ADR constraints:
- `ADR-0005`: Zero raw `<div>`/`<span>`, `.css` additions, or `#hex`/`px` literals. Must pass `bunx --cwd apps/web astryx doctor --built .`.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Web unit tests | `bun test apps/web/` | all pass |
| Full test suite | `bun test` | all pass |
| Typecheck & Lint | `bun run typecheck && bun run lint` | exit 0 |
| Build & Astryx check | `bun run build && bunx --cwd apps/web astryx doctor --built .` | exit 0, 0 errors |

## Suggested executor toolkit

- Skills: `tanstack-query-best-practices`, `vercel-react-best-practices`, `security-review`, `ponytail`.

## Scope

**In scope**:
- `apps/web/src/features/drive/browser/DriveFileList.tsx`
- `apps/web/src/features/drive/uploads/upload-engine.ts`
- `apps/web/src/lib/queries/auth.queries.ts`
- `apps/web/src/lib/queries/admin.queries.ts`
- `apps/web/src/features/share/ShareDialog.tsx`
- `apps/web/src/features/preview/pdf/PdfPageSlot.tsx`
- `apps/web/src/features/preview/text/markdown-safety.ts`
- `apps/web/src/features/preview/text/MarkdownRenderedPane.tsx`
- `apps/web/src/__tests__/markdown-safety.test.ts` (add regression tests)
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Refactoring `DriveWorkspaceShell` or introducing `@testing-library/react` (deferred to dedicated test/refactor plans).
- Modifying any CSS files under `apps/web/src/styles/`.

## Git workflow

- Branch: `fix/plan-007-frontend-correctness-and-logout-hygiene`
- Commit style: `fix(web): prevent list scroll snap, upload pause/resume race, and logout query-cache leak`
- Do NOT push unless instructed.

## Steps

### Step 1: Fix `DriveFileList` scroll-reset effect (`DriveFileList.tsx:245-250`)

Store `syncListWindow` in a ref (`const syncListWindowRef = useRef(syncListWindow); syncListWindowRef.current = syncListWindow;`) and change the scroll-reset effect to depend ONLY on `[scrollResetKey, tableScrollEl]`:
```ts
  useEffect(() => {
    if (tableScrollEl && scrollResetKey !== undefined) {
      tableScrollEl.scrollTop = 0;
      syncListWindowRef.current(true);
    }
  }, [scrollResetKey, tableScrollEl]);
```
Now loading page 2+ or adding/removing items updates the window cleanly without snapping `scrollTop` to `0`.

**Verify**: `bun run typecheck` → exit 0.

### Step 2: Fix `upload-engine.ts` pause/resume controller clobber and stale `uploadId` retry

In `apps/web/src/features/drive/uploads/upload-engine.ts`:
1. In `runUploadTask` `finally` (`line 424`), guard controller deletion by identity:
   `if (activeControllers.get(taskId) === controller) { activeControllers.delete(taskId); }`
2. Guard against overlapping runs for the same `taskId`: track `const runningTaskIds = new Set<string>();`. In `pumpUploadQueue`, skip any task where `runningTaskIds.has(t.id)`. Add `taskId` on entry to `runUploadTask` and delete in `finally` before calling `pumpUploadQueue()`.
3. In `runUploadTask` `catch` (`lines 406-422`), if `err instanceof ApiClientError && (err.status === 404 || err.status === 410)`, clear `uploadId: null, uploadedParts: [], loadedBytes: 0` on the task so tapping **Retry** cleanly initializes a fresh server upload session instead of looping 404/410 forever.

**Verify**: `bun run typecheck` → exit 0.

### Step 3: Clear private TanStack Query cache on logout, account deletion, and new login (`auth.queries.ts`)

In `apps/web/src/lib/queries/auth.queries.ts`:
- Inside `useLogout` `onSettled` (`lines 96-101`) and `useDeleteOwnAccount` `onSettled` (`lines 236-241`), remove all non-public queries after `queryClient.cancelQueries()`:
```ts
      queryClient.removeQueries({
        predicate: (query) => query.queryKey[0] !== "system" || query.queryKey[1] !== "status",
      });
      queryClient.setQueryData<PublicUser | null>(authKeys.me(), null);
```
- Also clear user-scoped queries in `useLogin` and `useRegister` `onSuccess` before setting the new user so stale cache from a previous session can never bleed across logins.

**Verify**: `bun run typecheck` → exit 0.

### Step 4: Fix `ShareDialog`, `PdfPageSlot`, `admin.queries.ts`, and Markdown URL safety

1. **`ShareDialog.tsx:93-96`**: Track a stable key (`const syncKey = isOpen && activeNode ? `${activeNode.id}:${activeShare?.id ?? "new"}:${activeShare?.updatedAt ?? ""}` : null`) or only reset `draft` when `isOpen` transitions `false -> true`, `activeNode.id` changes, or `activeShare?.id` changes — NOT on every object-reference refetch when `hasUnsavedChanges` is true.
2. **`PdfPageSlot.tsx:37,128-129`**: Reset `renderedSize` to `null` inside a `useEffect` whenever `pdfDoc` or `scale` changes (or store `{ width, height, scale }` in `renderedSize` and ignore it when `renderedSize.scale !== scale`) so off-screen pages immediately use the new `placeholderWidth`/`placeholderHeight`.
3. **`admin.queries.ts:92-122`**: Include `archiveMaxExtractBytes`, `archiveRarEnabled`, and `archiveRarMaxBytes` in the optimistic `prevSettings` update (and update `prevStatus.capabilities.archivePreview` if present).
4. **`markdown-safety.ts:53-63` & `MarkdownRenderedPane.tsx:24`**:
   - In `safeMarkdownUrlTransform`, reject `trimmed.startsWith("//") || trimmed.startsWith("/\\") || trimmed.startsWith("\\")`.
   - In `MarkdownRenderedPane.tsx:24`, change `isExternal` to `/^https?:\/\//i.test(safeHref)`.

**Verify**: `bun test apps/web/ && bun run lint && bun run typecheck` → all pass.

## Test plan

1. Update `apps/web/src/__tests__/markdown-safety.test.ts` to assert:
   - `safeMarkdownUrlTransform("/\\evil.example")` returns `""`.
   - `safeMarkdownUrlTransform("\\\\evil.example")` returns `""`.
   - `safeMarkdownUrlTransform("HTTPS://example.com")` returns `"HTTPS://example.com"` and is matched by `/^https?:\/\//i`.
2. Run `bun test`, `bun run build`, and `bunx --cwd apps/web astryx doctor --built .`.

**Verify**: `bun run verify` → exits 0.

## Done criteria

- [ ] `bun run lint` exits 0
- [ ] `bun run typecheck` exits 0
- [ ] `bun test` exits 0 with new `markdown-safety` tests passing
- [ ] `bun run build` exits 0
- [ ] `bunx --cwd apps/web astryx doctor --built .` exits 0 with 0 errors
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `Vexel-Docs/06-Improvement-Plans/README.md` status row for `007` updated to `DONE`

## STOP conditions

Stop and report back if:
- `astryx doctor --built .` reports any new violation.
- `ShareDialog.tsx` fails to refresh form fields immediately after clicking "Save changes" (make sure `activeShare` server-mutation `onSuccess` still syncs the draft).

## Maintenance notes

- When adding new admin settings fields in the future, update `useUpdateAdminSettings` `onMutate` in `admin.queries.ts` alongside `AdminSettingsDto` to prevent UI toggle flicker.
