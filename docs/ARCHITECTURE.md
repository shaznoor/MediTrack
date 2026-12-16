# MediTrack — Architecture

Status: **Phase 0, approved.** This document is the normative architecture for all subsequent phases. Decisions recorded here are maintained consistently; changes require amending this document first.

## 1. System overview

```
┌──────────────────────────── Mobile (Expo / RN) ────────────────────────────┐
│  Expo Router screens (thin)                                                │
│  features/*  hooks ──► repositories ──► TanStack Query cache               │
│                        │                 │                                 │
│                        ▼                 ▼                                 │
│                   domain/ (pure)    data/  Supabase client | SQLite mirror │
│                        │                          │            + outbox     │
│                        ▼                          ▼                         │
│              schedule expansion        local notification scheduler         │
└───────────────────────────────┬────────────────────────────────────────────┘
                                │ HTTPS (PostgREST / Auth / Realtime not required for MVP)
┌───────────────────────────────▼────────────────────────────────────────────┐
│  Supabase: PostgreSQL + RLS · Auth · Edge Functions (deletion/export)      │
└────────────────────────────────────────────────────────────────────────────┘
┌─────────────────────────────── Web (Next.js / Vercel) ─────────────────────┐
│  (marketing) landing · (admin) role-gated dashboard (server components)    │
└────────────────────────────────────────────────────────────────────────────┘
```

## 2. Technology decisions (approved)

| Area            | Decision                                                                     | Notes                                                                                                                                                                                         |
| --------------- | ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Monorepo        | Turborepo + pnpm workspaces                                                  | `apps/mobile`, `apps/web`, `packages/*`, `supabase/`                                                                                                                                          |
| Mobile          | React Native + Expo (pinned SDK per phase) + Expo Router + TypeScript strict | Dev-client builds (not Expo Go): local notifications + SQLite need native modules                                                                                                             |
| Styling         | NativeWind (Tailwind)                                                        | **Fallback:** token-based `StyleSheet` from `packages/config` design tokens if NativeWind compatibility issues arise in the Phase 1 spike; tokens are defined first so fallback is mechanical |
| Web             | Next.js App Router on Vercel                                                 | Landing + optional admin in one app, separate route groups                                                                                                                                    |
| Backend         | Supabase PostgreSQL, Auth, RLS; Edge Functions only where justified          | No custom server in MVP                                                                                                                                                                       |
| Server state    | TanStack Query                                                               | Fetching, caching, invalidation, mutation lifecycle                                                                                                                                           |
| Client/UI state | Zustand                                                                      | Session/UI preferences only — never a second source of truth for server data                                                                                                                  |
| Forms           | React Hook Form + Zod                                                        | Schemas live in `packages/validation`, shared by mobile and web                                                                                                                               |
| Dates/timezones | `date-fns` + `date-fns-tz` (display); `domain/timezone.ts` (scheduling)      | `date-fns-tz` breaks the §7.4 policy (see there), so it never calculates dose times                                                                                                                                              |
| Local store     | `expo-sqlite` mirror + outbox                                                | Offline read-your-writes and reliable mutation queue                                                                                                                                          |
| Secure storage  | `expo-secure-store` via Supabase auth storage adapter                        | Refresh tokens never in AsyncStorage                                                                                                                                                          |
| Notifications   | `expo-notifications` (local scheduled triggers)                              | Local-first; see §7                                                                                                                                                                           |

No other dependencies are added without an ADR-style note in this file. In particular: no state/form/date libraries beyond the above, no analytics SDK on clinical screens (see SECURITY.md).

## 3. Layering rules (clean architecture, pragmatic)

Dependency direction is one-way; violations fail code review:

```
app/ routes (Expo Router)          → render screens, read route params only
src/features/<feature>/            → screens, components, hooks (presentation + orchestration)
src/domain/                        → pure TS: schedule expansion, next-dose, adherence math, occurrence IDs
src/data/                          → repositories, Supabase client, SQLite mirror, sync engine
src/lib/, src/theme/, src/stores/  → utilities, tokens, Zustand UI stores
packages/validation, packages/types→ shared Zod schemas and types (no RN imports)
```

