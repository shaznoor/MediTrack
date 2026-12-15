# MediTrack — Phase 3 Report (Medicine Management)

Status (2026-12-15): **implemented and tested; migration applied to `meditrack-dev` on 2026-12-15 with owner approval.**

No schedules, reminders, dose tracking, inventory, offline sync or web screens were added.

## 1. Files

**Created**

- `supabase/migrations/20261215120000_medications.sql`
- `supabase/tests/` — `bootstrap.sql`, `medications_security.sql`, `run-local.mjs` (`pnpm test:db`)
- `apps/mobile/src/data/medication-repository.ts` — the only module that queries the table
- `apps/mobile/src/domain/medication.ts` — labels, status, search/filter/sort, change comparison
- `apps/mobile/src/features/medications/` — hooks, form, list, add, details, edit, load state, notice, status badge
- `apps/mobile/src/components/ui/` — `ConfirmDialog`, `DateField`, `FieldButton`, `SegmentedControl`, `SelectField`
- `apps/mobile/app/medication/` — `new.tsx`, `[id].tsx`, `edit/[id].tsx`
- `apps/mobile/scripts/tests/` — `medications.test.mjs`, `load-ts.mjs`

**Modified**

- `packages/types`, `packages/validation` — medication type and form schema
- `apps/mobile/app/(tabs)/medications.tsx` — sample data replaced by the real list
- `apps/mobile/src/features/auth/auth-utils.ts` — the auth gate now allows `medication/*`
- `apps/mobile/src/providers/AppProviders.tsx` — cached data is cleared when the user changes
- `apps/mobile/src/lib/date.ts`, `Icon.tsx`, `ui/index.ts`, test scripts, `package.json` files, docs

No dependencies were added.

## 2. Decisions that differ from the brief or the approved docs

| Topic | Decision | Why |
| --- | --- | --- |
| Table name | `medications`, not `medicines` | Approved schema |
| Strength | `dosage_amount` + `dosage_unit`, shown as "Strength" | Approved schema |
| Owner key | References `profiles(id)`, which references `auth.users` | Approved schema; same cascade |
| Form, start date | Nullable (docs had them required) | The brief says never to assume them |
| Route, `cream` | Added | Required by the brief |
| Refill columns | Not created | The brief excludes inventory |
| `user_id` | Filled from the session; clients cannot send it | Stronger than checking what the client sends |
| Permanent deletion | Not offered | Would endanger future dose history; account deletion remains the only hard purge |
| Web | Not built | No web sign-in exists, and a web dose app is out of MVP scope |
| Phase numbers | Roadmap updated to the owner's numbering where known | See the note in DEVELOPMENT_ROADMAP.md |

## 3. Security

- Row-level security: owner-only SELECT, INSERT and UPDATE for `authenticated` (guests included). No DELETE policy or privilege. No access for `anon`.
- Column privileges: clients cannot write `user_id`, `created_at` or `updated_at`, and cannot change `id`.
- No `SECURITY DEFINER` function was added; the existing `touch_updated_at` trigger is reused.
- Errors shown to users come from a fixed list. Logs record only the operation and error type.
- The version check on updates is made by the app, following the Phase 2 convention; the database does not force it. A modified client could skip it, but only for its own rows.

### Migration SQL

