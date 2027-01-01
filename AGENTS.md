# AGENTS.md - Vexel Engineering & AI Agent Specification

This repository builds **Vexel**: a self-hosted & cloud-ready file workspace powered by **Bun**, **Hono RPC**, **Drizzle ORM** (SQLite WAL + PostgreSQL), **Pluggable Storage** (Sharded Local Disk + S3/R2), and the **Astryx Design System** (`@astryxdesign/core`).

> **Mandatory Language Rule:** All UI copy, error messages, TypeScript identifiers, JSDoc comments, commit messages, and documentation in `Vexel-Docs/` **must be written in professional English**.
>
> **Mandatory Punctuation Rule (No Em-Dashes):** Never use Unicode em-dashes (`\u2014`) in UI copy, error messages, code comments, JSDoc, commit messages, or documentation. Always use standard ASCII hyphens (`-`) instead (e.g., ` - ` for inline breaks, `-` for empty table placeholders). Only preserve `\u2014` inside explicit Unicode filename/text test fixtures that verify user-uploaded content.
>
> **Core Product Philosophy (Advanced Engineering, Effortless Client UX):** Under the hood, enforce rigorous enterprise engineering (atomic SQL quotas, dual-dialect seams, resumable chunking, strict security boundaries). On the surface, keep the client UI **calm, effortless, and consumer-simple** - zero technical jargon (`UUIDv7`, `Multipart`, `Presigned URL`, `Materialized Path`) in user-facing copy, progressive disclosure for advanced options, and one obvious primary action per screen.

---

## 1. Documentation Single Source of Truth (`Vexel-Docs/`)

`Vexel-Docs/` is an **Obsidian Vault** structured using the **Diátaxis Framework**. Read the relevant spec before writing code:

- **Vault Entry / Map of Content:** `Vexel-Docs/00-Home.md`
- **Master Architecture Blueprint:** `Vexel-Docs/ARCHITECTURE.md`
- **Ubiquitous Domain Glossary & Seams:** `Vexel-Docs/GLOSSARY.md`
- **Sequential Roadmap & Phase Gates:** `Vexel-Docs/04-Explanation/Implementation-Roadmap.md`
- **Binding Technical References (`Vexel-Docs/03-Reference/`):**
  - `Monorepo-and-Tech-Stack.md`
  - `Database-Schema-and-Repositories.md`
  - `Storage-Adapter-Specification.md`
  - `REST-API-and-RPC-Contract.md`
  - `Security-and-Access-Control.md`
  - `UI-UX-and-Astryx-Design-System.md`
- **Immutable Architecture Decisions (`Vexel-Docs/05-ADR/`):** `ADR-0001` through `ADR-0005` - do **not** re-litigate settled decisions without user approval.

---

## 2. Backend-First Delivery & Documentation Synchronization

### Backend-First Delivery

- Implement and verify backend contracts, persistence, services, and security boundaries before starting the corresponding frontend UI/UX work.
- Treat the frontend as a follow-on consumer of stable API contracts. Do not develop backend and frontend feature scopes in parallel unless the user explicitly approves an exception.
- Follow the sequence and acceptance gates in `Vexel-Docs/04-Explanation/Implementation-Roadmap.md`. A backend feature being complete does not mean its frontend is complete.

### Documentation Synchronization

- Before changing code, identify the authoritative documentation that describes the affected behavior, contract, architecture, command, configuration, or acceptance gate.
- Update affected documentation in the same logical change whenever code changes alter or complete a documented API, shared schema, database model/migration, environment variable, security/storage invariant, user workflow, workspace command, deployment behavior, or implementation status.
- After editing, compare the changed code and documentation. Preserve accurate material; edit only statements that are stale, incorrect, or required to explain the change. Keep future-facing specifications clearly identified as target behavior rather than delivered functionality.
- Distinguish **Implemented** (the behavior exists in checked-in source) from **Verified** (its documented acceptance criteria have been exercised and passed). Do not mark a roadmap checkbox complete based only on code presence. Performance, provider, and deployment claims require the corresponding measured or live validation.
- Do not change an accepted ADR to resolve a code/documentation conflict without explicit user approval. Surface the conflict and ask whether the implementation or the ADR should change.
- Keep all `Vexel-Docs/` content in professional English and preserve the existing Diátaxis and Obsidian conventions.

### Documentation Completion Check

Before reporting a task complete, confirm that:

1. Relevant documentation was reviewed against the final code/configuration.
2. Any affected documentation was updated, or no documentation change was needed.
3. Roadmap status and acceptance checkboxes reflect evidence actually gathered.

---

## 3. Mandatory Skill Routing (`.agents/skills/`)

Always load and apply the corresponding skill(s) from `.agents/skills/<skill-name>/SKILL.md` (and `apps/web/.agents/skills/astryx-project/SKILL.md` for web UI) for the task at hand. Use `find-skills` whenever a new specialized capability is needed.

