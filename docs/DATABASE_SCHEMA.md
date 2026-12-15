# MediTrack — Database Schema

Status: **Phase 0, approved.** Normative design for the PostgreSQL schema implemented via Supabase migrations in Phase 1. The migration files in `supabase/migrations/` will be the executable source of truth; this document is the reviewed intent they must match.

Conventions for all tables: primary keys `uuid DEFAULT gen_random_uuid()` unless noted; `created_at timestamptz NOT NULL DEFAULT now()`; `updated_at timestamptz NOT NULL DEFAULT now()` maintained by trigger; syncable tables carry `version integer NOT NULL DEFAULT 1` (optimistic concurrency, see ARCHITECTURE §5.2) and `deleted_at timestamptz` (soft delete/tombstone) until purge.

## 1. Entity overview

```
auth.users ──1:1── profiles ──1:N── medications ──1:N── medication_schedules ──1:N── schedule_slots
                    │              │
                    │              └──1:N── dose_logs ──1:N── dose_status_history
                    ├──1:N── dose_logs (user_id denormalized)   │
                    └──1:N── device_tokens                      └── occurrence identity: (user_id, occurrence_id)
```

## 2. Tables

### 2.1 `profiles`

One row per `auth.users` row, created by a `SECURITY DEFINER` trigger on signup (covering email, OAuth, and anonymous users identically).

| Column                              | Type      | Constraints / notes                                                                                                                             |
| ----------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                | `uuid`    | PK, FK → `auth.users(id) ON DELETE CASCADE`. Equals `auth.uid()` for the owner.                                                                 |
| `display_name`                      | `text`    | Nullable (guests/OAuth may not supply).                                                                                                         |
| `avatar_url`                        | `text`    | Nullable; Supabase Storage public URL if avatars enabled.                                                                                       |
| `home_timezone`                     | `text`    | IANA name, NOT NULL. Default: device zone at signup. Validate against pg `pg_timezone_names` list via app-side Zod + DB check is advisory only. |
| `timezone_mode`                     | `text`    | NOT NULL DEFAULT `'home'`, `CHECK (timezone_mode IN ('home','device'))`. See ARCHITECTURE §7.                                                   |
| `locale`                            | `text`    | BCP-47 tag, default `'en'`.                                                                                                                     |
| `show_med_name_on_notifications`    | `boolean` | NOT NULL DEFAULT `false` (privacy default).                                                                                                     |
| `grace_window_minutes`              | `int`     | NOT NULL DEFAULT 120, `CHECK (1..1440)`. After this, a `pending`/`snoozed` dose becomes `missed` at reconciliation.                             |
| `app_role`                          | `text`    | NOT NULL DEFAULT `'user'`, `CHECK (app_role IN ('user','admin'))`. Admin is granted only server-side (see SECURITY.md).                         |
| `version`, `deleted_at`, timestamps |           | Standard sync columns.                                                                                                                          |

### 2.2 `medications`

