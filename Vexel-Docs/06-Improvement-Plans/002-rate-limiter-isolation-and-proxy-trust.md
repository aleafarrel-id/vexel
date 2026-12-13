---
title: "Plan 002: Isolate Rate Limiters, Fix O(N) Prune & Harden Proxy Header Trust"
description: Isolate SlidingWindowRateLimiter per route family, cap O(N) prune thrashing, stop trusting X-Real-IP ahead of X-Forwarded-For, and use rightmost X-Forwarded-Host/Proto.
type: plan
status: done
priority: P1
effort: S
risk: LOW
planned_at: 13c3094
updated: 2026-12-13
tags:
  - vexel/plans
  - vexel/security
  - vexel/performance
---

# Plan 002: Isolate Rate Limiters, Fix O(N) Prune & Harden Proxy Header Trust

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `002` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 13c3094..HEAD -- apps/api/src/app.ts apps/api/src/middleware/rate-limit.middleware.ts apps/api/src/middleware/csrf.middleware.ts apps/api/src/config/env.ts apps/api/src/routes/shares.route.ts`
> Compare the "Current state" excerpts below against live code before editing; on a mismatch, treat it as a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: [[001-ci-gate-and-supply-chain-pinning|Plan 001]]
- **Category**: security, perf
- **Planned at**: commit `13c3094`, 2026-12-13

## Why this matters

Four high-severity issues converge in Vexel's rate-limiting and proxy-trust layer:
1. A single `SlidingWindowRateLimiter` (`maxBuckets = 10_000`) is shared across auth, setup, uploads, and public shares (`app.ts:60`). An unauthenticated client from one IP can send 5,000 requests with random `:token` paths to `POST /api/s/:token/unlock` (inserting 10,000 keys) to evict all login/password-reset/share-unlock buckets and defeat brute-force protection.
2. Once `buckets.size >= maxBuckets`, every subsequent new key runs an O(N) `prune(now)` scan allocating 10,000 filtered arrays on the Bun event loop (`rate-limit.middleware.ts:83-90,98-108`).
3. Under `TRUST_PROXY=true`, `resolveClientIp()` trusts client-spoofable `X-Real-IP` *before* `X-Forwarded-For` (`rate-limit.middleware.ts:20-21`), allowing trivial IP rate-limit bypass and `sessions.ipAddress` spoofing behind Caddy/Traefik/Cloudflare Tunnel/ALB.
4. `csrf.middleware.ts:23,29` and `env.ts:151-154` read the *leftmost* (client-spoofable) entry of `X-Forwarded-Host` and `X-Forwarded-Proto` instead of the *rightmost* proxy-appended entry.

## Current state

- `apps/api/src/app.ts:60` — creates one shared `rateLimiter` passed to `createAuthRoutes`, `createSystemRoutes`, `createNodesRoutes`, `createUploadsRoutes`, and `createSharesRoutes`.
- `apps/api/src/middleware/rate-limit.middleware.ts:13-34, 83-108` — `resolveClientIp` checks `x-real-ip` before `x-forwarded-for`; `consume()` calls `this.prune(now)` synchronously on every new key at capacity.
- `apps/api/src/routes/shares.route.ts:60-94, 145-167` — keys `share-unlock` by `IP + token` and consumes `share-unlock-token:<hash>` before checking whether the share exists, with no IP-only cap across distinct `:token` values.
- `apps/api/src/middleware/csrf.middleware.ts:20-37` — reads `x-forwarded-host?.split(",")[0]` and `x-forwarded-proto?.split(",")[0]`.
- `apps/api/src/config/env.ts:145-160` — `resolveCookieSecure` reads `forwardedProtoHeader?.split(",")[0]`.

Current `apps/api/src/middleware/rate-limit.middleware.ts:13-34`:
```ts
export function resolveClientIp(c: Context, env: AppEnv): string {
  if (env.TRUST_PROXY) {
    if (env.TRUST_CLOUDFLARE) {
      const cfIp = c.req.header("cf-connecting-ip")?.trim();
      if (cfIp) return cfIp;
    }

    const realIp = c.req.header("x-real-ip")?.trim();
    if (realIp) return realIp;

    const forwardedFor = c.req.header("x-forwarded-for");
    if (forwardedFor) {
      const entries = forwardedFor
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      const rightmostIp = entries[entries.length - 1];
      if (rightmostIp) return rightmostIp;
    }
  }
```

Current `apps/api/src/middleware/rate-limit.middleware.ts:83-90`:
```ts
    if (!existing && this.buckets.size >= this.maxBuckets) {
      this.prune(now);
      while (this.buckets.size >= this.maxBuckets) {
        const oldestKey = this.buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.buckets.delete(oldestKey);
      }
    }
```

ADR constraints:
- `ADR-0004`: `COOKIE_SECURE=auto` MUST continue to work over HTTP LAN (`http://192.168.x.x:8080`) and HTTPS reverse proxies (`X-Forwarded-Proto: https` when `TRUST_PROXY=true`).
- Existing tests may pass a custom `deps.rateLimiter` into `createApp({ rateLimiter })`; preserve backwards compatibility for test injection.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Security & rate-limit tests | `bun test apps/api/src/__tests__/security-remediations.test.ts apps/api/src/__tests__/backend-hardening.test.ts` | all pass |
| Full test suite | `bun test` | all pass |
| Typecheck | `bun run typecheck` | exit 0 |
| Lint | `bun run lint` | exit 0 |

## Suggested executor toolkit

- Skills: `security-review`, `ponytail`.
- Reference: `Vexel-Docs/03-Reference/Security-and-Access-Control.md`.

## Scope

**In scope**:
- `apps/api/src/middleware/rate-limit.middleware.ts`
- `apps/api/src/middleware/csrf.middleware.ts`
- `apps/api/src/config/env.ts`
- `apps/api/src/app.ts`
- `apps/api/src/routes/shares.route.ts`
- `apps/api/src/__tests__/security-remediations.test.ts` (add regression tests)
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Introducing Redis or external rate-limit stores (`ADR-0006` zero-Redis architecture).
- Changing `COOKIE_SECURE=auto` semantics for HTTP LAN (`ADR-0004`).

## Git workflow

- Branch: `fix/plan-002-rate-limiter-and-proxy-trust`
- Commit style: `fix(security): isolate rate limiters, cap prune frequency, and harden proxy header trust`
- Do NOT push unless instructed.

## Steps

### Step 1: Fix O(N) `prune()` thrashing and `X-Real-IP` precedence in `rate-limit.middleware.ts`

1. In `SlidingWindowRateLimiter`, add `private lastPruneAt = 0;` and a cooldown constant `const MIN_PRUNE_INTERVAL_MS = 5_000;`.
   - On capacity (`!existing && this.buckets.size >= this.maxBuckets`), only call `this.prune(now)` if `now - this.lastPruneAt >= MIN_PRUNE_INTERVAL_MS`; otherwise fall straight through to O(1) LRU-head eviction (`this.buckets.keys().next().value`).
   - Update `this.lastPruneAt = now` inside `prune(now)`.
2. In `resolveClientIp(c, env)`:
   - When `env.TRUST_PROXY` is `true`, check `CF-Connecting-IP` (only when `env.TRUST_CLOUDFLARE` is `true`), then check the **rightmost** non-empty entry of `X-Forwarded-For` FIRST.
   - Only fall back to `X-Real-IP` if `X-Forwarded-For` is absent (or gate `X-Real-IP` behind `TRUST_REAL_IP` if desired; falling back only when `X-Forwarded-For` is absent already stops spoofing behind Caddy/Traefik/Cloudflare/ALB/Nginx because all standard proxies set `X-Forwarded-For`). Validate extracted IP strings with a lightweight length/character check (`<= 64` chars, `[0-9a-fA-F.:]`) so arbitrary header garbage cannot pollute keys or `sessions.ipAddress`.

**Verify**: `bun test apps/api/src/__tests__/backend-hardening.test.ts` → all pass.

### Step 2: Isolate `SlidingWindowRateLimiter` instances in `app.ts` and add coarse IP cap in `shares.route.ts`

1. In `apps/api/src/app.ts`, instantiate separate `SlidingWindowRateLimiter` instances for:
   - `authRateLimiter = deps.rateLimiter ?? new SlidingWindowRateLimiter()` (used by `auth.route.ts` and `system.route.ts`)
   - `shareRateLimiter = deps.rateLimiter ?? new SlidingWindowRateLimiter()` (used by `shares.route.ts`)
   - `apiRateLimiter = deps.rateLimiter ?? new SlidingWindowRateLimiter()` (used by `nodes.route.ts` and `uploads.route.ts`)
   *(Using `deps.rateLimiter ?? new SlidingWindowRateLimiter()` keeps existing tests that inject a shared test limiter working while production isolates buckets completely.)*
2. In `apps/api/src/routes/shares.route.ts`:
   - Add a coarse IP-only rate limit middleware (`shareUnlockIpRateLimit`, e.g., `30` requests / 5 minutes per IP with NO `extraKey`) ahead of `unlockRateLimit` on `POST /:token/unlock`, so a single IP cannot spray thousands of random `:token` values to fill `shareRateLimiter`.
   - Similarly, add a coarse IP-only cap on public archive endpoints if needed, or bound `share-unlock-token` consumption so it does not allocate keys after the coarse IP limit rejects.

**Verify**: `bun test apps/api/src/__tests__/shares-uploads.integration.test.ts` → all pass.

### Step 3: Read rightmost `X-Forwarded-Host` and `X-Forwarded-Proto` in `csrf.middleware.ts` and `env.ts`

1. Add a small helper `extractRightmostHeaderValue(header: string | undefined): string | undefined` that splits on `,`, trims, filters non-empty entries, and returns the last entry (`entries[entries.length - 1]`).
2. Use it in `apps/api/src/middleware/csrf.middleware.ts:23,29` for `x-forwarded-host` and `x-forwarded-proto` (and verify `rawHost` contains no whitespace or control characters).
3. Use it in `apps/api/src/config/env.ts` inside `resolveCookieSecure()` for `forwardedProtoHeader`.

**Verify**: `bun test apps/api/src/__tests__/security-remediations.test.ts` → all pass.

## Test plan

Add tests in `apps/api/src/__tests__/security-remediations.test.ts` (following existing `describe` blocks):
1. **Bucket isolation**: Flooding `POST /api/s/<random-token>/unlock` cannot evict `auth:<ip>` rate-limit buckets in `createApp()`.
2. **Coarse IP unlock cap**: Sending >30 distinct random `:token` unlock requests from one IP returns `429 RATE_LIMITED`.
3. **O(N) prune cooldown**: Unit test `SlidingWindowRateLimiter` with `maxBuckets = 16`, insert 200 distinct keys within 100ms, verify size stays `<= 16` and `prune` does not thrash on every key.
4. **`X-Real-IP` vs `X-Forwarded-For`**: Under `TRUST_PROXY=true`, when both `X-Forwarded-For: 203.0.113.5` and forged `X-Real-IP: 198.51.100.1` are sent, `resolveClientIp` resolves `203.0.113.5`.
5. **Rightmost `X-Forwarded-Host`/`Proto`**: Under `TRUST_PROXY=true`, `X-Forwarded-Host: evil.example, drive.example` and `X-Forwarded-Proto: http, https` resolve to `https://drive.example`.

**Verify**: `bun test apps/api/src/__tests__/security-remediations.test.ts` → all pass, including all 5 new tests.

## Done criteria

- [ ] `bun run lint` exits 0
- [ ] `bun run typecheck` exits 0
- [ ] `bun test` exits 0 with all 5 new regression tests passing
- [ ] `bun run build` exits 0
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `Vexel-Docs/06-Improvement-Plans/README.md` status row for `002` updated to `DONE`

## STOP conditions

Stop and report back if:
- Any existing test in `apps/api/src/__tests__/` asserts that `X-Real-IP` overrides `X-Forwarded-For` — surface the test assertion and ask before changing its expected behavior.
- A step's verification fails twice after a reasonable fix attempt.
- The fix appears to require touching an out-of-scope file.

## Maintenance notes

- If a future deployment runs Nginx configured with *only* `X-Real-IP` and *no* `X-Forwarded-For`, the fallback still handles it cleanly; if two-tier reverse proxies are used, operators should ensure the edge proxy strips client `X-Real-IP` and appends to `X-Forwarded-For`.
