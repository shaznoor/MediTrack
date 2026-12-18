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
| `grace_window_minutes`              | `int`     | NOT NULL DEFAULT 120, `CHECK (1..1440)`. A dose without an answer counts as missed after this; calculated, never stored (§2.5).                             |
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

> **Phase 4 amendments (owner-approved 2026-12-15; migration `20261216120000_medication_schedules.sql`):** `timezone_mode` is per schedule (the profile setting is the default for new ones); `start_at`/`end_at` timestamps became `start_date`/`end_date` dates; `every_n_hours` and `interval_hours` dropped; `effective_from` added here and on slots; versions are enforced by the database; saving goes through `save_medication_schedule`.

One medication has at most one active schedule (partial unique index). The save function also refuses a second current schedule, paused ones included, so the app shows one per medication.

| Column | Type | Constraints / notes |
| --- | --- | --- |
| `id` | `uuid` | PK. Unique with `user_id` (target of the slots' foreign key). |
| `medication_id`, `user_id` | `uuid` | NOT NULL. Composite FK → `medications(id, user_id) ON DELETE CASCADE`, so the owner always matches. `user_id` defaults to `auth.uid()` and is not client-writable; also FK → `profiles`. |
| `frequency_type` | `text` | `daily`, `weekly` or `interval_days`. "Once" is `daily` with `end_date = start_date`. |
| `interval_days` | `integer` | 1–90; present only for `interval_days`. Counted in calendar days from `start_date`. |
| `days_of_week` | `smallint[]` | 1–7 distinct values 0–6 (0 = Sunday); present only for `weekly`. |
| `timezone_mode` | `text` | `home` or `device` (ARCHITECTURE §7). |
| `timezone` | `text` | IANA zone at creation. Provenance only; never used to calculate; immutable. |
| `start_date`, `end_date` | `date` | Local dates, both inclusive; end is optional and not before start. |
| `is_active` | `boolean` | `false` = paused. |
| `effective_from` | `timestamptz` | Set by trigger when timing changes or the schedule resumes. Nothing is scheduled before it. Not client-writable. |
| `version`, `deleted_at`, timestamps | | Standard. A deleted schedule is final. |

### 2.4 `schedule_slots`

| Column | Type | Constraints / notes |
| --- | --- | --- |
| `id` | `uuid` | PK. Permanent: part of the occurrence identity. |
| `schedule_id`, `user_id` | `uuid` | NOT NULL. Composite FK → `medication_schedules(id, user_id) ON DELETE CASCADE`. |
| `local_time` | `time` | Wall-clock, whole minutes, before 24:00. Unique per schedule among current slots. |
| `label` | `text` | Nullable ≤ 60 chars (e.g. "with breakfast"). |
| `sort_order` | `integer` | Display order. |
| `is_active` | `boolean` | Reserved; the app does not switch single slots off. |
| `effective_from` | `timestamptz` | As above, for this slot's time only. |
| `version`, `deleted_at`, timestamps | | Standard. |

**Integrity triggers (Phase 4).** Violations raise SQLSTATE `PT409`, which the API returns as HTTP 409.

- An update must raise `version` by exactly 1.
- A slot can change only in the same transaction as its schedule, so the schedule's version always covers its slots.
- Starting or resuming a schedule needs an active, not deleted medication.
- Archiving a medication pauses its schedule (restoring does not resume it). Deleting a medication deletes its schedules; deleting a schedule deletes its slots.

**`save_medication_schedule(…)`** saves a schedule and all its slots (1–24) or nothing. It is `SECURITY INVOKER`: RLS and column grants apply to the caller.

**Sync additions (Phase 6; migration `20261217120000_sync.sql`, approved and applied to `meditrack-dev` on 2026-12-17).** It only adds objects; details are in [PHASE_6_GATE2_DESIGN.md](PHASE_6_GATE2_DESIGN.md) §8.

- `medications`: an update must raise `version` by exactly 1, and a deleted row stays deleted (`PT409`). The server sets `deleted_at`.
- `medication_schedules`: one current schedule per medication, paused ones included, with at least one time (checked at commit).
- `sync_medication_schedule(…)` saves a schedule, its paused state and all its slots. It accepts when a timing change was made on the phone, limited to the time between the schedule's last server change and now.
- `pull_changes(p_since)` returns everything the caller owns that changed, deletions included, from one snapshot.
- Both are `SECURITY INVOKER` and callable by `authenticated` only.

### 2.5 Plan history and dose records (Phase 7)

> Migration `20261219120000_dose_tracking.sql`. **Not applied to any hosted project yet.** It replaces the Phase 0 sketch of `dose_logs` and `dose_status_history`; the reasons are in [PHASE_7_DESIGN.md](PHASE_7_DESIGN.md). It only adds objects, including one trigger each on `medications` and `medication_schedules` that writes to `plan_revisions`.

Facts are stored, conclusions are calculated: whether a dose is due or **missed** follows from the plans that were in force and from what people recorded. "Missed" is not a value in any table.

| Table | Key | Holds |
| --- | --- | --- |
| `plan_revisions` | `(user_id, entity, entity_id, version, part)` | Every plan of a medication or schedule that was ever in force: `valid_from`, `zone` (the clock it was read from) and the complete `content`. `part` 1, 2, … are plans that were in force offline before the one that was sent, which is 0 |
| `dose_logs` | `(user_id, occurrence_id)` | What a person recorded: `status` `taken`, `skipped` or `pending` (taken back), `taken_at`, `answered_at`, `note`. Also what was planned and the medication as it was, which never change |
| `dose_status_history` | `(user_id, occurrence_id, version)` | One row for every version of every dose record, written by the server. For a conflict, `not_kept` holds the answers that don't stand |
| `dose_sync_state` | `user_id` | The person's change counter, and since when doses are tracked |

Rules enforced by the database:

- `occurrence_id` is recomputed from medication, slot, date and time (UUIDv5, `extensions.uuid_generate_v5`) and must match. `scheduled_local_time` is hashed as `HH:mm`.
- A record starts as taken or skipped, every version is exactly one higher, and what was planned never changes.
- `taken_at`: at most one day before the planned time, and at most 5 minutes ahead of the server, for clock differences.
- `plan_revisions` and `dose_status_history` are never updated. Only deleting the account removes rows.
- `schedule_slot_id` has no foreign key: a time added and removed offline never reaches the server.

**Functions**, callable by `authenticated` only:

| Function | Does |
| --- | --- |
| `sync_plan_step(…)` | One change of a medication or schedule, with the time it was made and the plans between, or nothing. Uses `sync_medication_schedule` |
| `sync_doses(p_doses)` | Up to 50 doses, each with its answers in order. Per dose: `saved`, `conflict` or `refused` |
| `pull_dose_changes(p_after, p_limit)` | Plans and doses after a change number, in order, at most 500 |
| `start_dose_tracking(p_at, p_zone)` | Notes when tracking began; the earliest phone counts |

Writing happens in `SECURITY DEFINER` functions in the schema `private`, which the API doesn't expose. Clients have no write rights on these four tables.

**Change numbers.** Every stored dose or plan takes the person's next number. Taking one locks the counter until the transaction ends, so a number is never visible before a lower one.

**Going back** (before any dose is recorded): drop both `…_note_revision` triggers, the four functions, the four tables and the schema `private`. Nothing else was changed.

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
- `(medications.id, user_id) = dose_logs.(medication_id, user_id)` (1:N). Medications are only soft-deleted, so their doses stay valid.
- `dose_logs.schedule_slot_id`: no foreign key (§2.5).
- `dose_logs.(user_id, occurrence_id) = dose_status_history.(user_id, occurrence_id)` (1:N, cascade — only with the account).
- `profiles.id = plan_revisions.user_id / dose_logs.user_id / dose_sync_state.user_id / device_tokens.user_id` (cascade).

Referential integrity of denormalized `user_id`s (child `user_id` must equal its medication's `user_id`, etc.) is enforced by composite FKs where practical (e.g. `(medication_id, user_id)` referencing a unique key on the parent) — to be applied in migrations wherever the parent has a suitable unique index; otherwise by RLS + repository checks, documented in the migration.

## 4. Row Level Security (normative)

RLS is enabled on **every** table above. Policies (owner role = `authenticated`, which includes anonymous guest users — they are real `auth.users`):

| Table                                                         | SELECT                 | INSERT                                     | UPDATE                                                    | DELETE                                                                         |
| ------------------------------------------------------------- | ---------------------- | ------------------------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `profiles`                                                    | `id = auth.uid()`      | via trigger only (no direct insert policy) | `id = auth.uid()`                                         | none (account deletion function only)                                          |
| `medications`, `schedule_slots`, `device_tokens` | `user_id = auth.uid()` | `user_id = auth.uid()` (WITH CHECK)        | `user_id = auth.uid()` (+ version predicate in app query) | `user_id = auth.uid()` (soft delete via `deleted_at`; hard delete not granted) |
| `medication_schedules`                                        | `user_id = auth.uid()` | same                                       | same                                                      | same                                                                           |
| `plan_revisions`, `dose_logs`, `dose_status_history`, `dose_sync_state` | `user_id = auth.uid()` | **none** | **none** | **none** |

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
