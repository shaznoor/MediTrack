# MediTrack — Agent Guide

Read `docs/ARCHITECTURE.md` and `docs/DEVELOPMENT_ROADMAP.md` before changing code. Phase gates are sequential: do not implement a later phase's functionality without explicit approval.

## Hard rules

- **Phase scope:** Phase 1 = monorepo + design system + placeholder screens only. No real auth, no Supabase schema, no medication CRUD, no reminder scheduling, no dose tracking until their phases.
- **Layering:** `app/` routes are thin → `src/features/`/`src/components/` → hooks → repositories in `src/data/` → Supabase/SQLite. `src/domain/` is pure TypeScript (no RN/Expo/Supabase imports).
- **Expo SDK 58:** APIs change per SDK. Check the installed `expo` version in `apps/mobile/package.json` and the versioned docs at expo.dev/versions/v58.0.0 before using Expo APIs. Use `npx expo install` for Expo packages (SDK-compatible versions), never guess versions.
- **pnpm monorepo:** root `pnpm install`; workspace packages are `@meditrack/*`. Mobile under pnpm needs direct deps for anything Metro resolves (e.g. `react-native-css-interop`) — transitive resolution does not work.
- **No secrets:** env vars only (`.env.example` placeholders). `service_role` key never in client code/bundles. Never log medication names, doses, statuses, emails, or tokens (see `apps/mobile/src/lib/logger.ts`).
- **Supabase access:** migrations in `supabase/migrations/` are the only source of truth — no undocumented MCP/Dashboard schema changes. MCP defaults to the dev project, read-only (`docs/SUPABASE_MCP.md`); destructive/production actions need explicit owner approval first.
- **Identifiers:** dose occurrence identity is the deterministic `occurrence_id` (UUIDv5, `src/domain/occurrence-id.ts`) — never `scheduled_at`.

## Commands

```bash
pnpm install
pnpm typecheck     # turbo: all workspaces
pnpm lint          # turbo: all workspaces
pnpm --filter @meditrack/mobile dev    # Expo Metro (dev-client build recommended)
pnpm --filter @meditrack/web dev       # Next.js (http://localhost:3000)
```

Mobile spike (Node-verified): `node scripts/spikes/verify-occurrence-id.mjs` (run from `apps/mobile`). Sync tests with real requests: `pnpm --filter @meditrack/mobile test:sync` (needs Docker).

## Quality gates (must pass before declaring done)

`pnpm typecheck`, `pnpm lint`, mobile `npx expo-doctor`, web `pnpm --filter @meditrack/web build`. No claim of a spike passing without having run it.