| Task Domain | Required Skill(s) in `.agents/skills/` | Key Enforcement |
| :--- | :--- | :--- |
| **Scope & Minimalism (Every Task)** | `ponytail` | Smallest complete change; zero speculative bloat; preserve all validation at trust boundaries. |
| **TypeScript Authoring (`*.ts`, `*.tsx`)** | `typescript-best-practices`, `typescript-advanced-types` | Branded IDs, discriminated unions, `unknown` over `any`, zero unsafe `as`, `satisfies`, `pino` telemetry (no `console.log`). |
| **Bun Runtime & Backend (`apps/api`)** | `bun-runtime`, `hono-core`, `hono-rpc`, `hono-validation` | Chained Hono routes preserving `AppType`, `@hono/zod-validator`, native `Bun.sqlite`, `Bun.password` (Argon2id), `Bun.file().slice()`. |
| **Database & SQL (`apps/api/src/db`)** | `drizzle`, `supabase-postgres-best-practices` | Explicit `db.select()` builder only (`db.query.*` banned), surrogate UUIDv7 PKs, no `pgEnum`, proper composite indexes, sibling `.repo.test.ts`. |
| **UI Scaffolding & Components (`apps/web`)** | `astryx` + `apps/web/.agents/skills/astryx-project` | Run `bunx astryx build "<intent>"` -> `template` -> `component`. Exact `0.7.17` lock. Zero raw `<div>`/`<span>`, `.css`/`@apply`, or `#hex`/`px`. Verify with `astryx doctor --built .`. |
| **TanStack Routing, State & Virtualization** | `tanstack-router-best-practices`, `tanstack-query-best-practices`, `tanstack-integration-best-practices`, `tanstack-virtual`, `tanstack-pacer`, `vite-patterns` | Type-safe URL/search-param state, `<16ms` optimistic mutations, 60 FPS virtualized Grid/List canvas, throttled upload progress updates. |
| **Visual Polish, Motion & UX Review** | `ui-taste`, `ui-ux-pro-max`, `apple-design`, `web-design-guidelines`, `ios-design`, `vercel-react-best-practices` | Consumer-simple UX, anti-slop craft (1 accent, 1 neutral family, 0 emoji icons, tabular numerals), interruptible springs, `prefers-reduced-motion`, WCAG 4.5:1 & `:focus-visible`. |
| **Auth, Uploads, Shares & Security** | `security-review` | Trace attacker-controlled inputs; enforce `owner_id`, `ShareScope` ancestry, `Origin` CSRF check, safe inline MIME allowlist, and atomic SQL quota updates. |
| **Architecture Seams & Trade-offs** | `improve-codebase-architecture`, `codebase-design`, `domain-modeling`, `council` | Deep modules with narrow interfaces; keep `GLOSSARY.md` & `05-ADR/` current; use `council` for high-stakes design decisions. |
| **Docker & Deployment (`docker/`)** | `docker-build-strategies`, `docker-compose-patterns`, `docker-destructive-guardrails` | Multi-stage `oven/bun:1-slim` (`amd64` + `arm64`), non-root `vexel:1001`, healthchecks, confirm before destructive volume/container cleanup. |
| **Testing & E2E Verification** | `webapp-testing` | Real `bun:test` unit/integration tests + Playwright E2E flows with condition-based waits (no arbitrary sleeps). |
| **Obsidian Vault & Technical Docs** | `obsidian-markdown`, `documentation-writer` | YAML frontmatter properties, `[[Wikilinks]]` (escaped `\|` in tables), callouts, Mermaid `internal-link`, Diátaxis quadrant separation. |
| **Git Version Control & Branching** | `git-advanced-workflows` | `main` default branch, atomic Conventional Commits in English, worktrees for parallel features, `--force-with-lease` only, never commit secrets or runtime `data/`. |

---

## 4. Non-Negotiable Architecture Guardrails

1. **Dialect Isolation:** Domain services (`apps/api/src/services/*`) never import `sqlite.ts` or `pg.ts` directly - always go through `apps/api/src/db/repositories/*.repo.ts`.
2. **LAN-Safe Dynamic Cookies:** Never hardcode `Secure: true` on cookies; always use `resolveCookieSecure()` (`COOKIE_SECURE=auto`) so CasaOS/ZimaOS HTTP LAN works without login loops.
3. **HttpOnly Sessions Only:** Never store auth tokens in `localStorage` or `sessionStorage`. Validate `Origin` on state-mutating requests.
4. **Anti-IDOR Share Scope:** Every `/api/s/:token/*` operation verifies `targetNode.path.startsWith(rootSharedNode.path)`, blocks guest rename/delete of `rootSharedNode`, and coerces guest `parentId: null` to `rootSharedNode.id`.
5. **Anti-XSS File Disposition:** Never serve `.svg`, `.html`, `.xml`, or `.js` inline. Use `resolveContentDisposition()` from `@vexel/shared`.
6. **Stream-First I/O:** Never call `arrayBuffer()` on full file uploads/downloads; stream via `ReadableStream<Uint8Array>` and `Bun.file().slice()`.
7. **Atomic Quota & S3 Size Check:** Verify actual object size (`stat()`/`HeadObject`) on multipart completion and update `storage_used` via conditional SQL `WHERE storage_quota = -1 OR storage_used + :size <= storage_quota`.

---

## 5. Workspace Verification & Git Discipline

Run all checks from the repository root before committing any logical unit of work:

```bash
bun run lint
bun run typecheck
bun test
bun run build
bunx --cwd apps/web astryx doctor --built .
```

Commit changes in clean, atomic **Conventional Commits** (`feat(...)`, `fix(...)`, `docs(...)`, `chore(...)`, `test(...)`, `refactor(...)`) on `main` or scoped feature branches (`feat/phase-1-core-backend`, etc.).
