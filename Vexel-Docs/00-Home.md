---
title: Vexel Documentation Hub
description: Single Source of Truth (SSOT) Map of Content for Engineers and AI Coding Agents building Vexel.
type: moc
status: active
updated: 2026-12-24
tags:
  - vexel/moc
  - vexel/ssot
aliases:
  - Home
  - Index
  - Vexel Docs
---

# Vexel Knowledge Vault & AI Agent SSOT

> [!abstract] Single Source of Truth (SSOT)
> Welcome to the official architectural and engineering vault for **Vexel** - a lightweight, self-hosted & cloud-ready file workspace combining homelab simplicity (**SQLite WAL + Sharded Local Disk**) with cloud scalability (**PostgreSQL + S3/R2 Direct Transfer**) and a flagship desktop-class interface powered by the **Astryx Design System**.
>
> All documentation in this vault is authored in **English**, structured according to the **Diátaxis Framework**, and optimized for both human engineers and autonomous AI Coding Agents.

---

## Architecture Map

```mermaid
flowchart TD
    Home["00-Home (MOC)"] --> Arch["ARCHITECTURE (Master Blueprint)"]
    Home --> Glossary["GLOSSARY (Ubiquitous Language)"]
    Home --> Tut["01-Tutorials"]
    Home --> HowTo["02-How-To-Guides"]
    Home --> Ref["03-Reference"]
    Home --> Exp["04-Explanation"]
    Home --> ADR["05-ADR"]
    Home --> Plans["06-Improvement-Plans"]

    Tut --> T1["Quickstart-Development-Setup"]
    HowTo --> H1["Deploy-Homelab-CasaOS-ZimaOS"]
    HowTo --> H2["Deploy-Cloud-Postgres-S3"]
    HowTo --> H3["Backup-and-Restore"]
    HowTo --> H4["Security-Audit-and-Verification"]

    Ref --> R1["Monorepo-and-Tech-Stack"]
    Ref --> R2["Database-Schema-and-Repositories"]
    Ref --> R3["Storage-Adapter-Specification"]
    Ref --> R4["REST-API-and-RPC-Contract"]
    Ref --> R5["Security-and-Access-Control"]
    Ref --> R6["UI-UX-and-Astryx-Design-System"]
    Ref --> R7["Mobile-and-Portrait-UI-UX"]
    Ref --> R8["Archive-Preview-Specification"]

    Exp --> E1["Vision-and-Architecture-Overview"]
    Exp --> E2["Implementation-Roadmap"]
    Exp --> E3["Security-Audit-Report"]

    ADR --> A1["ADR-0001-Dual-Dialect-Database-Seam"]
    ADR --> A2["ADR-0002-Managed-Blob-Storage-and-Materialized-Path"]
    ADR --> A3["ADR-0003-Single-Container-Bun-Hono-RPC"]
    ADR --> A4["ADR-0004-Capability-Share-Links-and-Session-Auth"]
    ADR --> A5["ADR-0005-Astryx-Design-System-and-Fluid-UI"]
    ADR --> A6["ADR-0006-Stateless-Archive-Preview-and-Streaming-Extraction"]

    Plans --> P0["06-Improvement-Plans/README (Audit Plans)"]

    class Arch,Glossary,T1,H1,H2,H3,H4,R1,R2,R3,R4,R5,R6,R7,R8,E1,E2,E3,A1,A2,A3,A4,A5,A6,P0 internal-link;
```

---

## Navigation by Diátaxis Quadrant

### Master Entry Points
- [[ARCHITECTURE|Master Architecture Specification]] - Complete consolidated blueprint and non-negotiable engineering guardrails.
- [[GLOSSARY|Domain Glossary & Module Seams]] - Canonical terminology (`Node`, `Materialized Path`, `StorageKey`, `ShareScope`, `UploadSession`, deep module seams).

### 1. Tutorials *(Learning-Oriented)*
Practical step-by-step lessons to get a developer or AI agent productive from a clean checkout.
- [[Quickstart-Development-Setup|Quickstart: Local Development & Verification Setup]]

