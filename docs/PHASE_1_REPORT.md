# MediTrack — Phase 1 Report

Status: **Phase 1 complete, awaiting approval before Phase 2.** Scope executed per the Phase 1 instruction (monorepo + design system + placeholder screens + spikes). The Phase 0 roadmap's broader Phase 1 (auth, Supabase schema, medication CRUD) was explicitly narrowed by that instruction; those items carry forward to Phase 2 — see DEVELOPMENT_ROADMAP.md.

> Note: `AGENTS.md` did not exist at the repo root when Phase 1 started (only inside the Expo template used for scaffolding; its SDK-58 guidance was followed). A root `AGENTS.md` was created during this phase. Next.js also generated `apps/web/AGENTS.md` automatically on first dev run.

## 1. What was built

### Monorepo (Turborepo + pnpm workspaces)

```
apps/mobile      Expo SDK 58 app (Expo Router, NativeWind, design system, placeholder screens)
apps/web         Next.js 16 App Router landing placeholder (Tailwind v4), Vercel-ready (vercel.json)
packages/types        Shared domain types mirroring DATABASE_SCHEMA.md
packages/validation   Shared Zod schemas (auth forms, onboarding/timezone, medication/schedule shapes)
packages/config       Shared tsconfig presets (base/node/react-native/nextjs) + ESLint flat base
packages/ui-tokens    Colour/typography/spacing/radius/shadow tokens, light + dark
supabase/        migrations/ + seeds/seed.sql + functions/ — placeholders only (no schema in Phase 1)
docs/            Phase 0 docs + this report
```

Root tooling: `turbo.json`, `pnpm-workspace.yaml`, Prettier (`.prettierrc.json`), root `tsconfig.json` project references, `.gitignore`, placeholder-only `.env.example` files per workspace.

### Mobile design system

Premium healthcare direction from `packages/ui-tokens`: clean whites, soft teal (`#227a70` brand) + blue accent, subtle green success, rounded cards, system typography (no webfont download), accessible text contrast in both themes.

Primitives in `apps/mobile/src/components/ui/` (all token-driven, light/dark via `useTheme()` + Zustand preference store): `Text`, `Button`, `Input`, `Card`, `Badge`, `Avatar`, `Modal`, `BottomSheet`, `Toast` (+ provider/hook), `Skeleton`, `EmptyState`, `ErrorState`, `ScreenHeader`, `LoadingIndicator`, `Icon` (single icon entry point over `@expo/vector-icons`).

Screens (placeholders only — no auth calls, no database operations): Splash (`app/index.tsx`, auto-advances), Welcome, Login / Register / Forgot-password (React Hook Form + shared Zod schemas, submit shows an explicit "arrives in Phase 2" toast), Onboarding (device timezone detection + home/device mode explainer, local selection only), and tabs Today / Medications / Schedule / History / Settings with clearly-labelled sample data. Settings also hosts the SQLite + notification spike runners and the theme switcher. Tabs/Today interactions mutate local state only and are labelled "UI preview".

Wiring present but inert: TanStack Query provider, SecureStore-backed Supabase client factory (returns `null` until env configured; no auth calls), redacting logger, `date-fns-tz` helpers, SQLite/notification spike modules.

### Web

Next.js App Router + TypeScript + Tailwind v4 landing placeholder (hero, feature cards, disabled store buttons, disclaimer footer). Supabase browser/server client separation (`src/lib/supabase/client.ts` / `server.ts`, anon key only; no service-role client in Phase 1), Zod env validation (`src/lib/env.ts`), shared `@meditrack/*` packages transpiled via `next.config.ts`, `vercel.json` (root `pnpm install --frozen-lockfile`, filtered build). No admin dashboard.

## 2. Dependency versions (pinned ranges; exact resolution in `pnpm-lock.yaml`)

Toolchain: Node 26.13.1 (local), pnpm 11.24.0, Turborepo 2.11.14, TypeScript 5.9.3 (workspaces) / ~6.0.3 (mobile, per Expo template), ESLint 9.39.5 (root/packages/mobile) and 10.x (web, per Next template), Prettier 3.10.2.

Mobile (`expo install`-resolved for SDK 58): `expo ~58.1.2`, `expo-router ~58.0.35`, `react 19.3.0`, `react-native 0.88.2`, `expo-sqlite ~58.0.18`, `expo-notifications ~58.1.11`, `expo-secure-store ~58.0.4`, `expo-updates ~58.0.23`, `expo-font ~58.0.12`, `expo-constants/linkinking/status-bar ~58.0.x`, `react-native-css-interop ^0.2.7` (direct dep — see Spike A), `nativewind ^4.2.7` + `tailwindcss ^3.4.19`, `@tanstack/react-query ^5.108.7`, `zustand ^5.1.0`, `react-hook-form ^7.93.0`, `@hookform/resolvers ^7.0.12`, `date-fns ^4.4.0`, `date-fns-tz ^3.2.0`, `@supabase/supabase-js ^2.120.0`, `@expo/vector-icons ^15.1.1`, screens/safe-area/gesture-handler/reanimated/worklets per `expo install`.