| Column                              | Type            | Constraints / notes                                                                                                        |
| ----------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `id`                                | `uuid`          | PK.                                                                                                                        |
| `user_id` | `uuid` | NOT NULL DEFAULT `auth.uid()`, FK → `profiles(id) ON DELETE CASCADE`. Clients hold no INSERT/UPDATE privilege on it: the owner always comes from the session. |
| `name` | `text` | NOT NULL, at most 120 chars, not blank. |
| `generic_name` | `text` | Nullable ≤ 120 chars. |
| `dosage_amount`                     | `numeric(10,3)` | Nullable, `CHECK (dosage_amount > 0)` when present.                                                                        |
| `dosage_unit`                       | `text`          | Nullable (e.g. `mg`, `mcg`, `ml`, `units`) — free text capped at 20 chars; enum deferred.                                  |
| `form` | `text` | Nullable (null = not specified), `CHECK (form IN ('tablet','capsule','liquid','inhaler','injection','patch','drops','cream','other'))`. |
| `route` | `text` | Nullable, `CHECK (route IN ('oral','sublingual','topical','transdermal','inhalation','injection','ophthalmic','otic','nasal','rectal','vaginal','other'))`. |
| `instructions`                      | `text`          | Nullable ≤ 500 chars (free text entered by the user; never generated advice).                                              |
| `color`                             | `text`          | Nullable hex `#RRGGBB` (validated by Zod; DB check on pattern).                                                            |
| `icon` | `text` | Nullable icon key ≤ 40 chars. |
| `notes`                             | `text`          | Nullable ≤ 1000 chars, user-private.                                                                                       |
| `start_date` | `date` | Nullable (null = not specified). |
| `end_date`                          | `date`          | Nullable, `CHECK (end_date >= start_date)`.                                                                                |
| `is_active` | `boolean` | NOT NULL DEFAULT `true`. `false` = **archived**: reversible, hidden from the default list, history retained, no future occurrences/notifications. Distinct from `deleted_at`. |
| `quantity_remaining`                | `int`           | **Not created yet (inventory phase).** **Refill (MVP fields, ADR-009):** nullable, `CHECK (quantity_remaining >= 0)`.                                             |
| `refill_threshold`                  | `int`           | **Not created yet (inventory phase).** Nullable, `CHECK (refill_threshold >= 0)`. Reminder surfaces when remaining ≤ threshold.                                   |
| `last_refilled_at`                  | `timestamptz`   | **Not created yet (inventory phase).** Nullable bookkeeping.                                                                                                      |
| `version`, `deleted_at`, timestamps |                 | Standard.                                                                                                                  |

> **Phase 3 amendments (migration `20261215120000_medications.sql`, applied to dev 2026-12-15):** `route` and the `cream` form added; `form` and `start_date` made nullable so the app never assumes them; refill columns postponed. The table keeps its approved name `medications` (the Phase 3 brief says "medicines").

Indexes: `(user_id, is_active)`, `(user_id, lower(name))` for search.

### 2.3 `medication_schedules`

One medication may have multiple schedules over time (e.g. a course change); at most one active schedule generates occurrences at any moment — enforced by reconciliation logic, with a partial unique index for safety (below).

| Column                              | Type          | Constraints / notes                                                                                                                                                                              |
| ----------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                                | `uuid`        | PK.                                                                                                                                                                                              |
| `medication_id`                     | `uuid`        | NOT NULL, FK → `medications(id) ON DELETE CASCADE`.                                                                                                                                              |
| `user_id`                           | `uuid`        | NOT NULL, FK → `profiles(id) ON DELETE CASCADE` (denormalized for RLS).                                                                                                                          |
| `frequency_type`                    | `text`        | NOT NULL, `CHECK (frequency_type IN ('daily','weekly','interval_days','every_n_hours'))`. MVP UI exposes daily/weekly/interval; `every_n_hours` is schema-supported, UI deferred unless trivial. |
| `interval_days`                     | `int`         | For `interval_days`: `CHECK (interval_days BETWEEN 1 AND 90)`; must be `NULL` for other types (enforced by check).                                                                               |
| `days_of_week`                      | `smallint[]`  | For `weekly`: subset of 0–6 (0=Sunday), non-empty; NULL otherwise. DB check validates range/cardinality.                                                                                         |
| `interval_hours`                    | `int`         | For `every_n_hours`: 1–24; NULL otherwise.                                                                                                                                                       |
| `timezone`                          | `text`        | NOT NULL — IANA zone in effect at creation (provenance; effective zone resolved per ARCHITECTURE §7.2).                                                                                          |
| `start_at`                          | `timestamptz` | NOT NULL DEFAULT now(). Occurrences generated from max(start_at, medication start).                                                                                                              |
| `end_at`                            | `timestamptz` | Nullable, `CHECK (end_at >= start_at)`.                                                                                                                                                          |
| `is_active`                         | `boolean`     | NOT NULL DEFAULT `true`. Partial unique index: one active schedule per medication.                                                                                                               |
| `version`, `deleted_at`, timestamps |               | Standard.                                                                                                                                                                                        |

