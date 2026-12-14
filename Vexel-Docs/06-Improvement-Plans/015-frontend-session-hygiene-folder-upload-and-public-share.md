---
title: "Plan 015: Frontend Session Cache Hygiene, Folder Upload Races & Public Share Caching"
description: Call cleanupSessionCaches on login/register/401, abort and epoch-guard client-thumbnail inFlightCache, paginate and epoch-guard folder upload creation, protect bfcache and error-task uploadId cleanup on pagehide, and fix public share thumbnail version and 404 share-info invalidation.
type: plan
status: todo
priority: P1
effort: S
risk: LOW
planned_at: 42594ff
updated: 2026-12-14
tags:
  - vexel/plans
  - vexel/frontend
  - vexel/security
  - vexel/wave-2
---

# Plan 015: Frontend Session Cache Hygiene, Folder Upload Races & Public Share Caching

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `015` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 42594ff..HEAD -- apps/web/src/features/auth/auth.queries.ts apps/web/src/features/drive/DriveWorkspaceShell.tsx apps/web/src/lib/client-thumbnail.ts apps/web/src/lib/upload-engine.ts apps/web/src/features/uploads/UploadQueueCard.tsx apps/web/src/pages/PublicSharePage.tsx apps/web/src/features/public-share/PublicShareWorkspace.tsx`
> If any in-scope file changed since `42594ff`, compare "Current state" excerpts against live code before proceeding; on mismatch, treat as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: [[007-frontend-scroll-upload-race-and-logout-hygiene|Plan 007]]
- **Category**: security, bug, frontend
- **Planned at**: commit `42594ff`, 2026-12-14

## Why this matters

Five frontend state-lifecycle and cache-hygiene bugs remain on multi-user browsers, large folder uploads, and public shares:
1. **Cross-user session cache bleed on login/register/401**: Plan `007` wired `cleanupSessionCaches()` into logout, but `useLogin().onSuccess`, `useRegister().onSuccess` (`auth.queries.ts:83-130`), and the 401 redirect handler in `DriveWorkspaceShell.tsx:280-303` do not clear in-memory caches or active upload tasks when switching accounts without clicking Logout.
2. **Zombie `inFlightCache` thumbnail requests & post-logout blob URL leaks**: `clearClientThumbnailCache()` (`client-thumbnail.ts:102-109, 162-163, 253-260`) clears the resolved blob URL map but does not abort or clear `inFlightCache`. An in-flight thumbnail generation from User A can finish *after* User B logs in and call `URL.createObjectURL` / `persistClientThumbnail` into User B's session. Additionally, when all subscribers unmount (`entry.subscribers === 0`), `inFlightCache` retains the aborted promise until settlement, blocking immediate retries.
3. **Folder upload pagination truncation, uncancelled folder creation, and stale `sharedFolderCache`**:
   - `createOrLookupSingleFolder()` (`upload-engine.ts:522-599`) fetches only the first page (`limit: 250`) when resolving a `409` folder conflict, failing on folders with >250 siblings.
   - `ensureFolderPath()` does not propagate the task's `AbortSignal` into folder-creation requests, and its `catch` block does not check `controller.signal.aborted`.
   - `sharedFolderCache.set(...)` can be populated by an in-flight request from a previous user/session after `resetAllUploadTasks()` is called.
4. **bfcache false-abort & orphaned `error`-task `uploadId` on `pagehide`**: `UploadQueueCard.tsx:295-302` aborts active uploads even when `event.persisted === true` (browser bfcache navigation), and skips attaching the `pagehide` beacon when all remaining tasks are in `status === "error"` even though they still hold a live server `uploadId`.
5. **Public share thumbnail cache-busting & stale 404 subfolder redirect**: `PublicSharePage.tsx:28` omits `version` when calling `getPublicShareThumbnailUrl(token, nodeId, version)`, serving stale cached thumbnails after replacement; `PublicShareWorkspace.tsx:335-345` redirects to the root of a share on 404 without invalidating `publicShareKeys.info(token)` when the error code is `SHARE_NOT_FOUND` (causing a redirect loop on revoked/expired shares).

## Current state

- `apps/web/src/features/auth/auth.queries.ts:83-130` — `useLogin` and `useRegister` do not call `cleanupSessionCaches()`.
- `apps/web/src/features/drive/DriveWorkspaceShell.tsx:280-303` — 401 redirect path does not call `cleanupSessionCaches()`.
- `apps/web/src/lib/client-thumbnail.ts:102-109, 162-163, 253-260` — `clearClientThumbnailCache()` leaves `inFlightCache` running; `entry.subscribers === 0` does not immediately evict from `inFlightCache`.
- `apps/web/src/lib/upload-engine.ts:278-289, 522-599` — `createOrLookupSingleFolder` stops after 1 page; `ensureFolderPath` ignores `AbortSignal`; `sharedFolderCache` has no `sessionEpoch` guard.
- `apps/web/src/features/uploads/UploadQueueCard.tsx:295-302` — `handlePageHide` ignores `event.persisted` and omits `status === "error"` tasks with live `uploadId`.
- `apps/web/src/pages/PublicSharePage.tsx:28` & `apps/web/src/features/public-share/PublicShareWorkspace.tsx:335-345` — missing `version` arg and missing `publicShareKeys.info(token)` invalidation on `SHARE_NOT_FOUND`.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Frontend unit tests | `bun test apps/web/src/__tests__/` | all pass |
| Astryx doctor check | `bunx --cwd apps/web astryx doctor --built .` | 0 errors |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `tanstack-query-best-practices`, `vercel-react-best-practices`, `ponytail`.

## Scope

**In scope**:
- `apps/web/src/features/auth/auth.queries.ts`
- `apps/web/src/features/drive/DriveWorkspaceShell.tsx`
- `apps/web/src/lib/client-thumbnail.ts`
- `apps/web/src/lib/upload-engine.ts`
- `apps/web/src/features/uploads/UploadQueueCard.tsx`
- `apps/web/src/pages/PublicSharePage.tsx`
- `apps/web/src/features/public-share/PublicShareWorkspace.tsx`
- Unit tests under `apps/web/src/__tests__/`
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Preview modals, keyboard shortcuts, and thumbnail polling backoff (handled in [[016-frontend-preview-a11y-keyboard-and-bounded-polling|Plan 016]]).

## Git workflow

Run from `main` (or branch `fix/015-frontend-session-upload-share`). Commit cleanly after `bun run verify` passes.

## Step-by-step

### Step 1: Wire `cleanupSessionCaches()` into login, register, and 401 redirect
- In `apps/web/src/features/auth/auth.queries.ts:83-130`: call `cleanupSessionCaches(queryClient)` at the start of `useLogin().onSuccess` and `useRegister().onSuccess` before seeding the new user's auth query data.
- In `apps/web/src/features/drive/DriveWorkspaceShell.tsx:280-303`: invoke `cleanupSessionCaches(queryClient)` before redirecting to `/login` on `401`.
- **Verify**: `bun run typecheck`

### Step 2: Abort and epoch-guard `client-thumbnail.ts` `inFlightCache`
- In `apps/web/src/lib/client-thumbnail.ts`:
  - Maintain a module-level `let cacheEpoch = 0`.
  - In `clearClientThumbnailCache()`, increment `cacheEpoch`, abort every entry's `AbortController` in `inFlightCache`, and call `inFlightCache.clear()`.
  - Capture `const myEpoch = cacheEpoch` at the start of each thumbnail generation task; before calling `URL.createObjectURL` or `persistClientThumbnail`, verify `myEpoch === cacheEpoch` (returning `null` without leaking an object URL if stale).
  - When a subscriber unsubscribes and `entry.subscribers === 0`, immediately abort its controller and call `inFlightCache.delete(nodeId)` so a subsequent re-mount starts fresh instead of awaiting an aborted promise.
- **Verify**: `bun test apps/web/src/__tests__/`

### Step 3: Fix `upload-engine.ts` folder pagination, abort propagation, and `sessionEpoch`, plus `UploadQueueCard.tsx` `pagehide`
- In `apps/web/src/lib/upload-engine.ts`:
  - Add a module-level `let sessionEpoch = 0`, incremented inside `resetAllUploadTasks()`. Guard `sharedFolderCache.set(...)` with `if (myEpoch === sessionEpoch)`.
  - Update `createOrLookupSingleFolder()` (`lines 522-599`) to loop over `nextCursor` (with a sensible safety cap, e.g. 20 pages / 5,000 entries) until the conflicting folder name is found or `nextCursor` is null.
  - Pass `AbortSignal` into `ensureFolderPath()` and its folder-creation/lookup requests, and check `controller.signal.aborted` in the `catch` block so aborted tasks transition cleanly to cancelled instead of error.
- In `apps/web/src/features/uploads/UploadQueueCard.tsx:295-302`:
  - In `handlePageHide(event)`, return early when `event.persisted` is `true`.
  - Attach the `pagehide` listener whenever any non-completed task holds a live `uploadId` (including `status === "error"` and `status === "paused"`).
- **Verify**: `bun test apps/web/src/__tests__/`

### Step 4: Fix public share thumbnail versioning and 404 share-info invalidation
- In `apps/web/src/pages/PublicSharePage.tsx:28`: forward `version` to `getPublicShareThumbnailUrl(token, nodeId, version)`.
- In `apps/web/src/features/public-share/PublicShareWorkspace.tsx:335-345`: when the subfolder query fails with `SHARE_NOT_FOUND` (e.g. share revoked or expired), call `queryClient.invalidateQueries({ queryKey: publicShareKeys.info(token) })` instead of redirecting back to the broken share root.
- **Verify**: `bun run typecheck`

### Step 5: Add unit tests and run full verification
- Add unit tests in `apps/web/src/__tests__/` verifying:
  1. `clearClientThumbnailCache()` aborts in-flight jobs and prevents stale jobs from writing to cache.
  2. `createOrLookupSingleFolder()` finds a conflicting folder on page 2 (`nextCursor`) and respects `sessionEpoch` after `resetAllUploadTasks()`.
- Update Plan `015` status to `DONE` in `Vexel-Docs/06-Improvement-Plans/README.md`.
- **Verify**: `bun run verify`

## Test plan

- `bun test apps/web/src/__tests__/`
- `bunx --cwd apps/web astryx doctor --built .`
- `bun run verify`

## Done criteria

- [ ] `cleanupSessionCaches()` runs on login, register, and 401 redirect.
- [ ] `clearClientThumbnailCache()` aborts/clears `inFlightCache` and epoch-guards blob URL creation and persistence; zero-subscriber entries are immediately evicted.
- [ ] `createOrLookupSingleFolder()` paginates `nextCursor`; `ensureFolderPath()` respects `AbortSignal`; `sharedFolderCache` is `sessionEpoch`-guarded.
- [ ] `UploadQueueCard` ignores `pagehide` when `event.persisted === true` and cleans up live `uploadId`s on `error` tasks.
- [ ] `PublicSharePage` forwards `version` to thumbnail URLs; `PublicShareWorkspace` invalidates `publicShareKeys.info(token)` on `SHARE_NOT_FOUND`.
- [ ] `bun run verify` exits 0 and `README.md` marks Plan `015` as `DONE`.

## STOP conditions

- If any Astryx UI component is modified, `bunx --cwd apps/web astryx doctor --built .` must pass with 0 errors; do not introduce raw `<div>`/`<span>`, `#hex`, or `px` values.
- If `bun run verify` fails after two targeted fix attempts, stop and report the failing test and diff.

## Maintenance notes

- Keep `cleanupSessionCaches()` as the single choke point for clearing TanStack Query cache, client thumbnail cache, and upload engine state so future session-scoped caches only need to register in one place.
