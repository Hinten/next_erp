---
title: Overview
description: What this project is, what it isn't, and how it's organized.
---

Delfrance is an **open-source ERP** for business process automation. The Next.js rewrite delivers feature parity with the original Flutter app while shipping as a contributable OSS project.

## Apps

| App | Purpose |
|---|---|
| `apps/web` | Internal ERP UI. Client-first Next.js on Firebase App Hosting. Also serves the public Terms of Use and Privacy Policy as static pages (`app/(legal)/`, no auth). |
| `apps/<channel>` | API-only Next.js for one channel's webhooks and OAuth callbacks (`apps/nfe`, `apps/mercado-livre`, …). App Hosting, one backend each. |
| `apps/functions` | Cloud Functions: triggers, task queues, schedules and callables, including access administration. |
| `apps/docs` | This documentation site (Astro Starlight). |

## Stack

- Next.js 16 App Router, React 19.2, TypeScript 6 strict
- Mantine v9 (in `apps/web` only)
- Turborepo + pnpm workspaces
- Firebase: Firestore, Auth, App Hosting, Cloud Functions
- Vitest + Playwright (against your Firebase project, no emulators)