Indexes: `(user_id, medication_id)`, partial unique `(medication_id) WHERE is_active AND deleted_at IS NULL`.

### 2.4 `schedule_slots`

| Column                              | Type      | Constraints / notes                                                             |
| ----------------------------------- | --------- | ------------------------------------------------------------------------------- |
| `id`                                | `uuid`    | PK.                                                                             |
| `schedule_id`                       | `uuid`    | NOT NULL, FK → `medication_schedules(id) ON DELETE CASCADE`.                    |
| `user_id`                           | `uuid`    | NOT NULL denormalized, FK → `profiles(id) ON DELETE CASCADE`.                   |
| `local_time`                        | `time`    | NOT NULL — **wall-clock** time in the effective timezone (never a UTC instant). |
| `label`                             | `text`    | Nullable ≤ 60 chars (e.g. “with breakfast”).                                    |
| `sort_order`                        | `int`     | NOT NULL DEFAULT 0.                                                             |
| `is_active`                         | `boolean` | NOT NULL DEFAULT `true`.                                                        |
| `version`, `deleted_at`, timestamps |           | Standard. Unique `(schedule_id, local_time)` among active rows (partial index). |

### 2.5 `dose_logs`

One row per dose occurrence (scheduled or ad-hoc). Rows are materialized by the client `domain/` expansion (§7.3 of ARCHITECTURE) and upserted idempotently.

| Column                              | Type          | Constraints / notes                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                                | `uuid`        | PK (surrogate; not the sync identity).                                                                                                                                                                                                                                                                                                                       |
| `user_id`                           | `uuid`        | NOT NULL, FK → `profiles(id) ON DELETE CASCADE`.                                                                                                                                                                                                                                                                                                             |
| `medication_id`                     | `uuid`        | NOT NULL, FK → `medications(id) ON DELETE RESTRICT` — dose history must survive medication soft-delete. Hard deletion is possible only through the ordered account-deletion Edge Function, which deletes `dose_logs` (and their history) **before** `medications`; a bare cascade from `profiles` must not be relied on to satisfy this RESTRICT constraint. |
| `schedule_slot_id`                  | `uuid`        | Nullable, FK → `schedule_slots(id) ON DELETE SET NULL` (slot edits/deletes must not rewrite history).                                                                                                                                                                                                                                                        |
| `occurrence_id`                     | `uuid`        | NOT NULL. **Stable occurrence identity** (ARCHITECTURE §5.1).                                                                                                                                                                                                                                                                                                |
| `occurrence_kind`                   | `text`        | NOT NULL DEFAULT `'scheduled'`, `CHECK (occurrence_kind IN ('scheduled','adhoc'))`.                                                                                                                                                                                                                                                                          |
| `scheduled_at`                      | `timestamptz` | NOT NULL — derived UTC instant for ordering/queries. **Not identity.**                                                                                                                                                                                                                                                                                       |
| `scheduled_local_date`              | `date`        | NOT NULL snapshot.                                                                                                                                                                                                                                                                                                                                           |
| `scheduled_local_time`              | `time`        | NOT NULL snapshot (intended wall-clock time).                                                                                                                                                                                                                                                                                                                |
| `timezone`                          | `text`        | NOT NULL — originating/effective IANA zone at materialization, preserved forever.                                                                                                                                                                                                                                                                            |
| `status`                            | `text`        | NOT NULL DEFAULT `'pending'`, `CHECK (status IN ('pending','taken','skipped','snoozed','missed'))`. Lifecycle in ARCHITECTURE §5.2.                                                                                                                                                                                                                          |
| `taken_at`                          | `timestamptz` | Nullable; set when status becomes `taken` (actual intake instant, client-reported).                                                                                                                                                                                                                                                                          |
| `notes`                             | `text`        | Nullable user note on the dose.                                                                                                                                                                                                                                                                                                                              |
| `version`, `deleted_at`, timestamps |               | Standard.                                                                                                                                                                                                                                                                                                                                                    |

