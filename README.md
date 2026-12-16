# MediTrack

A production-ready, cross-platform medicine reminder application for Android, iOS, and the web.

MediTrack helps a single user record their medications, follow recurring dose schedules, receive local reminders (including offline), and review their medication history, calendar, and adherence. Medication data is private to its owner and protected by PostgreSQL Row Level Security (RLS).

> **Phase status:** Phase 5 (local reminders) is code complete with device testing unfinished — see [docs/PHASE_5_REPORT.md](docs/PHASE_5_REPORT.md). Phase 4 (medication scheduling) is implemented on mobile and accepted; its database migration is applied to the dev project — see [docs/PHASE_4_REPORT.md](docs/PHASE_4_REPORT.md). Phase 3 (medicine management) is accepted. Phase 2 device tests that need a mailbox, Google or Apple remain owner steps ([docs/MANUAL_VERIFICATION.md](docs/MANUAL_VERIFICATION.md)).

## Platforms

| Surface                                     | Technology                                                                | Deployment                   |
| ------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------- |
| Android + iOS app                           | React Native, Expo, TypeScript, Expo Router, NativeWind                   | EAS Build / store submission |
| Web landing page + optional admin dashboard | Next.js (App Router)                                                      | Vercel                       |
| Backend                                     | Supabase (PostgreSQL, Authentication, Row Level Security, Edge Functions) | Supabase Cloud               |

## MVP scope

In scope: authentication (email/password, Google, Apple, anonymous guest with account linking), medication management, recurring schedules, local-first notifications, taken/skipped tracking, offline support with synchronization, medication history, calendar, adherence reporting, and settings.

Out of scope for MVP: caregiver/dependent sharing, AI features, pharmacy integrations, drug-interaction checking, and server push notifications. The architecture reserves extension points for these without building them.

## Repository layout

```
apps/
  mobile/            Expo application (Android, iOS) — design system + placeholder screens (Phase 1)
  web/               Next.js landing placeholder (admin dashboard in a later phase)
packages/
  types/             Shared TypeScript domain types
  validation/        Shared Zod schemas
  config/            Shared tsconfig / ESLint / tooling config
  ui-tokens/         Design tokens (colour, typography, spacing, radius, shadows; light + dark)
supabase/
  migrations/        PostgreSQL migrations (source of truth for schema; lands Phase 2)
  seeds/             Local/staging seed fixtures
  functions/         Edge Functions (account deletion, data export; later phase)
docs/                Architecture, schema, roadmap, security, deployment, phase reports
AGENTS.md            Agent/contributor rules for this repo
```

This is a **Turborepo monorepo** using pnpm workspaces. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Documentation

| Document                                                   | Contents                                                                                      |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)               | System design, layering, state management, offline sync, notifications, navigation, decisions |
| [docs/DATABASE_SCHEMA.md](docs/DATABASE_SCHEMA.md)         | Tables, fields, relationships, indexes, constraints, RLS policies                             |
| [docs/FEATURES.md](docs/FEATURES.md)                       | MVP feature list with acceptance criteria, explicitly deferred features                       |
| [docs/DEVELOPMENT_ROADMAP.md](docs/DEVELOPMENT_ROADMAP.md) | Phased delivery plan from scaffolding to store release                                        |
| [docs/SECURITY.md](docs/SECURITY.md)                       | Threat model, auth, RLS, secrets, logging, account deletion/export                            |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)                   | Supabase, Vercel, and EAS deployment; environments; CI/CD                                     |
| [docs/SUPABASE_MCP.md](docs/SUPABASE_MCP.md)               | Supabase MCP setup/status, CLI usage, env vars, migration workflow, MCP security rules        |
| [docs/MANUAL_VERIFICATION.md](docs/MANUAL_VERIFICATION.md) | Owner-run Phase 2 verification guide: Dashboard setup, dev build, tests T1–T15                |
| [docs/PHASE_1_REPORT.md](docs/PHASE_1_REPORT.md)           | Phase 1 deliverables, pinned versions, spike results, unresolved issues                       |
| [docs/PHASE_3_REPORT.md](docs/PHASE_3_REPORT.md) | Phase 3 medicine management: schema, security, tests, limitations, manual checks |
| [docs/PHASE_3_FINAL_AUDIT.md](docs/PHASE_3_FINAL_AUDIT.md) | Phase 3 audit, acceptance and accepted known issues |
| [docs/PHASE_4_REPORT.md](docs/PHASE_4_REPORT.md) | Phase 4 scheduling: engine, schema, tests, limitations, manual checks |
| [docs/PHASE_4_FINAL_AUDIT.md](docs/PHASE_4_FINAL_AUDIT.md) | Phase 4 audit and accepted issues |
| [docs/PHASE_5_REPORT.md](docs/PHASE_5_REPORT.md) | Phase 5 reminders: design, tests, device test plan |

