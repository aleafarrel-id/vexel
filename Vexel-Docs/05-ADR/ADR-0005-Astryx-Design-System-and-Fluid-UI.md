---
title: "ADR-0005: Official Astryx Design System & Anti-Slop Fluid UI"
description: Build Vexel's web interface strictly with official @astryxdesign/core & @astryxdesign/cli, paired with Apple fluid motion and anti-slop laws.
type: adr
status: accepted
date: 2026-11-28
tags:
  - vexel/adr
  - vexel/ui
aliases:
  - ADR-0005
related:
  - "[[00-Home]]"
  - "[[UI-UX-and-Astryx-Design-System]]"
---

# ADR-0005: Official Astryx Design System (`@astryxdesign/core`) & Anti-Slop Craft

## Status
Accepted (Binding - Supersedes custom `packages/astryx-ui` scratch build)

## Context
The initial draft specification envisioned hand-coding a custom `packages/astryx-ui` component library from scratch. Investigation confirmed that **Astryx** (`@astryxdesign/core` + `@astryxdesign/cli`) is an official, version-locked UI library and CLI engine installed in the environment, with its own template scaffolding, component contracts, and strict token discipline. Hand-rolling raw HTML/Tailwind components violates Astryx's design contract and produces inconsistent "AI-slop" interfaces.

## Decision
1. **Official Astryx Packages:** `apps/web` installs `@astryxdesign/core` and `@astryxdesign/cli` pinned to the exact same version (no `^` or `~`), initialized via `astryx init`.
2. **Template-First Workflow:** Every screen in `apps/web` starts via `astryx build "<page intent>"` -> `astryx template <name> <path>` -> `astryx component <Name>`.
3. **Zero Raw Markup / Zero Hardcoded Values:** Before completing any UI file, replace raw `<div>`/`<span>`, imported `.css`/`@apply`, or hardcoded `#hex`/`px` with Astryx components and design tokens. Respect Astryx prop conventions (`label` prop on buttons/badges/tabs/tokens; `is*`/`has*` booleans; `value` + `onChange` inputs).
4. **Anti-Slop & Fluid Motion Standards:**
   - **Single locked accent hue**, **single grey family**, **locked corner-radius scale**, **zero emoji in UI chrome** (SVG icons only), and **complete state cycles** (skeletons matching layout geometry, actionable empty states, inline field errors).
   - **Interruptible physics & compositor-only motion:** Animate `transform` and `opacity` only; respond on `pointerdown` (`< 150ms`); honor `prefers-reduced-motion`, `prefers-reduced-transparency`, and `prefers-contrast`.
   - **Professional English Copy:** All UI labels, empty states, dialogs, toasts, and accessibility `aria-label` attributes are written in clear, active-voice Chicago Title Case / Sentence case English.

## Consequences
- **Positive:** Cohesive, unmistakable enterprise workspace aesthetic; faster screen scaffolding; strict accessibility and dark/light theme parity out of the box.
- **Trade-off:** Any custom Vexel workspace interactions (virtualized file canvas, marquee lasso, floating upload queue) must compose Astryx primitives and tokens rather than inventing ad-hoc CSS stylesheets.