Constraints/indexes:

- `UNIQUE (user_id, occurrence_id)` — the idempotency guarantee for offline/multi-device sync. Upserts target this index (`ON CONFLICT (user_id, occurrence_id)`).
- `(user_id, scheduled_at)`, `(user_id, status, scheduled_at)` for Today/history/adherence queries.
- No unique constraint on `scheduled_at` (explicitly rejected — identity is `occurrence_id`).

`occurrence_id` generation (scheduled): UUIDv5 over `medication_id|schedule_slot_id|scheduled_local_date|scheduled_local_time` (lowercase hex, `|`-joined) under the app namespace UUID finalized in Phase 1 and recorded here by amendment. Excludes timezone/`scheduled_at` so the same intended dose is identical under either timezone mode. Ad-hoc: UUIDv4.

### 2.6 `dose_status_history` (immutable audit)

Append-only. One row per status transition, including creation (`from_status IS NULL → pending`). Exception to the header conventions: this table has **no** `version` or `deleted_at` — rows are immutable and are removed only by the account-deletion cascade.

| Column               | Type          | Constraints / notes                                                       |
| -------------------- | ------------- | ------------------------------------------------------------------------- |
| `id`                 | `uuid`        | PK.                                                                       |
| `user_id`            | `uuid`        | NOT NULL denormalized FK → `profiles`, cascade on account deletion only.  |
| `dose_log_id`        | `uuid`        | NOT NULL FK → `dose_logs(id) ON DELETE CASCADE`.                          |
| `occurrence_id`      | `uuid`        | NOT NULL denormalized (survives for export/audit queries).                |
| `from_status`        | `text`        | Nullable; CHECK same enum as `dose_logs.status` when present.             |
| `to_status`          | `text`        | NOT NULL, same enum.                                                      |
| `version_before`     | `int`         | Nullable (null on creation).                                              |
| `version_after`      | `int`         | NOT NULL.                                                                 |
| `reason`             | `text`        | Nullable ≤ 500 chars (e.g. conflict resolution choice, correction note).  |
| `client_mutation_id` | `uuid`        | NOT NULL — ties the history row to the outbox operation that produced it. |
| `changed_at`         | `timestamptz` | NOT NULL — client-reported transition time.                               |
| `created_at`         | `timestamptz` | Server receipt time.                                                      |
| `device_id`          | `text`        | Nullable opaque per-install ID (never a hardware identifier).             |

Constraints/indexes: `UNIQUE (user_id, client_mutation_id)` (idempotent history append on sync retry); `(dose_log_id, created_at)`. **RLS: SELECT/INSERT own rows only; UPDATE and DELETE are denied to all client roles** (no such policies exist); enforced additionally by revoking those grants. Cascading removal happens only through account deletion (§SECURITY).

Write path: a status transition updates `dose_logs` with the `version` predicate and inserts the history row — application code performs both in one repository operation; a deferred trigger validating that `version_after = version_before + 1` is a Phase 1 hardening option to evaluate against PostgREST transaction behaviour (documented risk, ROADMAP §Risks).

### 2.7 `device_tokens` (post-MVP reservation)

| Column                                  | Type                                 | Notes                            |
| --------------------------------------- | ------------------------------------ | -------------------------------- |
| `id`                                    | `uuid` PK                            |                                  |
| `user_id`                               | `uuid` FK → `profiles` cascade       |                                  |
| `expo_push_token`                       | `text` NOT NULL UNIQUE               | Expo push token for the install. |
| `platform`                              | `text` CHECK (`ios`/`android`/`web`) |                                  |
| `device_name`                           | `text` nullable                      | User-visible label only.         |
| `last_seen_at`, `is_active`, timestamps |                                      | Token liveness bookkeeping.      |

No MVP feature reads this table; registration code is deferred with server push. Included now so adding push later needs no identity/schema surgery.

