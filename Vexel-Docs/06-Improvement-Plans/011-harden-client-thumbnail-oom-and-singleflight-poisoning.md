---
title: "Plan 011: Harden Client Thumbnail Sharp OOM DoS & Fix Archive Singleflight Poisoning"
description: Cap client-uploaded thumbnail pixel area and gate sharp behind a concurrency semaphore, and fix permanent singleflight cache poisoning plus ignored AbortSignal in ArchiveInspectorService.resolveManifest.
type: plan
status: todo
priority: P0
effort: S
risk: LOW
planned_at: 42594ff
updated: 2026-12-14
tags:
  - vexel/plans
  - vexel/security
  - vexel/ha
  - vexel/wave-2
---

# Plan 011: Harden Client Thumbnail Sharp OOM DoS & Fix Archive Singleflight Poisoning

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `011` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 42594ff..HEAD -- apps/api/src/services/thumbnail.service.ts apps/api/src/services/archive-inspector.service.ts`
> Compare "Current state" against live files before editing; on mismatch, treat as a STOP condition.

## Status

- **Priority**: P0
- **Effort**: S
- **Risk**: LOW
- **Depends on**: [[009-close-plan-001-to-006-residual-gaps|Plan 009]]
- **Category**: security, bug
- **Planned at**: commit `42594ff`, 2026-12-14

## Why this matters

Two high-impact availability/DoS flaws remain in the media and archive pipelines:
1. **Native libvips OOM DoS (`thumbnail.service.ts:12, 102-133`)**: `PUT /api/nodes/:id/thumbnail` runs `sharp(params.sourceBytes, { limitInputPixels: 100_000_000 })` (~400 MiB RGBA per decode) synchronously inside the HTTP handler, bypassing `this.maxConcurrency` and `this.stopped` (allowing 300 req/5m per user). A few concurrent `<= 512 KiB` high-resolution PNG/WebP uploads can OOM-kill API containers, including `ENABLE_WORKERS=false` API-only replicas.
2. **Permanent singleflight cache poisoning (`archive-inspector.service.ts:267-368`)**: `await this.zipSemaphore.acquire(internalController.signal)` executes *outside* `try { ... } finally { ... }`. Whenever `acquire()` rejects (`503 ARCHIVE_BUSY` under burst load), `this.inFlight.delete(cacheKey)` never runs — permanently poisoning `this.inFlight` for that archive until process restart and leaking `internalController`. Moreover, `params.signal` is accepted but never wired, so client disconnects never cancel queued semaphore waits or upstream S3/`7zz` work.

## Current state

- `apps/api/src/services/thumbnail.service.ts:12, 102-133`: `saveClientThumbnail` uses `MAX_INPUT_PIXELS = 100_000_000` with zero concurrency cap.
- `apps/api/src/services/archive-inspector.service.ts:297-368`:
  - `let releaseZip = await this.zipSemaphore.acquire(internalController.signal)` is on lines 306–308 *before* `try {` on line 310, while `this.inFlight.set(cacheKey, flightPromise)` runs synchronously at line 366.
  - `params.signal` is declared at line 272 and never referenced.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Archive & thumbnail tests | `bun test apps/api/src/__tests__/archive-preview.integration.test.ts apps/api/src/__tests__/admin-thumbnail-housekeeping.integration.test.ts apps/api/src/__tests__/security-remediations.test.ts` | all pass |
| Full verification gate | `bun run verify` | exit 0 |

## Suggested executor toolkit

- Skills: `security-review`, `ponytail`.

## Scope

**In scope**:
- `apps/api/src/services/thumbnail.service.ts`
- `apps/api/src/services/archive-inspector.service.ts`
- `apps/api/src/__tests__/archive-preview.integration.test.ts`
- `apps/api/src/__tests__/security-remediations.test.ts`
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Changing background worker `MAX_INPUT_PIXELS` (`100_000_000`) for original user photos.

## Git workflow

- Branch: `fix/plan-011-thumbnail-oom-and-singleflight-poisoning`
- Commit style: `fix(security): bound client thumbnail sharp concurrency/pixels and prevent archive singleflight poisoning`
- Do NOT push unless instructed.

## Steps

### Step 1: Cap client thumbnail pixel limit and concurrency in `ThumbnailService.saveClientThumbnail`

In `apps/api/src/services/thumbnail.service.ts`:
1. Add `const MAX_CLIENT_THUMBNAIL_PIXELS = 2_000_000;` (browser-extracted posters are `<= 400×400 = 160k` px; 2 MP gives >10× headroom while capping RGBA decode RAM to ~8 MiB instead of ~400 MiB).
2. Track `private activeClientThumbnails = 0;` with a ceiling of `Math.max(2, this.maxConcurrency)`. At entry to `saveClientThumbnail`, if `this.activeClientThumbnails >= maxClientConcurrency`, fail fast with `new AppError("RATE_LIMITED", 429, "Thumbnail processing is busy. Please try again shortly.", { retryAfterSec: 2 })` (or `503`). Increment before `sharp(...)` and decrement in `finally`.
3. Pass `limitInputPixels: MAX_CLIENT_THUMBNAIL_PIXELS` into `sharp(...)` inside `saveClientThumbnail`.

**Verify**: `bun test apps/api/src/__tests__/admin-thumbnail-housekeeping.integration.test.ts` → all pass.

### Step 2: Fix `ArchiveInspectorService.resolveManifest` singleflight poisoning and `AbortSignal` propagation

In `apps/api/src/services/archive-inspector.service.ts:267-368`:
1. Change `inFlight` to store `{ promise: Promise<ParsedArchiveManifest>; controller: AbortController; waiters: number }`.
2. Move `let releaseZip: (() => void) | null = null;` above `try` and place `releaseZip = await this.zipSemaphore.acquire(internalController.signal);` **inside** `try { ... } finally { ... }` so `this.inFlight.delete(cacheKey)` and `this.activeControllers.delete(internalController)` ALWAYS execute even when `acquire()` throws `503 ARCHIVE_BUSY` or `AbortError`.
3. Add a helper `awaitWithSignal(entry, params.signal)` that increments `entry.waiters`, listens to `params.signal`, decrements `entry.waiters` on abort (aborting `entry.controller` ONLY when `entry.waiters === 0` so one cancelled client never kills a shared singleflight for other live clients), and rejects the cancelled caller immediately with `AbortError`.

**Verify**: `bun test apps/api/src/__tests__/archive-preview.integration.test.ts` → all pass.

## Test plan

1. `security-remediations.test.ts`: Upload a valid PNG with huge dimensions (e.g., 3000×3000 = 9 MP, well under 512 KiB compressed) to `PUT /api/nodes/:id/thumbnail` and assert HTTP `400 VALIDATION_ERROR` (rejected by `MAX_CLIENT_THUMBNAIL_PIXELS`).
2. `archive-preview.integration.test.ts`: Saturate `zipSemaphore` (`zipConcurrency: 1, zipMaxQueue: 0`), trigger a `503 ARCHIVE_BUSY` on archive B, then release archive A and retry archive B — assert archive B **succeeds (200)** instead of returning permanently poisoned `503`! Also test aborting a single waiter cancels `resolveManifest` cleanly.

**Verify**: `bun run verify` → exits 0.

## Done criteria

- [ ] `bun run verify` exits 0
- [ ] Both new tests (client thumbnail pixel bomb & singleflight 503 recovery) pass
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `Vexel-Docs/06-Improvement-Plans/README.md` status row for `011` updated to `DONE`

## STOP conditions

Stop and report back if:
- Any existing video/document client thumbnail test uploads a test image larger than 2 MP — check dimensions before adjusting the cap.
- A step's verification fails twice after a reasonable fix attempt.

## Maintenance notes

- Never place any `await` before `try { ... } finally { this.inFlight.delete(cacheKey); }` in singleflight implementations.
