# MediTrack — Deployment

Status: **Phase 0, approved.** Covers Supabase, Vercel (web), and EAS (mobile) deployment, environments, and CI/CD intent. Exact commands/versions are pinned during Phase 1 scaffolding; architecture-level decisions here are fixed.

## 1. Topology

```
Developer machine ──git──► GitHub repo (single monorepo)
                              │
        ┌─────────────────────┼──────────────────────────┐
        ▼                     ▼                          ▼
   Supabase projects    Vercel project(s)           EAS (Expo)
   staging + production  web: production+previews   mobile: builds/updates/submit
   (Postgres, Auth,     (apps/web only)              (apps/mobile only)
    Edge Functions)
```

One repo, three deploy targets, each scoped to its workspace via Turborepo/Vercel/EAS configuration. No deploy target needs another target's secrets.

## 2. Environments

| Environment | Supabase                                       | Web                                           | Mobile                                                          |
| ----------- | ---------------------------------------------- | --------------------------------------------- | --------------------------------------------------------------- |
| Local       | `supabase start` (local stack, seed data)      | `pnpm dev` against local Supabase             | Expo dev client against local Supabase (device on LAN/emulator) |
| Staging     | Dedicated Supabase project `meditrack-staging` | Vercel preview deployments / `staging` branch | EAS internal-distribution builds                                |
| Production  | Dedicated Supabase project `meditrack-prod`    | Vercel production                             | App Store / Google Play builds                                  |

Rules: staging and production are **separate Supabase projects** (no shared databases, separate Auth provider credentials, separate Edge Function secrets). Production secrets are never present on developer machines beyond the maintainer's secured access. Environment promotion is by migration + config, never by copying data.

## 3. Supabase deployment

> **Agent/database access:** Supabase MCP + CLI workflow, project scoping, and security rules are defined in [SUPABASE_MCP.md](SUPABASE_MCP.md). As of 2026-12-10 MCP is connected + OAuth-authenticated against the **development** project (`read_only=true`, restricted features; CLI login/link still owner-pending); §3 below remains the deployment source of truth regardless of tooling.

- **Schema as code:** all schema/auth configuration changes via versioned SQL migrations in `supabase/migrations/` (Supabase CLI) + `supabase/config.toml`. Dashboard-only changes are prohibited (they would drift from the repo); emergency dashboard fixes must be back-ported into a migration the same day.
- **Apply order:** CI runs `supabase db lint`, applies migrations to staging, runs the RLS/policy test suite (Phase 1+), then — on approval/promotion — applies the same migration set to production. Migrations are forward-only; rollbacks are new migrations.
- **Seed data:** `supabase/seed.sql` for local/staging only (synthetic users/medications), never run in production.
- **Types:** after each migration, regenerate DB types into `packages/types` (`supabase gen types`) and commit — mobile and web compile against the same generated contract.
- **Edge Functions:** deployed via `supabase functions deploy` per function (`delete-account`, `export-data`); secrets via `supabase secrets set` scoped per project/environment. Functions verify JWTs and enforce owner scoping in code (SECURITY.md §3/§7).
- **Backups/PITR:** enable Supabase automatic backups (point-in-time recovery on production tier); backup/restore drill is a Phase 4 release gate. Deletion/export cascades (SECURITY §7) are the only intended hard-delete paths besides the tombstone purge job.

## 4. Web deployment (Vercel)

- Project root = repo root; Vercel build filtered to `apps/web` (Turborepo-aware builds so unchanged web code reuses cache). Production deploys from the release branch/main per Phase 1 repo conventions; every PR gets a preview deployment.
- Env vars per Vercel environment (Preview/Production): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (public). Server-only secrets (`SUPABASE_SERVICE_ROLE_KEY` for deletion/export/admin server routes, if enabled) are defined without the `NEXT_PUBLIC_` prefix in the server env scope only and are unreachable from client bundles.
- Landing page (`(marketing)`) is static-first/ISR-friendly; `(admin)` (Phase 4) uses server components + route handlers, is `noindex`, and requires server-side `app_role` verification on every request.
- Custom domain + TLS via Vercel; redirects (www→apex) and security headers (HSTS, nosniff, referrer-policy, restrictive CSP allowing only Supabase endpoints) configured in `next.config`/middleware — CSP finalized Phase 3 with the landing page.

## 5. Mobile deployment (EAS / stores)

