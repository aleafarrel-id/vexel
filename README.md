# Vexel

**Vexel** is being built as a self-hosted & cloud-ready file workspace combining homelab simplicity (**SQLite WAL + Sharded Local Disk**) with cloud scalability (**PostgreSQL + S3/R2 Direct Transfer**) and a desktop-class interface designed with the **Astryx Design System** (`@astryxdesign/core`).

---

## Current Implementation

- **Backend:** First-run setup, account/session flows, file and folder operations, streaming downloads, resumable uploads, public shares, administration endpoints, thumbnails, and housekeeping are implemented in the API.
- **Persistence:** SQLite WAL and PostgreSQL metadata repositories are available, alongside local-disk and S3-compatible storage adapters.
- **Frontend foundation:** Setup, login, registration, password reset, theme controls, and a basic authenticated drive shell are implemented with React and Astryx.
- **Frontend still in progress:** The drive shell does not yet provide file listing or working file/folder actions. The virtualized workspace, upload queue, previews, public-share pages, and admin UI remain planned work.
- **Verification:** Current implementation and remaining acceptance gates are tracked in [`Vexel-Docs/04-Explanation/Implementation-Roadmap.md`](Vexel-Docs/04-Explanation/Implementation-Roadmap.md). Docker configuration exists, but deployment and resource targets are not claimed as verified here.
- **End-to-end type safety:** Strict TypeScript, shared Zod contracts, Drizzle repositories, and Hono RPC (`hc<AppType>`) are in use.

The long-term product vision and binding target contracts are described in [`Vexel-Docs/ARCHITECTURE.md`](Vexel-Docs/ARCHITECTURE.md); they are not a claim that every target UI or deployment feature is already delivered.

---

## Monorepo Architecture

```text
vexel/
├── apps/
│   ├── api/            # Bun + Hono RPC API, Drizzle repositories & StorageAdapters
│   └── web/            # React 19 + Vite 6 + Astryx Design System (@astryxdesign/core)
├── packages/
│   └── shared/         # Shared Zod schemas, branded IDs, MIME rules & error codes
└── Vexel-Docs/         # Obsidian Knowledge Vault (Diátaxis SSOT)
```

---

## Quickstart

```bash
# 1. Copy environment defaults (SQLite WAL + Local Disk)
cp .env.example .env

# 2. Install workspace dependencies
bun install

# 3. Verify type safety, lint rules, and tests
bun run typecheck
bun run lint
bun test

# 4. Run API (:8080) and Web (:5173) in development
bun run dev:api
bun run dev:web
```

---

## Documentation (Obsidian Vault)

Open `Vexel-Docs/` as an **Obsidian Vault** starting at [`Vexel-Docs/00-Home.md`](Vexel-Docs/00-Home.md) or read [`Vexel-Docs/ARCHITECTURE.md`](Vexel-Docs/ARCHITECTURE.md).
AI Coding Agents must read [`AGENTS.md`](AGENTS.md) before modifying any file.
