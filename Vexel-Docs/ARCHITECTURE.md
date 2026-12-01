---
title: "Vexel: Master Architecture & Technical Specification"
description: Consolidated Single Source of Truth (SSOT) architecture blueprint, data contracts, security invariants, and AI Agent guardrails for Vexel.
type: architecture
quadrant: reference
status: active
updated: 2026-12-01
tags:
  - vexel/ssot
  - vexel/architecture
aliases:
  - Architecture
  - Master Blueprint
  - SSOT
related:
  - "[[00-Home]]"
  - "[[GLOSSARY]]"
  - "[[Implementation-Roadmap]]"
---

# Vexel: Master Architecture & Technical Specification

> [!abstract] Single Source of Truth (SSOT)
> This document is the consolidated master specification for **Vexel** - a lightweight, self-hosted & cloud-ready file workspace designed to deliver a flagship **Microsoft OneDrive / Google Drive** experience powered by the **Astryx Design System** (`@astryxdesign/core`).
>
> **Target Audience:** Software Engineers & Autonomous AI Coding Agents. Every architectural seam, database rule, security invariant, and execution phase linked below is **binding**. Navigate the modular Diátaxis vault starting from [[00-Home]].

> [!note] Target Architecture vs. Current Delivery
> This blueprint describes Vexel's target architecture and binding contracts; it is not a feature-completion checklist. The API is ahead of the frontend: the current web app has setup/authentication pages and a basic drive shell, while file browsing/actions, upload UI, previews, share pages, and admin UI remain in progress. See [[Implementation-Roadmap]] for implementation and verification status.

---

## 1. Executive Summary & Core Seams

Vexel eliminates the compromise between heavy monolithic cloud suites (Nextcloud) and dated utility file browsers (FileBrowser/Alist):

1. **Zero-Config Homelab Default:** Boots from a single `oven/bun:1-slim` container (`< 250 MB` idle RAM on `amd64` & `arm64`) using **SQLite (WAL)** + **Sharded Local Blobs** + **First-Run Admin Setup Wizard**.
2. **Cloud-Native Pluggability:** Switches seamlessly via environment variables to **PostgreSQL** (Supabase / Neon) + **S3-Compatible Object Storage** (Cloudflare R2 / AWS S3 / Supabase Storage / MinIO) with Presigned GET/PUT Direct Transfer (`S3_DIRECT_TRANSFER=true`).
3. **Four Deep Architectural Seams** (see [[GLOSSARY]]):
   - **Database Seam:** `apps/api/src/db/repositories/*.repo.ts` isolating SQLite & PostgreSQL (`db.select()` builders only; see [[ADR-0001-Dual-Dialect-Database-Seam]] & [[Database-Schema-and-Repositories]]).
   - **Storage Seam:** `StorageAdapter` (`LocalDiskAdapter` + `S3CompatibleAdapter`) operating strictly on `ReadableStream` chunks and UUIDv7 managed blobs (see [[ADR-0002-Managed-Blob-Storage-and-Materialized-Path]] & [[Storage-Adapter-Specification]]).
   - **RPC Contract Seam:** Chained Hono routes + `@hono/zod-validator` exporting `AppType` to `hc<AppType>` in `apps/web` (see [[ADR-0003-Single-Container-Bun-Hono-RPC]] & [[REST-API-and-RPC-Contract]]).
   - **UI Design Seam:** Official `@astryxdesign/core` + `@astryxdesign/cli` (`0.7.17` exact pin), with virtualized 60 FPS views and fluid interruptible motion as target UI requirements (see [[ADR-0005-Astryx-Design-System-and-Fluid-UI]] & [[UI-UX-and-Astryx-Design-System]]).

---

## 2. Deep Specification Index

