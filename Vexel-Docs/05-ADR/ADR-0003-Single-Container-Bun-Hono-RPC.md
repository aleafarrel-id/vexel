---
title: "ADR-0003: Single-Container Bun Runtime & Hono RPC"
description: Standardize on Bun >= 1.2 (oven/bun:1-slim), Hono static+API serving, and end-to-end Hono RPC types.
type: adr
status: accepted
date: 2026-11-28
tags:
  - vexel/adr
  - vexel/architecture
aliases:
  - ADR-0003
related:
  - "[[00-Home]]"
  - "[[Monorepo-and-Tech-Stack]]"
  - "[[REST-API-and-RPC-Contract]]"
---

# ADR-0003: Single-Container Bun Runtime (`oven/bun:1-slim`) & Hono RPC

## Status
Accepted (Binding)

## Context
Homelab appliances (CasaOS, ZimaOS, Umbrel) strongly favor single-container apps with minimal RAM overhead and multi-architecture (`linux/amd64` + `linux/arm64`) images. Meanwhile, maintaining separate OpenAPI codegen pipelines slows iteration and risks client-server contract drift.

## Decision
1. **Runtime:** Standardize on **Bun** (`>= 1.2`, currently `1.4.x`) across workspaces, leveraging native C/Zig primitives where available: `bun:sqlite`, `Bun.password` (Argon2id), `Bun.randomUUIDv7()`, `Bun.CryptoHasher` (SHA-256), and `Bun.file().slice()` (zero-copy HTTP Range streaming).
2. **Docker Base Image:** Use **`oven/bun:1-slim` (Debian glibc)** instead of Alpine (`musl`). Alpine `musl` causes frequent `sharp` (`libvips`) native binary crashes and memory allocator fragmentation on `arm64` (Raspberry Pi 4/5).
3. **Single-Container Serving:** In production, Vite compiles `apps/web` to static files served directly by `apps/api` (Hono `serveStatic` + SPA `index.html` fallback for non-`/api` routes) on port `8080`.
4. **End-to-End Hono RPC:** Every Hono route chains method handlers (`const route = new Hono().get(...).post(...)`) and uses `@hono/zod-validator` so `export type AppType = typeof app` provides 100% compile-time RPC inference to `apps/web` via `hc<AppType>`.

## Consequences
- **Target outcomes (not yet verified):** `< 200 MB` container image and `< 250 MB` idle RSS. The single-container topology also avoids a required Nginx sidecar and provides same-origin cookies in production; Hono RPC surfaces API contract type errors in `apps/web`.
- **Trade-off:** Hono routes must use chained method declarations (`new Hono().get(...).post(...)`) rather than imperative standalone statements (`app.get(...); app.post(...)`) so TypeScript preserves full `AppType` route inference.