- **Builds:** EAS Build profiles — `development` (dev client + local/staging Supabase), `preview` (internal distribution, staging), `production` (store builds, production Supabase env values injected at build time as EAS env vars). Application IDs/bundle IDs and provisions are managed by EAS (`eas init`, credentials in EAS secret storage, never in repo).
- **Expo updates (OTA):** enabled only after Phase 1 validation; channels mirror environments (`staging`/`production`); OTA is for JS/assets only — native changes always require a store build. Kill-switch/rollback: publish a reverting update to the channel.
- **Store submission:** EAS Submit (or manual) to App Store Connect / Google Play. Release-gate items (Phase 4): privacy declarations consistent with actual collection (account-tied medication/dose data), permission justifications (notifications, exact alarms), data-safety form, screenshots, support URL, and the medical disclaimer (README) visible in-app/settings.
- **Versioning:** `app.json`/config version + iOS buildNumber/Android versionCode managed via EAS remote versioning if adopted Phase 1; policy fixed at scaffold time and amended here if changed.

### 5.1 Which server a build may use (Phase 10, OPS-03)

`apps/mobile/build-settings.js` runs whenever the app's code is packed (`metro.config.js`): Gradle, EAS and `expo export`. It stops a release build with a message when something is wrong. `eas.json` names the environment and sets `APP_ENV` for every profile.

| `APP_ENV`                                 | Server                                               |
| ----------------------------------------- | ---------------------------------------------------- |
| `production`                              | Only `PRODUCTION_HOST` in `build-settings.js`        |
| `preview`, `development`                  | Any other. `http` only for one on the local network  |
| not set: a local build. Refused on EAS    | As `preview`                                         |

- Missing or placeholder settings stop every release build. A secret or `service_role` key also stops `expo start`.
- **There is no production project yet, so every production build is refused.** After creating it (OPS-01): set `PRODUCTION_HOST`, and set both `EXPO_PUBLIC_SUPABASE_*` values in the EAS `production` environment.
- To try a production build locally: set `APP_ENV=production` and the two values for that command.
- An over-the-air update is packed on the computer that sends it, with that computer's `.env`. The check can't see the channel, so without `APP_ENV=production` a dev build could go to the production channel. Updates have no address in `app.json` yet; settle this with OPS-06 before turning them on.

## 6. CI/CD pipeline (intent; tooling pinned Phase 1)

GitHub Actions (single workflow set, path-filtered per workspace):

1. Install (pnpm frozen lockfile) → `typecheck` → `lint` → unit tests (`domain/` incl. timezone/occurrence suites) → build web (changed only) → security checks (secret scanning, `pnpm audit`).
2. Database: spin local Supabase → apply all migrations from scratch → run migration + RLS isolation tests → (on main) deploy to staging.
3. Promotion to production (Supabase prod migrations, Vercel prod, store build) is a manual/approval-gated step in MVP — no automatic production database changes.
4. Conventional commits + PR-required reviews for `supabase/migrations/` and auth-related changes.

## 7. Configuration reference

| Variable                   | Mobile           | Web client      | Web server      | Supabase functions | Notes                             |
| -------------------------- | ---------------- | --------------- | --------------- | ------------------ | --------------------------------- |
| Supabase URL               | `EXPO_PUBLIC_*`  | `NEXT_PUBLIC_*` | same            | platform-provided  |                                   |
| Supabase anon key          | `EXPO_PUBLIC_*`  | `NEXT_PUBLIC_*` | same            | platform-provided  | Publishable; safe only due to RLS |
| Service-role key           | ✗ forbidden      | ✗ forbidden     | server env only | function secret    | Never in any bundle               |
| Google/Apple OAuth secrets | via Supabase/EAS | via Supabase    | —               | —                  | Provider consoles, not app env    |

Startup validation fails fast on missing required vars (ARCHITECTURE §2/SECURITY §5). `.env.example` (placeholders only) is committed in Phase 1 for every workspace.

## 8. Rollback posture

- **Database:** forward-only migrations; rollbacks are compensating migrations. Destructive migrations (column/table drops) require a prior backup snapshot and a two-step expand/contract across releases.
- **Web:** Vercel instant rollback to previous deployment.
- **Mobile:** OTA revert for JS; store builds roll forward (new build) — hence conservative production promotion and the Phase 1 OTA validation spike.
- **Functions:** redeploy previous version via CLI (versioned deploys retained per Supabase defaults).

## 9. Release gates (Phase 4 checklist, summary)

Migrations applied to staging + RLS tests green · backup/PITR verified · deletion/export tested end-to-end · notification permission matrix tested on physical Android + iOS devices · DST/timezone test suite green · dependency audit clean (or waived in writing) · store privacy/data-safety declarations reviewed · admin routes (if shipped) negative-tested for non-admin access.