Rules:

1. `domain/` imports nothing from React, React Native, Expo, or Supabase. It is unit-tested with injected clocks.
2. Screens never call Supabase directly; they call feature hooks, which call repositories.
3. Repositories are the only modules that know both SQLite and Supabase shapes; row↔DTO mapping lives there.
4. Edge Functions contain server-only logic (deletion, export); business rules that must also run offline live in `domain/`, duplicated server-side only where integrity requires it (DB constraints/RLS).

## 4. State boundaries

| Kind of state            | Home                                                           | Examples                                                                  |
| ------------------------ | -------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Server data              | TanStack Query over repositories (SQLite-backed reads offline) | medications, schedules, dose logs, history                                |
| On-device pending writes | SQLite outbox                                                  | queued creates/updates/status changes not yet acknowledged                |
| Ephemeral UI/session     | Zustand                                                        | selected tab filters, sheet open state, onboarding step, theme preference |
| Form state               | React Hook Form                                                | medication/schedule editing                                               |
| Auth session             | Supabase Auth (tokens in SecureStore)                          | user, access/refresh tokens                                               |
| Derived data             | `domain/` pure functions memoized in hooks                     | today's doses, next dose, adherence % — computed, never stored            |

## 5. Data model (summary)

Full detail: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md). Tables: `profiles`, `medications` (refill fields included for MVP), `medication_schedules`, `schedule_slots`, `dose_logs`, `dose_status_history`, `device_tokens` (reserved for post-MVP server push).

Relationships:

```
profiles 1──N medications 1──N medication_schedules 1──N schedule_slots
profiles 1──N dose_logs ──(medication_id)──► medications
dose_logs 1──N dose_status_history        (immutable audit trail)
profiles 1──N device_tokens               (post-MVP push reservation)
```

Every child table denormalizes `user_id` so RLS policies are single-table predicates with no joins.

### 5.1 Dose occurrence identity — `occurrence_id` (normative)

A _scheduled dose occurrence_ is one intended intake: a medication, a schedule slot, on a local date, at a local time. Each occurrence has a stable identifier:

- `dose_logs.occurrence_id` is a UUID **generated deterministically (UUIDv5)** from the canonical tuple `(medication_id, schedule_slot_id, scheduled_local_date, scheduled_local_time)` — deliberately _excluding_ timezone and `scheduled_at`, so the same intended wall-clock dose maps to the same occurrence under either timezone mode, on any device, online or offline.
- `UNIQUE (user_id, occurrence_id)` in Postgres plus upsert semantics on sync make retries and multi-device materialization idempotent. **`scheduled_at` is never used as identity** — it is a derived instant used for ordering/display and changes if the effective timezone changes.
- **Edits (Phase 4).** A changed time keeps its slot but gives new IDs; other slots are untouched. Dates still matched after a recurrence or date change keep their IDs. Pausing, resuming and timezone changes keep IDs. A time removed and added again in a later save, or a recreated schedule, gets new slots and so new IDs. The schedule version is metadata on each occurrence, never part of the ID: otherwise every edit would duplicate unchanged doses.
- **Revisions (Phase 4).** Schedules are edited in place. `effective_from` on the schedule and on each slot marks when the current timing took effect, and nothing is generated from before it. Earlier revisions can't be replayed; past doses rely on the dose records.
- Editing a slot's time creates _new_ occurrences from the effective date forward; historical `dose_logs` keep their snapshotted local date/time and timezone, so history is immutable.
- Ad-hoc (unscheduled) doses have no slot: `occurrence_id` is a random UUIDv4 generated at creation, `occurrence_kind = 'adhoc'`.

### 5.2 Optimistic concurrency and dose-status integrity