## Environment variables

No credentials are ever committed or hardcoded. The application reads configuration from environment variables; anon (publishable) keys are safe to ship **only because RLS enforces access**. The `service_role` key must never exist in mobile or web client code — see [docs/SECURITY.md](docs/SECURITY.md).

Mobile (Expo — prefixed `EXPO_PUBLIC_` so they are inlined at build time):

```
EXPO_PUBLIC_SUPABASE_URL=
EXPO_PUBLIC_SUPABASE_ANON_KEY=
```

Web (Next.js):

```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
# Server-only (Vercel secrets, never NEXT_PUBLIC_):
SUPABASE_SERVICE_ROLE_KEY=
```

Supabase CLI / Edge Functions use `supabase/.env` locally (git-ignored). A placeholder-only `.env.example` ships with the Phase 1 scaffold.

## Local development

Prerequisites: Node ≥ 20, pnpm ≥ 9.

```bash
pnpm install

# Mobile — Metro dev server (scan the QR code; a development build is
# required for native modules such as SQLite/notifications/SecureStore)
pnpm --filter @meditrack/mobile dev

# Web landing (http://localhost:3000)
pnpm --filter @meditrack/web dev

# Quality gates
pnpm typecheck
pnpm lint
pnpm test
pnpm test:db   # RLS/constraint tests in a throwaway Postgres container (needs Docker)
pnpm --filter @meditrack/mobile exec npx expo-doctor
pnpm --filter @meditrack/web build

# Phase 1 spike verifications (Node, from apps/mobile)
node scripts/spikes/verify-occurrence-id.mjs
node scripts/spikes/verify-sqlite.mjs
```

Env files: copy `apps/mobile/.env.example` → `apps/mobile/.env` and
`apps/web/.env.example` → `apps/web/.env.local` when Supabase wiring lands.
The Phase 1 placeholder UI runs without them.

## Core architectural principles

1. **TypeScript everywhere**, strict mode, no implicit `any` in domain code.
2. **Clean layering:** screens → feature hooks → repositories → (Supabase | local SQLite). Pure domain logic has no React Native or Supabase imports.
3. **Local-first reminders:** dose notifications are scheduled on-device and fire offline; the server is never in the critical path of a reminder.
4. **Owner-private data:** every user-owned row carries `user_id`; RLS enforces `auth.uid() = user_id` on every table.
5. **Idempotent offline sync:** stable, deterministic `occurrence_id`s and a client outbox prevent duplicate dose records; dose-status changes use optimistic concurrency — never blind last-write-wins.
6. **Wall-clock schedules:** dose times are stored as local wall-clock times with an IANA timezone, so schedules survive travel and DST predictably (two user-selectable modes: follow home timezone, or follow current device timezone).
7. **No medical advice:** MediTrack is a reminder/tracking tool. It makes no dosage or interaction recommendations.

## Medical disclaimer

MediTrack reminds users of schedules _they_ entered. It is not a medical device and does not provide medical advice. Always follow the instructions of your clinician and pharmacist.