Web: `next 16.5.1`, `react/react-dom 19.3.1`, `tailwindcss ^4.3.3` + `@tailwindcss/postcss`, `@supabase/supabase-js ^2.110.7`, `zod ^3.25.76`, `eslint-config-next 16.5.1`.

Shared: `zod ^3.25.76` (`@meditrack/validation`), `typescript-eslint ^8.75.0` (`@meditrack/config` ESLint TS parser).

Note the deliberate split: mobile Tailwind is **v3** (NativeWind v4 requirement) while web Tailwind is **v4** — different apps, different majors, shared hex tokens.

## 3. Technical spikes — what was actually tested

### A. NativeWind × Expo SDK 58 — ✅ PASS (bundle level)

- Configured per NativeWind v4 for Expo: `babel-preset-expo` with `jsxImportSource: 'nativewind'` + `nativewind/babel` (+ Reanimated plugin last), `withNativeWind` in Metro, `tailwind.config.js`, `src/global.css`.
- **First `expo export` failed**: Metro could not resolve `react-native-css-interop/jsx-runtime` under pnpm's strict (non-hoisted) layout. Fixed by adding `react-native-css-interop` as a **direct** mobile dependency — an important monorepo lesson recorded in AGENTS.md.
- `npx expo-doctor` also caught an invalid top-level `splash` key in `app.json` (SDK 58 schema) and a missing `expo-font` peer for `@expo/vector-icons`; both fixed (`splash` block removed — the in-app Splash screen is unaffected; `expo-font` installed via `expo install`).
- **Verified**: `npx expo-doctor` → 20/20 checks passed. `npx expo export --platform ios` → success (5.4 MB Hermes bundle), run twice (before/after adding real `className` usage in splash/welcome). Metro dev server also served HTTP 200.
- **Not verified**: on-device rendering (no emulator/physical device in this environment). Styling today is primarily token `StyleSheet` from `@meditrack/ui-tokens` with NativeWind `className` used for layout utilities — the toolchain is proven, visual QA needs a device (Phase 2 dev build).

### B. expo-sqlite persistence/transactions — ⚠️ PARTIAL

- **Verified off-device (SQL semantics)**: `apps/mobile/scripts/spikes/verify-sqlite.mjs` runs the _exact_ DDL/transaction pattern from `src/data/sqlite-spike.ts` against Node's built-in SQLite — WAL-compatible DDL, commit persists, thrown transaction rolls back, `INSERT OR REPLACE` retry is idempotent, `UNIQUE(user_id, occurrence_id)` rejects duplicates. All checks passed.
- **API verified against SDK 58 docs**: `openDatabaseAsync`, `execAsync` (WAL + `PRAGMA foreign_keys = ON`), prepared statements with `finalizeAsync`, `withTransactionAsync` (note the documented caveat: queries issued concurrently outside the callback also join the transaction; `withExclusiveTransactionAsync` exists for isolation), `getFirstAsync`, `closeAsync`.
- **Not verified**: the expo-sqlite _native binding_ on a device (needs a development build; no device/emulator here). The spike harness is wired to Settings → "Run SQLite spike" for first-run verification on hardware. Web SQLite (WASM + COOP/COEP headers) is configured in `metro.config.js` per SDK 58 docs but not exercised.

### C. Expo Notifications capabilities/limitations — ⚠️ PARTIAL

- **Verified**: SDK 58 docs reviewed; `src/data/notifications-spike.ts` compiles/lints against installed types (handler, Android channel `medication-reminders`, permission + exact-alarm reads). It caught one real SDK change: `AndroidImportance` is a **named export** in SDK 58, not `Notifications.AndroidImportance` as older examples show — the spike module uses the named import.
- **Documented limits carried into Phase 2 design**: iOS ≤64 pending requests; Android 12+ exact alarms need `SCHEDULE_EXACT_ALARM` (declared in `app.json`), Android 14+ denies by default for new installs, `getExactAlarmPermissionsAsync`/`requestExactAlarmPermissionsAsync` handle the flow, inexact fallback otherwise; remote notifications disabled in the config plugin (`enableRemoteNotifications: false`) since MVP is local-only; push needs a dev build (unavailable in Expo Go on Android from SDK 53).
- **Not verified**: actual scheduling/delivery on a device (Phase 1 forbids implementing reminder scheduling; no device here anyway). Phase 2 gate includes physical-device notification tests.

### D. Expo Updates compatibility — ⚠️ PARTIAL (config only)

- Installed `expo-updates ~58.0.23`; `app.json` sets `updates.enabled`, `checkAutomatically: ON_ERROR_RECOVERY`, `fallbackToCacheTimeout: 0`, `runtimeVersion.policy: appVersion`; `eas.json` defines development/preview/production channels. `expo-doctor` passes with this config.
- **Not verified end-to-end**: OTA publish/check requires an EAS project (`eas init`, Expo account) which was **not** created in Phase 1 (no account credentials available/assumed). Treat OTA as unproven until Phase 2 sets up EAS and publishes a test update to a dev build.