- Every syncable row carries `version integer NOT NULL DEFAULT 1` and `updated_at`. Mutations carry `expected_version`; the update predicate is `WHERE id = ? AND version = expected_version`, incrementing `version` on success. Zero rows affected ⇒ conflict.
- **Dose-status changes are clinically meaningful and never blindly overwritten.** On conflict the client must not apply last-write-wins (§6.3): it fetches the server row, keeps the local intent queued, and prompts the user to resolve (keep server value / apply mine as a _new_ transition). Either resolution writes a new `dose_status_history` entry — history is append-only and is the audit mechanism for every status change, including the initial one.
- Status lifecycle: `pending → taken | skipped | snoozed`; `snoozed → taken | skipped`; `pending|snoozed → missed` (system-derived after the grace window, recorded as a history entry by the reconciler). `taken/skipped/missed` are terminal unless the user explicitly corrects the record, which is itself a new transition.

## 6. Offline support and synchronization

### 6.1 Local mirror

SQLite mirrors the syncable tables. Reads (Today list, history, calendar) are served from SQLite via repositories so the app is fully functional offline; TanStack Query caches repository results and invalidates on sync events. Writes apply to SQLite immediately (read-your-writes) and enqueue an outbox operation.

### 6.2 Outbox protocol

Each outbox operation: `{ client_mutation_id uuid, entity, entity_id, op, payload, expected_version, created_at (client), attempts }`. Sync (on connectivity regain, app foreground, and after each mutation when online):

1. Push operations in order, each as an idempotent upsert / version-checked update keyed by `client_mutation_id` / `(user_id, occurrence_id)`.
2. On version conflict (§5.2): park the operation in a `conflicts` state, surface resolution UI; never drop silently.
3. Pull changes with `updated_at > last_pulled_at` (performed `version`-aware), apply tombstones (`deleted_at`, purged after acknowledgement window).
4. Only then mark operations acknowledged and remove them.

Clock skew: server `updated_at`/`created_at` are authoritative for ordering; client clocks are used only for display and scheduling. A `sync_state` row stores `last_pulled_at` per entity set.

### 6.3 Conflict policy summary

| Data                      | Policy                                                                                                           |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Dose status               | Optimistic concurrency + user-resolved conflicts + immutable history (§5.2)                                      |
| Medication/schedule edits | Optimistic concurrency; on conflict, reload server version and re-apply user edit via form (no silent overwrite) |
| Settings/preferences      | Last-write-wins by server `updated_at` (low risk, documented)                                                    |
| Creates                   | Idempotent via `client_mutation_id` / `occurrence_id` unique constraints                                         |

## 7. Timezone model (normative)

### 7.1 Two scheduling preferences

`medication_schedules.timezone_mode` ∈ {`home`, `device`} decides per schedule (Phase 4 amendment). `profiles.timezone_mode` (default `home`) is the default offered for new schedules. `profiles.home_timezone` is an IANA name (e.g. `Asia/Karachi`) captured at onboarding; the device timezone is never stored server-side as truth — it is read from the device at runtime.

- **Follow home timezone:** occurrences are computed in `home_timezone`. Wall-clock dose times stay fixed relative to home. While travelling, a 08:00 home dose fires at 08:00 home time (e.g. 01:00 device-local if home is 7h ahead) — predictable, matches “take at the same time as at home”, and stable across travel.
- **Follow device timezone:** occurrences are computed in the device's current IANA timezone, preserving wall-clock times. Travelling across zones keeps 08:00 _local_ — reminders “move with you”, at the cost of the UTC instant shifting on travel.

Both modes preserve the user's chosen wall-clock times; they differ in which zone those wall clocks are interpreted in. Settings copy must explain this in plain language with a concrete example.

### 7.2 Effective timezone resolution

```
effective_timezone(schedule, profile, device) =
  schedule.timezone_mode = 'home'   → profile.home_timezone
  schedule.timezone_mode = 'device' → device IANA timezone, supplied by the caller
```

In `device` mode, future times use the device's zone at the moment of calculation. Past times can't be recalculated after travel, because travel history isn't stored; the dose record keeps the zone.

`medication_schedules.timezone` records the IANA zone in effect when the schedule was created (provenance); resolution at occurrence-generation time always uses §7.2.

