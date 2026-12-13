---
title: "Plan 001: Add PR/Push CI Gate & Pin Docker/Actions Supply Chain"
description: Add automated GitHub Actions CI verification, pin SHA-256 verification for arm64 7zz in Dockerfile, and pin release workflow actions to commit SHAs.
type: plan
status: todo
priority: P1
effort: S
risk: LOW
planned_at: 13c3094
updated: 2026-12-13
tags:
  - vexel/plans
  - vexel/ci
  - vexel/security
---

# Plan 001: Add PR/Push CI Gate & Pin Docker/Actions Supply Chain

> **Executor instructions**: Follow this plan step by step. Run every verification command and confirm the expected result before moving to the next step. If anything in the "STOP conditions" section occurs, stop and report — do not improvise. When done, update the status row for Plan `001` in `Vexel-Docs/06-Improvement-Plans/README.md`.
>
> **Drift check (run first)**: `git diff --stat 13c3094..HEAD -- .github/workflows/docker-publish.yml docker/Dockerfile package.json`
> *(Note: `docker/Dockerfile` was modified in the working tree at planning time to add Stage 3b `sevenzip`. Compare the "Current state" excerpts below against the live files before editing; on a mismatch, treat it as a STOP condition.)*

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: LOW
- **Depends on**: none
- **Category**: dx, security
- **Planned at**: commit `13c3094` (with uncommitted Archive Preview working-tree changes), 2026-12-13

## Why this matters

Currently `.github/workflows/` contains only `docker-publish.yml`, which runs exclusively on `v*.*.*` tags or manual dispatch and executes **zero** lint, typecheck, test, or Astryx doctor checks before publishing multi-arch images. Furthermore, `docker/Dockerfile` skips SHA-256 checksum verification for the downloaded `7zz` binary on `linux/arm64` (`EXPECTED_SHA256=""`), and `docker-publish.yml` pins all 6 third-party GitHub Actions to mutable `@v*` major tags while passing `inputs.tag` into `$GITHUB_OUTPUT` without semver validation. Landing this plan first protects all subsequent plans with automated PR/push CI gates and closes two real supply-chain gaps.

## Current state

- `docker/Dockerfile` — multi-stage `oven/bun:1.4.5-slim` image; Stage 3b fetches standalone `7zz` binary (`lines 46-60`).
- `.github/workflows/docker-publish.yml` — tag/dispatch multi-arch image publisher (`lines 18-116`).
- `package.json` — root workspace scripts (`lint`, `typecheck`, `test`, `build`; no unified `verify` script).

Current `docker/Dockerfile:51-60`:
```dockerfile
 && case "${TARGETARCH}" in \
      amd64) ARCH_SUFFIX="x64"; EXPECTED_SHA256="914c7e20ad5ef8e4d3cf08620ff8894b28fe11b7eb99809d6930870fbe48a281" ;; \
      arm64) ARCH_SUFFIX="arm64"; EXPECTED_SHA256="" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
 && curl -fsSL "https://www.7-zip.org/a/7z${SEVENZIP_VERSION}-linux-${ARCH_SUFFIX}.tar.xz" -o /tmp/7z.tar.xz \
 && if [ -n "${EXPECTED_SHA256}" ]; then echo "${EXPECTED_SHA256}  /tmp/7z.tar.xz" | sha256sum -c -; fi \
 && mkdir -p /tmp/7z \
 && tar -xJf /tmp/7z.tar.xz -C /tmp/7z 7zz \
 && chmod 0755 /tmp/7z/7zz
```

Current `.github/workflows/docker-publish.yml:27-107`:
- Uses `actions/checkout@v4`, `docker/setup-qemu-action@v3`, `docker/setup-buildx-action@v3`, `docker/login-action@v3`, `docker/metadata-action@v5`, `docker/build-push-action@v6`.
- Lines 73–98 write `RAW_VER` directly to `$GITHUB_OUTPUT` with a static `EOF` delimiter and no semver regex validation.

Repo conventions (from `AGENTS.md` §5):
- Required workspace verification commands: `bun run lint`, `bun run typecheck`, `bun test`, `bun run build`, `bunx --cwd apps/web astryx doctor --built .`.
- Bun version pinned in `docker/Dockerfile:3`: `BUN_VERSION=1.4.5`.

## Commands you will need

| Purpose | Command | Expected on success |
| :--- | :--- | :--- |
| Lint | `bun run lint` | exit 0 |
| Typecheck | `bun run typecheck` | exit 0, no errors |
| Full test suite | `bun test` | exit 0, all tests pass |
| Build | `bun run build` | exit 0 |
| Astryx check | `bunx --cwd apps/web astryx doctor --built .` | exit 0, 0 errors |

## Suggested executor toolkit

- Skills: `docker-build-strategies`, `ponytail`.

## Scope

**In scope** (the only files you should modify/create):
- `.github/workflows/ci.yml` (create)
- `.github/workflows/docker-publish.yml`
- `docker/Dockerfile`
- `package.json`
- `Vexel-Docs/06-Improvement-Plans/README.md` (status row update only)

**Out of scope**:
- Any file under `apps/` or `packages/` (no runtime source code changes).
- Changing `BUN_VERSION` or `@astryxdesign/*` versions (`ADR-0005` exact `0.7.17` pin).

## Git workflow

- Branch: `feat/plan-001-ci-and-supply-chain` (or current working branch if operator prefers)
- Commit style: Conventional Commits in English, e.g. `ci(github): add PR verification workflow and pin supply-chain hashes`
- Do NOT push or open a PR unless the operator explicitly instructs it.