```sql
-- MediTrack — Phase 3: medications (medicine management).
-- Design: docs/DATABASE_SCHEMA.md §2.2 + §4, including the Phase 3 amendments:
--   * `route` added, `form` gains 'cream';
--   * `form` and `start_date` are nullable (never assume them);
--   * refill columns (quantity_remaining, refill_threshold, last_refilled_at)
--     are NOT created here — inventory is a later phase and is additive.
-- Schedules, reminder times and recurrence never belong in this table.

create table public.medications (
  id uuid primary key default gen_random_uuid(),
  -- Owner comes from the session, never from the client: clients hold no
  -- INSERT or UPDATE privilege on this column (see grants below).
  user_id uuid not null default auth.uid()
    references public.profiles (id) on delete cascade,
  name text not null
    constraint medications_name_check
    check (char_length(name) <= 120 and btrim(name) <> ''),
  generic_name text
    constraint medications_generic_name_check check (char_length(generic_name) <= 120),
  dosage_amount numeric(10, 3)
    constraint medications_dosage_amount_check check (dosage_amount > 0),
  dosage_unit text
    constraint medications_dosage_unit_check check (char_length(dosage_unit) <= 20),
  form text
    constraint medications_form_check check (
      form in ('tablet', 'capsule', 'liquid', 'inhaler', 'injection', 'patch', 'drops', 'cream', 'other')
    ),
  route text
    constraint medications_route_check check (
      route in (
        'oral', 'sublingual', 'topical', 'transdermal', 'inhalation', 'injection',
        'ophthalmic', 'otic', 'nasal', 'rectal', 'vaginal', 'other'
      )
    ),
  instructions text
    constraint medications_instructions_check check (char_length(instructions) <= 500),
  color text
    constraint medications_color_check check (color ~ '^#[0-9a-fA-F]{6}$'),
  icon text
    constraint medications_icon_check check (char_length(icon) <= 40),
  notes text
    constraint medications_notes_check check (char_length(notes) <= 1000),
  start_date date,
  end_date date,
  is_active boolean not null default true,
  version integer not null default 1,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint medications_date_range_check check (end_date >= start_date)
);

comment on table public.medications is
  'User-entered medicines. Owner-private (RLS). Contains no schedule, reminder or dose data.';
comment on column public.medications.user_id is
  'Owner. Defaults to auth.uid(); not writable by client roles, so ownership cannot be chosen or changed.';
comment on column public.medications.dosage_amount is
  'Strength as entered by the user (e.g. 500 with dosage_unit mg). Never calculated or recommended.';
comment on column public.medications.form is 'Dosage form; null = not specified.';
comment on column public.medications.route is 'Route of administration; null = not specified.';
comment on column public.medications.is_active is
  'false = archived (reversible; row and history retained). Distinct from deleted_at.';
comment on column public.medications.version is
  'Optimistic concurrency: updates match the expected version and write version + 1.';
comment on column public.medications.deleted_at is
  'Soft-delete tombstone; hard delete is not granted to clients.';

create index medications_user_active_idx on public.medications (user_id, is_active);
create index medications_user_name_idx on public.medications (user_id, lower(name));

create trigger medications_touch_updated_at
  before update on public.medications
  for each row execute function public.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Row Level Security: owner-only. No DELETE policy (soft delete only).
-- ---------------------------------------------------------------------------
alter table public.medications enable row level security;

create policy medications_select_own
  on public.medications for select
  to authenticated
  using (user_id = (select auth.uid()));
comment on policy medications_select_own on public.medications is
  'Owners read their own rows, tombstones included (needed for later sync); the app filters deleted_at.';

create policy medications_insert_own
  on public.medications for insert
  to authenticated
  with check (user_id = (select auth.uid()));

create policy medications_update_own
  on public.medications for update
  to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Privileges: Supabase default privileges grant table-level ALL on new public
-- tables, which would defeat the column lists below. Revoke, then re-grant
-- the minimum (same hardening as 20261210140000_harden_profiles_grants).
-- ---------------------------------------------------------------------------
revoke all on public.medications from authenticated, anon, public;

grant select on public.medications to authenticated;
-- Not granted: user_id, created_at, updated_at.
-- `id` is insertable so a retried create reuses the same key (idempotent).
grant insert (
  id, name, generic_name, dosage_amount, dosage_unit, form, route,
  instructions, color, icon, notes, start_date, end_date
) on public.medications to authenticated;
-- Not granted: id, user_id, created_at, updated_at.
grant update (
  name, generic_name, dosage_amount, dosage_unit, form, route,
  instructions, color, icon, notes, start_date, end_date,
  is_active, version, deleted_at
) on public.medications to authenticated;
```