### 7.3 Occurrence materialization

For each active schedule+slot, `domain/` expands occurrences for a rolling horizon (§8) in the effective timezone:

- `scheduled_local_date`, `scheduled_local_time` — wall-clock in the **effective** timezone at generation;
- `timezone` — snapshot of that effective zone on the dose record (originating timezone preserved forever);
- `scheduled_at` — the UTC instant derived from the above, for ordering/queries only (never identity, §5.1).

### 7.4 DST transitions

Implemented in `domain/timezone.ts` from the platform's `Intl` data. `date-fns-tz` is not used: in a gap it returns an _earlier_ time, and near transitions its result depends on the machine's own zone. Normative policy:

- **Spring-forward gap** (local time does not exist): the occurrence moves to the first valid instant after the gap, and the dose record's `scheduled_local_time` keeps the _intended_ wall-clock time with `scheduled_at` at the shifted instant; the UI shows the actual reminder time. (No occurrence is silently dropped.)
- **Fall-back overlap** (local time occurs twice): exactly one occurrence is generated (the first, pre-transition instant). Occurrence IDs are unaffected (wall-clock tuple based), so no duplicates arise.

These rules are covered by `domain/` unit tests with fixed zones/dates (e.g. `America/New_York` 2026-03-08 / 2026-11-01) before any UI depends on them.

### 7.5 Reconciliation triggers

Occurrences and local notifications are recomputed (cancel stale, schedule new — §8) on: app launch/foreground, schedule or medication edit, timezone-mode or home-zone change, detected device timezone change (checked on foreground; mobile OSes do not reliably push a callback), and after sync pulls schedule changes. In `device` mode, travelling therefore re-anchors future occurrences at the next foreground/launch — past occurrences are never rewritten.

## 8. Notification architecture (local-first, normative)

Reminders are **local scheduled notifications** generated on-device from the SQLite mirror. They fire with no connectivity and no server involvement. Server push (Edge Function cron + Expo Push Service + `device_tokens`) is explicitly post-MVP; `device_tokens` exists now only as a reservation.

> **Phase 5 implementation (2026-12-15):** identifiers are `med-reminder:<occurrence_id>` on both platforms, with no number mapping. The phone's own pending list is the only stored state, so SQLite isn't involved until Phase 6. The window is 30 days. The payload also carries `medicationId` and the planned time, because there is no dose table to look them up in yet. Actions (Taken, Skipped, Snooze) and `dose/[occurrenceId]` wait for dose tracking; tapping opens the medication. Details: PHASE_5_REPORT.md.

### 8.1 Scheduling and reconciliation

- A `notifications` service (data layer) asks `domain/` for occurrences in a rolling horizon and reconciles with `expo-notifications`:
  - **Deterministic identifiers:** iOS notification request identifier = the dose's `occurrence_id` string; Android uses a stable 32-bit hash of `occurrence_id` as the numeric notification ID plus the same mapping in SQLite. Re-running reconciliation therefore never duplicates or orphans notifications unintentionally.
  - Cancel identifiers no longer in the desired set (schedule edited, medication deactivated, dose already taken/skipped).
  - Horizon sized per platform limits — **unlimited pending notifications are never promised**: iOS caps pending requests at 64 (≈1–2 weeks for typical regimens), Android at OS-enforced limits (~500). MediTrack schedules a bounded rolling window (conservative default: at most 50 iOS / 200 Android pending requests) and re-reconciles on every trigger in §7.5, well inside the window.
- Notification payload contains **no clinical detail by default**: title is a generic “Medication reminder”, body shows the medication name only if `profiles.show_med_name_on_notifications` is enabled. The payload carries only `occurrence_id` for deep-linking.
- Categories/actions (where supported): **Taken**, **Skipped**, **Snooze** — each resolving to the dose screen / a status transition written through the normal outbox path (never by silently mutating state from the notification handler).

### 8.2 Permissions and platform behavior