## Steps

### Step 1: Add unified `verify` script to root `package.json`

Add a `"verify"` script to root `package.json` that chains all 5 mandatory checks:
`"verify": "bun run lint && bun run typecheck && bun test && bun run build && bunx --cwd apps/web astryx doctor --built ."`

**Verify**: `bun run verify` → exits 0 with lint, typecheck, all tests, build, and `astryx doctor` passing.

### Step 2: Pin `arm64` `7zz` SHA-256 digest and make verification mandatory in `docker/Dockerfile`

1. Obtain the verified official SHA-256 digest for `https://www.7-zip.org/a/7z2409-linux-arm64.tar.xz` (download once to a temporary path outside the repo or via `curl -fsSL https://www.7-zip.org/a/7z2409-linux-arm64.tar.xz | sha256sum` — if network access is unavailable in the executor environment, STOP and ask the operator for the verified digest rather than guessing).
2. Set `EXPECTED_SHA256="<64-hex-digest>"` for the `arm64)` case in `docker/Dockerfile:53`.
3. Replace line 57:
   ```dockerfile
    && test -n "${EXPECTED_SHA256}" \
    && echo "${EXPECTED_SHA256}  /tmp/7z.tar.xz" | sha256sum -c - \
   ```
   so checksum verification can never be silently skipped.

**Verify**: Inspect `docker/Dockerfile` lines 50–61 to confirm both `amd64` and `arm64` have 64-char hex SHA-256 digests and `if [ -n` is removed. If Docker is available locally, run `docker build --target sevenzip -f docker/Dockerfile .` → exits 0.

### Step 3: Create `.github/workflows/ci.yml`

Create `.github/workflows/ci.yml` triggered on `push` to `main` and `pull_request`:
- Minimal permissions: `permissions: { contents: read }`
- `concurrency`: cancel-in-progress on PRs (`ci-${{ github.workflow }}-${{ github.ref }}`)
- Steps pinned to full 40-character commit SHAs (with `# vX.Y.Z` comments):
  1. `actions/checkout@<sha>`
  2. `oven-sh/setup-bun@<sha>` with `bun-version: "1.4.5"`
  3. `bun install --frozen-lockfile`
  4. `bun run lint`
  5. `bun run typecheck`
  6. `bun test`
  7. `bun run build`
  8. `bunx --cwd apps/web astryx doctor --built .`

**Verify**: Validate YAML syntax (e.g., `bun -e 'const s = await Bun.file(".github/workflows/ci.yml").text(); if (!s.includes("astrxy") && !s.includes("astryx doctor")) process.exit(1);'` or `actionlint` if installed) and confirm every `uses:` line uses a 40-hex commit SHA.

### Step 4: Harden `.github/workflows/docker-publish.yml`

1. Pin all 6 third-party actions (`actions/checkout`, `docker/setup-qemu-action`, `docker/setup-buildx-action`, `docker/login-action`, `docker/metadata-action`, `docker/build-push-action`) to exact 40-character commit SHAs with version comments.
2. Add a `verify` job (running the same lint/typecheck/test/build/`astryx doctor` checks) and make `build-and-push` declare `needs: [verify]` so broken code cannot be published to GHCR/Docker Hub.
3. In the `Resolve version tags` step (lines 73–98), validate `RAW_VER` strictly before emitting tags and use a randomized heredoc delimiter:
   ```bash
   if ! [[ "$RAW_VER" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]]; then
     echo "Invalid semver tag: $RAW_VER" >&2
     exit 1
   fi
   ```

**Verify**: Confirm no `@v[0-9]` mutable tags remain in `.github/workflows/` (`git grep -n "uses:.*@v" .github/workflows/` returns no matches).

## Test plan

- Run `bun run verify` locally to confirm the exact commands invoked by `.github/workflows/ci.yml` pass cleanly.
- Verify `git grep -n "uses:.*@v" .github/workflows/` returns 0 matches.
- Verify `docker/Dockerfile` has non-empty 64-character SHA-256 digests for both `amd64` and `arm64`.

## Done criteria

- [ ] `bun run verify` exits 0
- [ ] `.github/workflows/ci.yml` exists and runs `lint`, `typecheck`, `test`, `build`, and `astryx doctor` on `push` to `main` and `pull_request`
- [ ] `docker-publish.yml` gates `build-and-push` on `verify`, validates `RAW_VER` semver, and uses 40-char commit SHAs on all `uses:` directives
- [ ] `docker/Dockerfile` enforces mandatory SHA-256 verification for both `amd64` and `arm64` `7zz` tarballs
- [ ] No files outside the in-scope list are modified (`git status`)
- [ ] `Vexel-Docs/06-Improvement-Plans/README.md` status row for `001` updated to `DONE`

## STOP conditions

Stop and report back (do not improvise) if:
- You cannot verify the authentic SHA-256 digest for `7z2409-linux-arm64.tar.xz` or the exact 40-char commit SHAs for the GitHub Actions (e.g., offline sandbox) — never invent or guess cryptographic digests or SHAs.
- `bun run verify` fails on a pre-existing failure unrelated to this plan.
- Any file outside the in-scope list appears to require changes.

## Maintenance notes

- When bumping `SEVENZIP_VERSION` in `docker/Dockerfile`, update both `amd64` and `arm64` SHA-256 hashes together.
- When bumping `BUN_VERSION` in `docker/Dockerfile`, update `bun-version` in `.github/workflows/ci.yml` and `docker-publish.yml` in the same commit.
