# Vexel

**Vexel** is a fast, modern, self-hosted & cloud-ready file workspace combining homelab simplicity (**SQLite WAL + Sharded Local Disk**) with cloud scalability (**PostgreSQL + S3/R2 Direct Transfer**) and a desktop-class interface built on the **Astryx Design System** (`@astryxdesign/core`).

---

## Key Capabilities

- **Zero-Config Homelab Deployment:** Single `oven/bun:1-slim` container (`amd64` & `arm64`, `< 250 MB` idle RAM) ready for CasaOS, ZimaOS, Umbrel, and TrueNAS Scale with an n8n-style First-Run Setup Wizard.
- **Pluggable Persistence & Storage:** Switch between **SQLite (WAL) / PostgreSQL** and **Local Sharded Blobs / Cloudflare R2 / AWS S3 / Supabase Storage / MinIO** purely via environment variables.
- **Desktop-Grade File Workspace:** Virtualized 60 FPS Grid & List views, marquee selection, OS folder drag-and-drop, resumable 5 MiB chunked uploads, and HTTP `Range` media streaming.
- **Capability-Based Public Sharing:** Google Drive-style `/s/:token` folder & file sharing (`VIEWER` / `EDITOR`) with password protection, expiry, download caps, and strict subtree ancestry confinement.
- **End-to-End Type Safety:** Strict TypeScript across Bun Workspaces, Zod boundary validation, Drizzle ORM repositories, and Hono RPC (`hc<AppType>`).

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