### 2. How-To Guides *(Problem-Oriented)*
Actionable recipes for deployment targets and security verification workflows.
- [[Deploy-Homelab-CasaOS-ZimaOS|How to Deploy on CasaOS, ZimaOS, and Homelab LAN]]
- [[Deploy-Cloud-Postgres-S3|How to Deploy on Cloud SaaS with PostgreSQL & S3/R2]]
- [[Backup-and-Restore|How to Back Up and Restore Vexel (Homelab & Cloud)]]
- [[Security-Audit-and-Verification|How to Run Security, IDOR, and Quota Verification]]

### 3. Reference *(Information-Oriented - Binding Contracts)*
Exact schemas, interfaces, API endpoints, security rules, and UI design tokens.
- [[Monorepo-and-Tech-Stack|Monorepo Structure, Tech Stack & Environment Variables]]
- [[Database-Schema-and-Repositories|Database Schema, Cross-DB Rules & Drizzle Patterns]]
- [[Storage-Adapter-Specification|Storage Adapter Interface, Sharding & Presigned Transfers]]
- [[REST-API-and-RPC-Contract|REST API Endpoints, Error Codes & Hono RPC Contract]]
- [[Security-and-Access-Control|Security Controls: Auth, CSRF, Anti-IDOR, Anti-XSS & Atomic Quotas]]
- [[UI-UX-and-Astryx-Design-System|UI/UX Specification, Astryx Workflow & Fluid Motion Standards]]
- [[Mobile-and-Portrait-UI-UX|Mobile & Portrait Tablet UI/UX Specification (Touch, Breakpoints & Gestures)]]
- [[Archive-Preview-Specification|Archive Preview & Single-File Streaming Specification]]

### 4. Explanation *(Understanding-Oriented)*
Architectural rationale, trade-offs, security assessments, and phased execution strategy.
- [[Vision-and-Architecture-Overview|Product Vision, Core Principles & Deep Module Design]]
- [[Implementation-Roadmap|Phased Implementation Roadmap & Acceptance Gates]]
- [[Security-Audit-Report|Full-Stack Security Audit Report (Backend, Frontend & Infrastructure)]]

### 5. Architecture Decision Records *(Immutable Decisions)*
Settled decisions that engineers and AI agents must **not** re-litigate without an explicit superseding ADR.
- [[ADR-0001-Dual-Dialect-Database-Seam|ADR-0001: Dual-Dialect SQLite WAL & PostgreSQL Behind Repository Seam]]
- [[ADR-0002-Managed-Blob-Storage-and-Materialized-Path|ADR-0002: Managed Sharded Blob Storage & Materialized Path Hierarchy]]
- [[ADR-0003-Single-Container-Bun-Hono-RPC|ADR-0003: Single-Container Bun Runtime (`oven/bun:1-slim`) & Hono RPC]]
- [[ADR-0004-Capability-Share-Links-and-Session-Auth|ADR-0004: Stateful HttpOnly Session Cookies & Ancestry-Scoped Capability Shares]]
- [[ADR-0005-Astryx-Design-System-and-Fluid-UI|ADR-0005: Official Astryx Design System (`@astryxdesign/core`) & Anti-Slop Craft]]
- [[ADR-0006-Stateless-Archive-Preview-and-Streaming-Extraction|ADR-0006: Stateless Archive Preview & Single-File Streaming Extraction]]

### 6. Improvement Plans *(Phased Audit Execution Backlog)*
Self-contained, verification-gated handoff plans produced from full-codebase audits.
- [[06-Improvement-Plans/README|Improvement Plans Index (001–022)]] - Execution order, dependency graph, closure proof & regression gates, and rejected/settled findings.

---

## AI Coding Agent Protocol

> [!important] Mandatory Reading Before Writing Code
> 1. Read root `AGENTS.md` in the repository root for active workspace commands and skill triggers.
> 2. Check [[GLOSSARY]] and `05-ADR/` before introducing any new abstraction, table, or dependency.
> 3. Follow [[Implementation-Roadmap]] strictly phase-by-phase - never advance past a phase until `bun run typecheck`, `bun run lint`, and `bun test` pass with zero errors.
> 4. All user-facing UI copy, code identifiers, comments, commit messages, and vault documentation **must be written in professional English**.
