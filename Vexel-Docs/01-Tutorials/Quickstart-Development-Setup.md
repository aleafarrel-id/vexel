---
title: "Quickstart: Local Development & Verification Setup"
description: Step-by-step tutorial to bootstrap, run, test, and inspect Vexel locally.
type: tutorial
quadrant: tutorial
status: active
updated: 2026-12-01
tags:
  - vexel/tutorial
  - vexel/onboarding
aliases:
  - Quickstart
  - Local Setup
related:
  - "[[00-Home]]"
  - "[[Monorepo-and-Tech-Stack]]"
---

# Quickstart: Local Development & Verification Setup

> [!info] Goal of This Tutorial
> Take a fresh clone of Vexel from zero configuration to a running local API and current web UI using SQLite WAL + Local Disk storage.

---

## Prerequisites

Ensure the following tools are available in your shell:
- **Bun** `>= 1.2` (`bun --version`)
- **Node.js** `>= 22` (`node --version`)
- **Astryx CLI** `0.7.17` (`astryx --version`)
- **Docker** *(optional - needed for Phase 5 container verification or local Postgres/MinIO testing)*

---

## Step 1: Configure Local Environment

Copy `.env.example` to `.env` in the repository root:

```powershell
Copy-Item .env.example .env
```

Out of the box, `.env.example` defaults to **Zero-Config Development Mode**:
- `DB_DRIVER=sqlite` (`./data/db/vexel.sqlite` with automatic WAL mode)
- `STORAGE_DRIVER=local` (`./data/blobs` and `./data/tmp`)
- `PORT=8080` (Hono API) and `FRONTEND_URL=http://localhost:5173` (Vite dev server)

---

## Step 2: Install Dependencies

From the repository root:

```bash
bun install
```

Bun installs all dependencies across `packages/shared`, `apps/api`, and `apps/web` via workspace linking.

---

## Step 3: Verify Type Safety, Linting & Tests

Run the full verification suite before starting feature work:

```bash
bun run typecheck
bun run lint
bun test
```

All three commands must exit with code `0`.

---

## Step 4: Start the Development Servers

Start the Hono API server (`:8080`) and the Vite + Astryx frontend (`:5173`) in separate terminals from the repository root:

```bash
bun run dev:api
```

```bash
bun run dev:web
```

1. Open `http://localhost:5173` in your browser.
2. On a fresh `./data` directory, Vexel automatically redirects to `/setup` (**First-Run Admin Setup Wizard**).
3. Create your administrator account - the current authenticated drive shell opens with unlimited quota (`-1`). File listing and drive actions are still in progress; see [[Implementation-Roadmap]].

---

## Step 5: Explore the Astryx Design System CLI

Before building or modifying any UI screen in `apps/web`, inspect available Astryx templates, components, and tokens:

```bash
astryx search "file table"
astryx build "cloud drive file manager workspace with sidebar and breadcrumb"
astryx component Button
```

See [[UI-UX-and-Astryx-Design-System]] for mandatory Astryx prop conventions and anti-slop UI standards.