- Permission is requested **contextually** (at first schedule creation), not at onboarding, with a pre-permission explanation screen; denial leads to a persistent but non-blocking in-app banner and the Today screen remains the source of truth.
- **Android:** dedicated notification channel (`medication-reminders`, high importance); exact alarms (Android 12+ `SCHEDULE_EXACT_ALARM`, Android 14 default-denied for most newly installed apps) are requested via in-app deep link to settings when unavailable, and the app **degrades gracefully to inexact delivery** (a reminder may arrive up to an hour late, as measured on Android 15) with copy explaining how to enable exact alarms. Reboot rescheduling is via the OS-boot handling available to the notification library, plus launch-time reconciliation.
- **iOS:** time-zone-aware triggers use the effective timezone (§7); authorization states (`denied`, `provisional`) map to the same graceful-degradation UI.
- **Web landing/admin:** no dose notifications (browser push is out of MVP).

## 9. Navigation (Expo Router)

```
app/
  index.tsx                 session/onboarding gate (redirects only)
  (auth)/                   sign-in · sign-up · forgot-password · reset-password · guest entry
  onboarding/               timezone (home zone + mode) · notification explanation · done
  (tabs)/
    index.tsx               Today — today's doses, next dose, quick actions
    medications.tsx         medication list
    schedule.tsx            calendar/agenda of upcoming doses
    history.tsx             history + adherence reporting
    settings.tsx            profile, timezone mode, notifications, account (export/delete), logout
  medication/
    [id].tsx                medication detail (doses, history link, edit, deactivate)
    new.tsx · edit/[id].tsx shared form (modal stack over tabs)
  dose/[occurrenceId].tsx   dose detail / status correction
  +not-found.tsx
```

Rules: routes are thin (params + screen composition); all fetching/mutation logic lives in `features/*/hooks`; deep links from notifications target `dose/[occurrenceId]` and respect the auth gate.

## 10. Authentication architecture (summary)

Full detail: [SECURITY.md](SECURITY.md). Methods: email/password, Google OAuth, Sign in with Apple, and Supabase anonymous (guest) sign-in. **Guest→permanent linking preserves the anonymous UID** (`linkIdentity` for OAuth, email-linking APIs for email/password), so all guest-created medications/doses remain attached after upgrade — no data migration/merge is required. Anonymous limitations (no recovery if the device/session is lost) are surfaced in-product before a guest creates data.

## 11. Reusable UI components

Design-system primitives in `src/components/ui/` (NativeWind + tokens): `Button`, `TextInput` (React Hook Form-bound), `FormField`, `Card`, `Badge`, `Chip`, `Sheet/Modal`, `Toast`, `Skeleton`, `EmptyState`, `ErrorState`, `ScreenHeader`, `SegmentedControl`, `DateTimeField`, `AdherenceRing`. Feature components in `features/*`: `MedicationCard`, `DoseRow`, `ScheduleSummary`, `TodayTimeline`, `AdherenceChart`, `TimezoneModePicker`, `NotificationPermissionBanner`. Primitives contain no business logic and no Supabase imports.

## 12. Web application

Next.js App Router on Vercel: `(marketing)` landing page (static-first, SEO, app-store links, privacy page); `(admin)` dashboard deferred to Phase 4 — server components only, gated by `profiles.app_role = 'admin'` checked server-side, read-only aggregate views via RLS-scoped queries or SECURITY DEFINER RPCs that re-check the role in SQL. No `service_role` key is shipped to any browser bundle; admin server routes that legitimately need elevated access run only in Vercel serverless functions with server-only secrets.

## 13. Architecture Decision Records (Phase 0)