## 3. Relationships summary

- `profiles.id = medications.user_id` (1:N, cascade).
- `medications.id = medication_schedules.medication_id` (1:N, cascade).
- `medication_schedules.id = schedule_slots.schedule_id` (1:N, cascade).
- `medications.id = dose_logs.medication_id` (1:N, RESTRICT on hard delete; soft delete preserves history).
- `schedule_slots.id = dose_logs.schedule_slot_id` (1:N, SET NULL — history snapshots are self-contained).
- `dose_logs.id = dose_status_history.dose_log_id` (1:N, cascade — audit dies only with the account).
- `profiles.id = dose_status_history.user_id / device_tokens.user_id` (denormalized ownership).

Referential integrity of denormalized `user_id`s (child `user_id` must equal its medication's `user_id`, etc.) is enforced by composite FKs where practical (e.g. `(medication_id, user_id)` referencing a unique key on the parent) — to be applied in migrations wherever the parent has a suitable unique index; otherwise by RLS + repository checks, documented in the migration.

## 4. Row Level Security (normative)

RLS is enabled on **every** table above. Policies (owner role = `authenticated`, which includes anonymous guest users — they are real `auth.users`):

| Table                                                         | SELECT                 | INSERT                                     | UPDATE                                                    | DELETE                                                                         |
| ------------------------------------------------------------- | ---------------------- | ------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `profiles`                                                    | `id = auth.uid()`      | via trigger only (no direct insert policy) | `id = auth.uid()`                                         | none (account deletion function only)                                          |
| `medications`, `schedule_slots`, `dose_logs`, `device_tokens` | `user_id = auth.uid()` | `user_id = auth.uid()` (WITH CHECK)        | `user_id = auth.uid()` (+ version predicate in app query) | `user_id = auth.uid()` (soft delete via `deleted_at`; hard delete not granted) |
| `medication_schedules`                                        | `user_id = auth.uid()` | same                                       | same                                                      | same                                                                           |
| `dose_status_history`                                         | `user_id = auth.uid()` | `user_id = auth.uid()`                     | **none**                                                  | **none**                                                                       |

Additional rules:

- `anon` role gets **no** access to any table (anonymous _auth users_ are `authenticated` role with `is_anonymous` claim; unauthenticated requests are denied). Web landing page reads no user tables.
- Admin dashboard access is not an RLS bypass: `app_role='admin'` policies or views/RPCs re-check `app_role` from `profiles` inside SQL, default-deny otherwise. Phase 4 decision recorded in SECURITY.md.
- `service_role` bypasses RLS by design and therefore exists **only** inside Edge Functions / serverless functions with server-only secrets (account deletion, export). It is never issued to a client.

## 5. Optimistic concurrency mechanics

Repositories issue updates as `... SET ..., version = version + 1 WHERE id = $1 AND user_id = $2 AND version = $expected AND deleted_at IS NULL` and assert exactly one affected row. Zero rows ⇒ conflict path (ARCHITECTURE §6.3): fetch server row, retain local intent, prompt resolution; the resolution is a new mutation with the fresh `expected_version` plus a history entry for dose statuses. Creates use unique constraints (`occurrence_id`, `client_mutation_id`) with upsert/`DO NOTHING` + re-read semantics so sync retries are harmless.

## 6. Views / derived data (non-normative list for Phase 1+)

Adherence percentages, streaks, and calendar aggregates are **computed** (SQL views or `domain/` functions over `dose_logs`), not stored tables. A candidate `adherence_summary` view (per medication per month: scheduled/taken/skipped/missed counts) is specified in FEATURES.md; its exact SQL is a Phase 3 deliverable, reviewed against the same RLS model (views run with owner's rights / `security_invoker`).

## 7. Migration discipline

Schema changes only via versioned migrations in `supabase/migrations/` (Supabase CLI), applied to staging before production, never edited in the dashboard. Generated TypeScript types (`packages/types`) are regenerated from the database on every migration and committed. Seed data contains no real user data.