## 4. How it works

Screens → `features/medications/hooks.ts` (TanStack Query) → `MedicationRepository` → Supabase. The repository is an interface, so the offline phase can add a local implementation behind it.

- **Lost replies:** the app picks the id before saving, so retrying an add cannot create a duplicate. If the first attempt was saved and then changed elsewhere, the retry is reported as a conflict and overwrites nothing. An update whose reply was lost is recognised as already saved.
- **Conflicts:** updates match the version the user opened. A mismatch saves nothing and offers "Load the latest version" or "Keep what I typed".
- **Validation:** name required (≤ 120, not blank); generic name ≤ 120; strength a positive number with up to 7 digits and 3 decimals; unit ≤ 20 and only with an amount; instructions ≤ 500; notes ≤ 1000; real calendar dates; end date not before start date. `1,000` and `2,5` are refused as ambiguous, never guessed.

## 5. Test results

| Check | Result |
| --- | --- |
| `turbo typecheck lint test --force` | Pass, 14/14 tasks |
| Medication tests (validation, domain, repository) | Pass, 23/23 |
| Auth gate checks, including 6 new for `medication/*` | Pass |
| `pnpm test:db` (PostgreSQL 16 container, all four migrations) | Pass, 40/40 |
| Real repository code against PostgREST 13 and a throwaway database, two users (one-off script, not committed) | Pass, 15/15 |
| Applied table on `meditrack-dev` (read-only inspection) | RLS on; three owner-only policies; no `anon` access; `authenticated` cannot delete, set or change the owner, or change the id |
| App on the phone against `meditrack-dev` | List and add work; the row is stored under the signed-in guest |
| Supabase advisors after applying | Security: the table is open to guests for their own rows (intended); leaked-password protection is off (already reported). Performance: new indexes not used yet (expected on an empty table) |
| Web production build | Pass |
| `supabase db push --dry-run --remote`, before applying | Only `20261215120000_medications.sql` |
| `npx expo-doctor` | **19/20 — not caused by Phase 3:** three Expo packages have newer patch releases; no dependency changed here |
| Screens on a device (POCO C71, Android 15, Expo Go 58, dark mode; throwaway database, not Supabase) | Pass after three fixes: empty list, validation errors, form picker, calendar, saving while disconnected and retrying, details, both conflict choices, discard prompt, archive, restore, sort, search, pull to refresh, delete, lost connection, missing table |

The hosted project runs PostgreSQL 17; the security tests ran on 16.

Problems found on the device and fixed: the keyboard hid the whole form on Android (space was reserved twice); the Delete button sat partly under the navigation bar; a lost connection took about twice as long to report because reads were retried at two levels.

Not checked: iOS, light mode, screen readers, large text, and a standalone (non-Expo Go) build.

## 6. Known limitations

- Needs an internet connection. Already loaded data stays visible with a notice, but nothing is stored for offline use.
- The list is filtered on the device and fetches at most 1,000 medications (the API row limit).
- Colour and icon have columns but no UI.
- Strength entry accepts only a dot as the decimal separator.
- The Today, Schedule and History tabs still show labelled Phase 1 sample data.

## 7. Manual verification

Use fictional names only.

1. Medications → Add medication → save with only a name. It appears in the list.
2. Try a blank name, strength `1,000`, and an end date before the start date. Each shows an error on its field.
3. Open it → Edit → fill every field → save. The details match.
4. Archive it → it leaves Active and appears under Archived → Restore.
5. Search, and switch the sort order.
6. Conflict: open Edit, change the same medication from a second device, then save. Nothing is overwritten and both choices work.
7. Turn on airplane mode and save. A connection message appears and the typed text stays.
8. Delete it. It disappears from both filters.
9. Sign in as another user. None of the first user's medications appear.

## 8. Next step

Accepted by the owner on 2026-12-15, with the open issues in [PHASE_3_FINAL_AUDIT.md](PHASE_3_FINAL_AUDIT.md) left for later. Phase 4 has not been started.