| #       | Decision                                                       | Alternatives rejected                                    | Reason                                                                                                 |
| ------- | -------------------------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| ADR-001 | Turborepo monorepo                                             | separate repos, unfactored single app                    | Shared schemas/types; independent mobile/web deploys                                                   |
| ADR-002 | Local-first notifications                                      | server push cron in MVP                                  | Offline reliability; no server in the reminder path; platform pending limits managed by reconciliation |
| ADR-003 | Deterministic `occurrence_id` (UUIDv5 of wall-clock tuple)     | random UUID per materialization; `scheduled_at` identity | Idempotent multi-device/offline sync; immune to timezone-mode instant shifts                           |
| ADR-004 | `dose_status_history` immutable audit + optimistic concurrency | blind last-write-wins                                    | Dose status is clinically meaningful; conflicts must be visible/resolvable, history preserved          |
| ADR-005 | Two timezone modes (home/device), wall-clock storage           | UTC-instant storage; device-only                         | Travel/DST predictability; user control; provenance snapshots on dose records                          |
| ADR-006 | SQLite mirror + outbox                                         | Query-cache persistence only; WatermelonDB               | Transactional local store + explicit queue with the fewest new concepts; spike in Phase 1 validates    |
| ADR-007 | NativeWind with token fallback                                 | StyleSheet-only from the start                           | Tailwind ergonomics + cross-surface consistency, with a pre-planned mechanical fallback                |
| ADR-008 | Anonymous linking preserves UID                                | create-new-account + data merge                          | `linkIdentity` keeps one UID; merge logic is error-prone and clinically sensitive                      |
| ADR-010 | Own wall-clock resolver over `Intl` (Phase 4)                  | `date-fns-tz`; another date library                      | Meets §7.4; checked against `Temporal` in every IANA zone; no new dependency                           |
| ADR-011 | Schedule and slots saved by one `SECURITY INVOKER` function    | several REST calls; `SECURITY DEFINER`                   | All-or-nothing saves without bypassing RLS                                                             |
| ADR-009 | Refill as `medications` fields (MVP)                           | separate refill table now                                | No refill-history requirement in MVP; fields suffice, table can be introduced later with a migration   |

## 14. Phase 1 implementation outcomes (recorded 2026-12-10)

Versions pinned in `pnpm-lock.yaml`; headline: Expo SDK 58 (`expo ~58.1.2`, RN 0.88.2, React 19.3.0, Router ~58.0.35), NativeWind ^4.2.7 + Tailwind v3 (mobile) vs Tailwind v4 (web, Next 16.5.1), Turborepo 2.11.14, pnpm 11.24.0. Full table: PHASE_1_REPORT.md §2.

| Spike                  | Result                                                                                                                                                                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A. NativeWind × SDK 58 | ✅ bundle-level (expo-doctor 20/20; iOS export succeeds). Requires `react-native-css-interop` as a **direct** dependency under pnpm. SDK 58 `app.json` rejects top-level `splash`. On-device rendering unverified (no device in Phase 1 env). |
| B. expo-sqlite         | ⚠️ SQL semantics verified off-device (Node SQLite spike script: WAL DDL, commit/rollback, idempotent upsert, unique occurrence key). Native binding unverified — Settings spike harness ready for first dev build.                            |
| C. Expo Notifications  | ⚠️ compile/docs-verified; SDK 58 moved `AndroidImportance` to a named export. Scheduling/delivery unverified (Phase 2, physical devices). Remote notifications disabled in config plugin (local-first MVP).                                   |
| D. Expo Updates        | ⚠️ config-only (`ON_ERROR_RECOVERY`, `runtimeVersion: appVersion`, EAS channels). End-to-end OTA unverified — needs EAS project (`eas init`) in Phase 2.                                                                                      |
| E. UUIDv5 namespace    | ✅ `14166b44-1bc0-5e7e-962b-283b32e1a30d` = UUIDv5(DNS, "meditrack.app/occurrence/v1"); verified against RFC 4122 vector + independent Node crypto implementation.                                                                            |

Design tokens now live in `packages/ui-tokens` (ARCHITECTURE §11 fallback path is mechanically available: components already consume tokens via StyleSheet, with NativeWind `className` additive).

## 15. Deferred (designed-for, not built)

Caregiver/dependent sharing (schema already carries `user_id` everywhere; adding a `care_relationships` table + policies later does not require rewriting clinical tables), server push (`device_tokens` reserved), refill history table, Realtime sync, barcode scan → medication lookup, localization beyond `locale` field.