| Domain Area | Binding Reference Document | Related ADRs & Guides |
| :--- | :--- | :--- |
| **Vision & Deployment Matrix** | [[Vision-and-Architecture-Overview]] | [[Deploy-Homelab-CasaOS-ZimaOS]], [[Deploy-Cloud-Postgres-S3]] |
| **Monorepo, Stack & Env Vars** | [[Monorepo-and-Tech-Stack]] | [[Quickstart-Development-Setup]], [[ADR-0003-Single-Container-Bun-Hono-RPC]] |
| **7-Table Schema & Drizzle Rules** | [[Database-Schema-and-Repositories]] | [[ADR-0001-Dual-Dialect-Database-Seam]], [[ADR-0002-Managed-Blob-Storage-and-Materialized-Path]] |
| **Blob Storage & S3 Multipart** | [[Storage-Adapter-Specification]] | [[Deploy-Cloud-Postgres-S3]] |
| **REST Endpoints & Error Codes** | [[REST-API-and-RPC-Contract]] | [[ADR-0003-Single-Container-Bun-Hono-RPC]] |
| **Auth, CSRF, Anti-IDOR & Anti-XSS** | [[Security-and-Access-Control]] | [[ADR-0004-Capability-Share-Links-and-Session-Auth]], [[Security-Audit-and-Verification]] |
| **Astryx UI, State & Virtualization** | [[UI-UX-and-Astryx-Design-System]] | [[ADR-0005-Astryx-Design-System-and-Fluid-UI]] |
| **Sequential Execution Plan** | [[Implementation-Roadmap]] | Phases 0 -> 1 -> 2 -> 3 -> 4 -> 5 |

---

## 3. Ten Non-Negotiable AI Agent Guardrails

1. **Dialect Isolation:** Domain services (`apps/api/src/services/*`) must **never** import `sqlite.ts` or `pg.ts` directly. All queries live in `apps/api/src/db/repositories/*.repo.ts` using Drizzle's explicit `db.select()` builder API (`db.query.*` and `pgEnum` are prohibited).
2. **Dynamic Cookie `Secure` Resolution:** Never hardcode `Secure: true` on cookies. Always compute `Secure` via `resolveCookieSecure()` (`COOKIE_SECURE=auto`) so plain HTTP LAN (`http://192.168.x.x:8080`) on CasaOS works out of the box without breaking HTTPS security in cloud deployments.
3. **Stateful `HttpOnly` Auth + `Origin` Check:** Never store session tokens in `localStorage` or `sessionStorage`. Enforce strict `Origin` header validation on all state-mutating cookie endpoints (`POST`, `PUT`, `PATCH`, `DELETE`).
4. **Mandatory Ownership & `ShareScope` Checks:** Every `/api/nodes/*` query filters by `owner_id = currentUser.id`. Every `/api/s/:token/*` and guest upload endpoint verifies `targetNode.path.startsWith(rootSharedNode.path)` with `deletedAt === null`, blocks guest delete/rename of `rootSharedNode`, and coerces guest `parentId: null` to `rootSharedNode.id`.
5. **Anti-XSS Content Disposition:** Never serve `.html`, `.svg`, `.xml`, or `.js` inline. Only MIME types in `SAFE_INLINE_MIME_TYPES` may use `Content-Disposition: inline`; all others force `attachment` + `X-Content-Type-Options: nosniff` + `Content-Security-Policy: default-src 'none'; sandbox`.
6. **Stream-First Binary Handling:** Never load entire files into memory (`arrayBuffer()` on full blobs is forbidden). Stream via `ReadableStream<Uint8Array>`, `Bun.file().slice()`, and `5 MiB` chunks.
7. **Atomic Quota & Actual S3 Size Verification:** Measure actual stored blob bytes (`HeadObject` on S3 completion) and increment `users.storage_used` via an atomic conditional SQL `UPDATE ... WHERE storage_quota = -1 OR storage_used + :size <= storage_quota`. Delete the blob immediately if the conditional update affects `0` rows.
8. **Official Astryx Design System Discipline:** Scaffold pages with `astryx build` / `astryx template` / `astryx component` using `@astryxdesign/core` (`0.7.17` exact pin). Replace any raw `<div>`/`<span>`, imported `.css`/`@apply`, or hardcoded `#hex`/`px` with Astryx components and tokens.
9. **100% Professional English:** All UI copy, error messages, TypeScript types, JSDoc comments, commit messages, and Obsidian notes must be written in clear, professional English.
10. **Verify Every Change:** Run `bun run typecheck`, `bun run lint`, and `bun test` before considering any module or phase complete.