### E. UUIDv5 namespace for scheduled occurrences — ✅ PASS (fully verified)

- Namespace = UUIDv5(RFC 4122 DNS namespace, `"meditrack.app/occurrence/v1"`) = **`14166b44-1bc0-5e7e-962b-283b32e1a30d`**, recorded in `src/domain/occurrence-id.ts`.
- `apps/mobile/scripts/spikes/verify-occurrence-id.mjs` transpiles the actual TS module and checks: RFC 4122 known-answer (`uuid5(DNS, "python.org") = 886313e1-…`), FIPS SHA-1 vector, namespace derivation, canonical tuple formatting, and equality with an independent Node `crypto` SHA-1 UUIDv5 implementation. **All checks passed** (deterministic example: `5706d720-1120-5c00-80ec-066dbd29b156` for the script's fixture tuple).
- Caught and fixed during development: SHA-1 must hash raw bytes (an initial string-based draft would corrupt bytes ≥ 0x80).

## 4. Checks run (all in this environment)

| Check                                                          | Result                                 |
| -------------------------------------------------------------- | -------------------------------------- |
| `pnpm install` (pnpm workspaces, lockfile committed)           | ✅                                     |
| `pnpm exec turbo run typecheck lint --force`                   | ✅ 13/13 tasks (packages, mobile, web) |
| Spike scripts: `verify-occurrence-id.mjs`, `verify-sqlite.mjs` | ✅ all assertions pass                 |
| `npx expo-doctor` (apps/mobile)                                | ✅ 20/20                               |
| `npx expo export --platform ios` (NativeWind/Metro bundle)     | ✅ 5.4 MB Hermes bundle (×2)           |
| Web dev server (`next dev`, port 3100)                         | ✅ HTTP 200, MediTrack landing served  |
| Metro dev server (`expo start`, port 8101)                     | ✅ HTTP 200                            |
| Web production build (`next build`)                            | ✅ static landing prerendered          |
| Prettier format                                                | ✅ applied repo-wide                   |

Known cosmetic issue: Turbo warns "no output files found" for the shared packages' `build` tasks (they are `tsc --noEmit` checks consuming TS sources directly). Harmless; can be silenced by adjusting `turbo.json` outputs per package in a later cleanup.

## 5. Exact run commands

Prereqs: Node ≥ 20, pnpm 9+ (`corepack enable` or install pnpm). From repo root:

```bash
pnpm install

# Mobile (Metro dev server; scan QR with Expo Go for JS-only preview,
# or a development build for native modules — see note below)
pnpm --filter @meditrack/mobile dev
#   equivalently: pnpm dev:mobile

# Web landing (http://localhost:3000)
pnpm --filter @meditrack/web dev
#   equivalently: pnpm dev:web

# Quality gates
pnpm typecheck
pnpm lint
pnpm --filter @meditrack/mobile exec npx expo-doctor
pnpm --filter @meditrack/web build
```

Native modules (SQLite, notifications, SecureStore) require a **development build**, not Expo Go: `pnpm --filter @meditrack/mobile exec eas build --profile development` (needs Expo account + `eas init`) or `npx expo run:android` / `run:ios` with local toolchains. This environment has neither an Expo account nor Android/iOS toolchains configured, so on-device verification is pending — see §6.

Environment: copy `apps/mobile/.env.example` → `apps/mobile/.env` and `apps/web/.env.example` → `apps/web/.env.local` when Supabase wiring lands (Phase 2). Phase 1 runs fully without them (placeholder mode).

## 6. Unresolved issues / carried risks

1. **No on-device verification yet** (Spikes A/B/C/D runtime parts): first development-build run must confirm NativeWind rendering, SQLite spike (Settings button), notification capability probe, and icon/font rendering on Android + iOS hardware.
2. **EAS project not created** — OTA updates (Spike D) and store builds unverified; `eas init` + Expo account needed in Phase 2.
3. **Supabase not provisioned** (by Phase 1 scope): no staging project, no migrations, no generated DB types. Env validation currently reports "not configured" instead of failing fast (placeholder mode); fail-fast becomes mandatory when auth/data wiring lands in Phase 2 — flagged in `apps/mobile/src/lib/env.ts`.
4. **Auth provider setup deferred**: Google/Apple OAuth console config, Apple capability, password policy (≥12 chars per SECURITY.md recommendation vs the Phase 1 form placeholder of 8) — Phase 2.
5. **Turbo outputs warning** for check-only package builds (cosmetic; §4).
6. **Dual Tailwind majors** (mobile v3 via NativeWind, web v4) — intentional but must be remembered when sharing classes; shared truth is `packages/ui-tokens` hexes.
7. **`next.config.ts` experimental flag** (`optimizePackageImports`) triggers a Next.js caution banner; harmless, revisit at Phase 3 landing work.

## 7. Explicitly not implemented (per Phase 1 restrictions)

Real authentication, Supabase schema/migrations, medication CRUD, reminder scheduling logic, dose tracking, history/adherence logic, admin dashboard. Placeholder sample data in tabs is local component state only and is labelled as such in the UI.
