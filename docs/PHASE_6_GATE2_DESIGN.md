# Phase 6 — Offline database and sync: Gate 2 detailed design

Date: 2026-12-17. Based on commit `c848633` and [PHASE_6_DESIGN.md](PHASE_6_DESIGN.md) (Gate 1).
**Status: approved by the owner on 2026-12-17, including the decisions in section 14.** Step 0 is built (note below). Applying the migration, new packages, builds, commits and pushes still need their own approval.

> **Step 0, 2026-12-17.** The app now opens from the saved session, so a lost connection no longer counts as signing out, and only the user's own sign-out clears reminders. Files: `lib/session-storage.ts`, `stores/auth-store.ts`, `auth-service.ts`, `ReminderSync.tsx`, the splash and welcome screens. Tests: `auth-restore`, `start` and one more in `reminders`. Before the fix, the same test ended as signed out. **Checked on the POCO C71 in Expo Go, 2026-12-17:** with an expired token in airplane mode it stayed signed in, also after being killed and reopened, showed the offline message, never tried to clear reminders, and opened by itself within seconds of reconnecting. The account had no reminders set, so P2 must be repeated with real ones on the next installed build. Simpler than planned: SecureStore holds only a "session ended" mark, with no account ID; step 6 can add one if needed.

**What has been tested.** The SQL in sections 3 and 8 was run from scratch files against throwaway local databases, since removed. `meditrack-dev` was only read.

| Run | Result | What it is not |
| --- | --- | --- |
| Local schema, SQLite 3.54.1 on this PC | 24 of 24 checks | Not the phone's SQLite (3.53.3) and not `expo-sqlite` |
| Migration, Postgres 17 + PostgREST 13.0.4 in Docker | 43 of 43. Four of these are the existing test files (144 checks), run with the migration and again after rolling it back | Not the hosted project |

Everything else here is a design that has not been built. Labels: **[Tested]** in those runs · **[Code]** read in the installed library or repository.

> **Step 1, 2026-12-17.** The migration is in `supabase/migrations/20261217120000_sync.sql`, identical to section 8, and **not applied to any Supabase project**. `node supabase/tests/run-local.mjs` runs 183 checks on disposable containers: the 144 existing ones and 39 through PostgREST (`sync-api.mjs`, instead of the planned `sync_security.sql`, because some rules only show through the API). Removing eight rules one at a time made the tests fail for seven. The eighth, the stale-version check in the new save, is also enforced by a Phase 4 trigger.

> **Step 2, 2026-12-17.** The local database is in `apps/mobile/src/data/local/`; the schema is identical to section 3. No screen uses it yet. 23 tests pass on this PC's SQLite (`local-database.test.mjs`, one file instead of three). The nine checks that can run anywhere also pass on the POCO C71 in Expo Go (Settings → Developer checks, development builds only), which is the first part of P1. Differences from section 4:
>
> - A job that waits for another job of the same database can't be detected reliably, so it isn't; the rule is written in the code instead.
> - The lint rule for importing `expo-sqlite` comes in step 7, when the old spike goes.
> - Opening reports a damaged file and keeps it. Rescuing waiting changes from it, and the weekly check, are part of step 6, which had not been listed.

> **Step 3, 2026-12-17.** The sync rules are in `apps/mobile/src/domain/sync/` as pure code; nothing calls them yet. Tests: every case in sections 5 to 7 (`sync-rules.test.mjs`), and a simulation of one and two devices with random edits, lost requests and lost answers (`sync-simulation.test.mjs`; 400 runs each time, 40,000 once). The server and engine around the rules are models there; step 5 repeats it with the real ones. Found and settled while testing, and replacing the text below where it differs:
>
> - **Migration corrected (section 8 shows the new text).** A paused schedule could be created under a medication deleted on another device. `sync_medication_schedule` now refuses it. The file had not been applied anywhere. 184 database checks pass.
> - **Confirming an upload replaces the local record only if nothing is left to send.** Otherwise a saved edit would have undone an archive still waiting behind it.
> - **After an archive is confirmed, the schedule is re-read, also when a lost answer is settled later** (5.4). Otherwise the next schedule change met its own archive as a conflict.
> - **An open conflict keeps its outbox entry** even if the user undoes the edit. If the user deletes their own side of two added schedules, that conflict ends.
> - **Medication archived elsewhere, schedule edited here** (7.2): no question any more. The edit is kept, paused.
> - **Medication deleted elsewhere while only its schedule was edited here:** the user is asked, as for an edited medication.
> - **Choosing "theirs" for a schedule deleted and replaced here** removes the replacement.
> - Whenever a conflict ends, a full download follows (already in 6.5).

> **Step 4, 2026-12-17.** Adding, editing, archiving, restoring, pausing, resuming and deleting now work on the local database, behind the same interfaces as the Supabase repositories (`data/local/repositories.ts`); downloads and decisions are stored by `data/local/apply.ts`. No screen uses them yet. 44 tests on this PC's SQLite, not yet on a phone (`local-repositories.test.mjs`, which includes the planned `pull-apply` cases). Notes:
>
> - `base_json` holds the record in the app's own form, not the server's raw row. Server times are kept exactly as received.
> - When a conflict ends, `last_full_pull_at` is cleared. That is how the engine will know that a full download is due, also after a restart.
> - Deleting a medication that has an open question drops that question. If the server's copy had changed, the user is asked again, as "deleted here, edited there".
> - A newer server version with the same content doesn't invalidate a form that is open.

> **Step 5, 2026-12-17.** The sync engine (`data/sync/engine.ts`), the server connection for one account (`data/sync/gateway.ts`) and the outbox operations (`data/local/outbox.ts`) are built; nothing in the app starts them yet. Tested with real requests against disposable Postgres and PostgREST, on this PC's SQLite: 31 end-to-end cases and random use of one and two phones with lost requests, lost answers, crashes and edits during uploads (`pnpm --filter @meditrack/mobile test:sync`, needs Docker; 40 runs each by default, 280 once, then 150 after the last change). Not tested on a phone. Notes:
>
> - **Keeping mine after the other device removed a time** (7.2): that time gets a new ID, because a deleted slot is final on the server. Before this fix it was refused for ever. Its occurrence IDs change with it.
> - A change that the server keeps refusing without a clear reason is marked `failed` after 8 tries, so the user sees it. Offline time and sign-in trouble don't count as tries.
> - The connection checks that the token belongs to the account before any request, on top of 6.7.
> - Another schedule on the server is found by the download alone, not by a separate request.
> - The disposable server moved to `supabase/tests/local-server.mjs`, shared by the database and the sync tests.

> **Step 6, 2026-12-17.** Accounts are connected (`data/account/`): each sign-in opens its own file, the profile is stored for starting offline, signing out is local to this phone with the choices of 9.3 (`features/auth/SignOutDialog.tsx`), and a damaged file is replaced with its waiting changes rescued (`data/local/rescue.ts`). `expo-network` 58.0.6 added, so far used to retry the start when a connection returns. Medicines still come from Supabase until step 7, so an offline start shows the app but not the medicines, and nothing runs the sync engine. Tests: `accounts`, `auth-restore`, `sign-out`, `start`. On the POCO C71 in Expo Go: the file opens, the dialog shows, and a start in airplane mode goes straight to Today with the stored profile. Not tried on a phone: really signing out, switching accounts, a damaged file. Notes:
>
> - **Rescue** reads around the damage and works out what was waiting from the records themselves. A changed schedule isn't rescued if any times in the file were unreadable, because a schedule that silently lost a time is worse than one reported as lost. Telling the user about a repair comes with the screens of step 8.
> - A guest whose session ended keeps using the phone's data only after a first full download; until step 7 that can't have happened, so for now they see the welcome screen.
> - A profile that arrives after signing out doesn't recreate the file.
> - The weekly check of the whole file runs at a start, and at the next start after any sign of damage.

> **Migration applied, 2026-12-17.** With owner approval, `20261217120000_sync.sql` was applied to `meditrack-dev` with `supabase db push`, as the only pending migration. Beforehand no row broke the new rules. Afterwards: the content of all medications, schedules and slots is unchanged (same checksums), the five functions match the file, earlier functions are untouched, signed-out calls are refused, `effective_from` is still not writable, and the advisors report nothing new. No sync has run against it yet.

> **Step 7, 2026-12-17.** Screens and reminders now use the phone's own database (`data/repositories.ts`); only the web preview still asks Supabase directly. A sync starts when an account is opened, after each saved change, on reopening the app, on reconnecting, and when a list is pulled down (`features/sync/SyncRunner.tsx`). The reminder plan, engine and reconciler are unchanged. The Phase 1 SQLite spike is gone, and lint allows `expo-sqlite` only in the local database. Tests: `offline.test.tsx` (14, with real account files and engine).
>
> **On the POCO C71 in Expo Go, against `meditrack-dev`, fictional data:** first download; a resumed schedule set 31 reminders and reached the server, counted from the tap; in airplane mode a restart kept data and reminders, a medicine with a schedule was added (30 more reminders) and another paused (30 fewer), and both survived another restart; after reconnecting everything arrived by itself, dated from when it was made; a deletion reached the server with its schedule and times. One fault found and fixed: after an offline start the reconnection itself was missed, so the sync waited for its retry (about 30 s). **Not yet rechecked on the phone.** Not tried on a phone: conflicts between two devices, an installed build, updating the installed app.
>
> Until step 8 the app doesn't show whether changes are waiting, or let the user answer a conflict, so step 7 shouldn't be released on its own.
>
> **Step 8, 2026-12-18.** The app now says what is happening with sync. Today and the medicine list show a short line ("Offline · 1 change waiting to sync", "Can’t sync right now", or, in red and opening Settings, "N changes couldn’t be synced"); a medicine page shows only its own notices. A conflict shows as a notice with "Choose a version", which opens `app/conflict/[entity]/[id].tsx`: both versions side by side with the differing fields marked, two equal buttons, a second confirmation before accepting a deletion, and for a medicine changed on both sides "Combine them myself" (a form starting from this phone's version, showing the other's values). Settings has a Sync section: status, last synced, what is only on this phone, Sync now, and changes the server refused, each with Open, Try again and Discard. Saving offline or before a sync says "Saved on this phone; not synced yet." A repaired database is announced once. Code: `features/sync/`, `data/local/attention.ts`, `syncMessage` in `domain/sync/status.ts`. Tests: `offline.test.tsx` (30), `local-repositories` (51), `sync-rules`, `verify-auth-utils`.
>
> **On the POCO C71 in Expo Go, against `meditrack-dev`, fictional data:** a real conflict (the server copy changed by SQL while the phone changed the instructions) was noticed within seconds and shown on the medicine page, Today and Settings; combining both reached the server as the next version and Settings returned to "Synced". In airplane mode, "Offline" showed on Today, the list and Settings; resuming a schedule showed the saved-on-this-phone message and "1 change waiting to sync". On reconnecting, the change reached the server within seconds, dated from the tap, which also rechecks the step 7 reconnection fix. Seen once: right after an offline start, Today showed no line for a moment before "Offline" appeared. Not tried on a phone: refused changes, deleted-elsewhere conflicts, dark and light themes side by side, the repair notice, an installed build.

## 1. Gate 1 decisions

| # | Point | Resolution | Section |
| --- | --- | --- | --- |
| 1 | Offline session restore comes first | Step 0, a separate small change before anything else | 9 |
| 2 | Reminders survive a connection failure | Only a sign-out the user confirmed clears them | 9, 10 |
| 3 | Three separate times | See below | — |
| 4 | Checking offline schedule edits | Server limits on the claimed time; versions still decide who wins | 8 |
| 5 | Medication versions enforced by the database | Trigger `medications_check_write` | 8 |
| 6 | Archiving without false conflicts | Work is ordered so most cases can't arise; the rest is recognised by an exact timestamp match | 5.4 |
| 7 | Account isolation | One file per account, an owner check on opening, foreign keys to the owner, and uploads tied to one account's token | 4, 9 |
| 8 | Reminders during a conflict | This phone's version stays in use, with a notice | 7, 10 |
| 9 | Sign-out and switching accounts | Waiting changes are never deleted without a clear choice | 9 |
| 10 | Security review | Section 12, with a list to complete before store release | 12 |

**The three times**

| Time | Set by | Stored in | Used for |
| --- | --- | --- | --- |
| When the user made the change | Phone clock | `changed_at`, and `effective_from` if the timing changed | Claiming when a new timing began |
| When the server received it | Server clock | `updated_at` | Ordering and downloads. Never shown as the edit time |
| When the timing counts from | Phone claims it, server limits it | `effective_from` | The Phase 4 engine |

### Changes from Gate 1

- **The outbox has no copy of the desired state.** The medication or schedule row *is* the desired state, and the outbox says it still has to be sent. Two copies could drift apart. Only a sent request keeps a frozen copy.
- **The new save function handles swapped times.** Offline edits can add up to "08:00 and 09:00 swapped", which the current save function would refuse as a duplicate.
- **A guest whose session the server ends keeps access on that phone**, because a guest can't sign in again (decision 3).

## 2. Layout

```
src/domain/sync/        pure: diff, plan, reconcile, conflict rules, retry delay
src/data/local/         database file, queue, upgrades, local repositories
src/data/sync/          engine, Supabase gateway
src/features/sync/      status, Sync section, conflict screen
```

Screens keep the existing `MedicationRepository` and `ScheduleRepository` interfaces.

**`version` on a local record is its `local_revision`**: a number that rises on every local or downloaded change. Screens already send it back as "the version I was editing", so a form left open during a download is still caught. The server's version is `base_version` and never reaches screens. `ScheduledOccurrence.revision` would carry the local number, which nothing stores today. Phase 7 must store `base_version` as well.

## 3. SQLite schema

One file per account. Dates are `YYYY-MM-DD`, times `HH:MM`, instants ISO 8601 text, and booleans 0 or 1. Server timestamps are stored exactly as received.

```sql
-- Every statement runs inside one BEGIN IMMEDIATE … COMMIT, with user_version set last.
CREATE TABLE meta (
  id                INTEGER PRIMARY KEY CHECK (id = 1),
  owner_id          TEXT NOT NULL UNIQUE CHECK (length(owner_id) = 36),
  created_at        TEXT NOT NULL,
  initial_sync_at   TEXT,              -- null = first download not finished: reads say "not loaded yet"
  pull_cursor       TEXT,              -- server time of the last applied pull, stored as received
  last_full_pull_at TEXT,
  last_sync_at      TEXT               -- last run that finished with nothing left to send
) STRICT;

CREATE TABLE profile (
  owner_id                       TEXT PRIMARY KEY REFERENCES meta (owner_id),
  display_name                   TEXT,
  avatar_url                     TEXT,
  home_timezone                  TEXT NOT NULL,
  timezone_mode                  TEXT NOT NULL CHECK (timezone_mode IN ('home', 'device')),
  locale                         TEXT NOT NULL,
  show_med_name_on_notifications INTEGER NOT NULL CHECK (show_med_name_on_notifications IN (0, 1)),
  grace_window_minutes           INTEGER NOT NULL CHECK (grace_window_minutes BETWEEN 1 AND 1440),
  app_role                       TEXT NOT NULL CHECK (app_role IN ('user', 'admin')),
  onboarding_completed_at        TEXT,
  version                        INTEGER NOT NULL,
  deleted_at                     TEXT,
  created_at                     TEXT NOT NULL,
  updated_at                     TEXT NOT NULL
) STRICT, WITHOUT ROWID;

CREATE TABLE medications (
  id             TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id = lower(id)),
  user_id        TEXT NOT NULL REFERENCES meta (owner_id),
  name           TEXT NOT NULL CHECK (length(name) <= 120 AND trim(name) <> ''),
  generic_name   TEXT CHECK (length(generic_name) <= 120),
  dosage_amount  REAL CHECK (dosage_amount > 0),
  dosage_unit    TEXT CHECK (length(dosage_unit) <= 20),
  form           TEXT CHECK (form IN ('tablet','capsule','liquid','inhaler','injection','patch',
                                      'drops','cream','other')),
  route          TEXT CHECK (route IN ('oral','sublingual','topical','transdermal','inhalation','injection',
                                       'ophthalmic','otic','nasal','rectal','vaginal','other')),
  instructions   TEXT CHECK (length(instructions) <= 500),
  color          TEXT,
  icon           TEXT CHECK (length(icon) <= 40),
  notes          TEXT CHECK (length(notes) <= 1000),
  start_date     TEXT CHECK (start_date IS date(start_date)),
  end_date       TEXT CHECK (end_date IS date(end_date)),
  is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  deleted_at     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  -- sync
  base_version   INTEGER CHECK (base_version >= 1),  -- server version last seen; null = never confirmed
  base_json      TEXT CHECK (base_json IS NULL OR json_valid(base_json)),
  local_revision INTEGER NOT NULL DEFAULT 1 CHECK (local_revision >= 1),
  changed_at     TEXT NOT NULL,                      -- phone time of the last local change
  CHECK (end_date >= start_date),
  CHECK ((base_version IS NULL) = (base_json IS NULL))
) STRICT;

CREATE TABLE medication_schedules (
  id             TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id = lower(id)),
  medication_id  TEXT NOT NULL REFERENCES medications (id),
  user_id        TEXT NOT NULL REFERENCES meta (owner_id),
  frequency_type TEXT NOT NULL CHECK (frequency_type IN ('daily', 'weekly', 'interval_days')),
  interval_days  INTEGER CHECK (interval_days BETWEEN 1 AND 90),
  days_of_week   TEXT CHECK (days_of_week IS NULL OR
                   (json_valid(days_of_week) AND json_array_length(days_of_week) BETWEEN 1 AND 7)),
  timezone_mode  TEXT NOT NULL CHECK (timezone_mode IN ('home', 'device')),
  timezone       TEXT NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64),
  start_date     TEXT NOT NULL CHECK (start_date IS date(start_date)),
  end_date       TEXT CHECK (end_date IS date(end_date)),
  is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  effective_from TEXT NOT NULL,
  deleted_at     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  -- sync: covers the schedule and all its slots
  base_version   INTEGER CHECK (base_version >= 1),
  base_json      TEXT CHECK (base_json IS NULL OR json_valid(base_json)),
  local_revision INTEGER NOT NULL DEFAULT 1 CHECK (local_revision >= 1),
  changed_at     TEXT NOT NULL,
  CHECK (end_date >= start_date),
  CHECK ((interval_days IS NOT NULL) = (frequency_type = 'interval_days')
     AND (days_of_week IS NOT NULL) = (frequency_type = 'weekly')),
  CHECK ((base_version IS NULL) = (base_json IS NULL))
) STRICT;

CREATE TABLE schedule_slots (
  id             TEXT PRIMARY KEY NOT NULL CHECK (length(id) = 36 AND id = lower(id)),
  schedule_id    TEXT NOT NULL REFERENCES medication_schedules (id),
  user_id        TEXT NOT NULL REFERENCES meta (owner_id),
  local_time     TEXT NOT NULL CHECK (local_time GLOB '[0-2][0-9]:[0-5][0-9]' AND local_time < '24:00'),
  label          TEXT CHECK (length(label) <= 60),
  sort_order     INTEGER NOT NULL DEFAULT 0,
  is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  effective_from TEXT NOT NULL,
  version        INTEGER NOT NULL DEFAULT 1,         -- the server's; the schedule's version is what is checked
  deleted_at     TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
) STRICT;

CREATE TABLE outbox (
  op_id            TEXT PRIMARY KEY NOT NULL,
  owner_id         TEXT NOT NULL REFERENCES meta (owner_id),
  entity_type      TEXT NOT NULL CHECK (entity_type IN ('medication', 'schedule')),
  entity_id        TEXT NOT NULL,
  medication_id    TEXT NOT NULL REFERENCES medications (id),  -- groups and orders related work
  operation        TEXT NOT NULL CHECK (operation IN ('CREATE','UPDATE','ARCHIVE','RESTORE','DELETE')),
  state            TEXT NOT NULL DEFAULT 'pending'
                     CHECK (state IN ('pending', 'in_flight', 'conflict', 'failed')),
  expected_version INTEGER,                                    -- null = the server has no such record
  -- The last request whose result isn't settled, frozen when it was sent.
  sent_step        TEXT CHECK (sent_step IN ('save', 'archive', 'delete')),
  sent_revision    INTEGER,
  sent_payload     TEXT CHECK (sent_payload IS NULL OR json_valid(sent_payload)),
  sent_at          TEXT,
  ever_sent        INTEGER NOT NULL DEFAULT 0 CHECK (ever_sent IN (0, 1)),
  attempts         INTEGER NOT NULL DEFAULT 0,
  next_attempt_at  TEXT,
  last_error       TEXT CHECK (last_error IN ('network','auth','permission','invalid','conflict',
                                              'unavailable','unknown')),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  UNIQUE (entity_type, entity_id),
  CHECK ((sent_at IS NULL) = (sent_payload IS NULL)
     AND (sent_at IS NULL) = (sent_revision IS NULL)
     AND (sent_at IS NULL) = (sent_step IS NULL)),
  CHECK (state <> 'in_flight' OR sent_at IS NOT NULL)
) STRICT;

CREATE TABLE conflicts (
  entity_type    TEXT NOT NULL CHECK (entity_type IN ('medication', 'schedule')),
  entity_id      TEXT NOT NULL,
  owner_id       TEXT NOT NULL REFERENCES meta (owner_id),
  medication_id  TEXT NOT NULL REFERENCES medications (id),
  kind           TEXT NOT NULL CHECK (kind IN ('both_edited', 'edited_here_deleted_there',
                                               'deleted_here_edited_there', 'second_schedule')),
  base_json      TEXT CHECK (base_json IS NULL OR json_valid(base_json)),
  local_json     TEXT NOT NULL CHECK (json_valid(local_json)),   -- mine when the conflict was found
  server_json    TEXT NOT NULL CHECK (json_valid(server_json)),  -- newest server version
  server_version INTEGER NOT NULL,
  detected_at    TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (entity_type, entity_id)
) STRICT, WITHOUT ROWID;

-- The same two uniqueness rules as the server, plus indexes for the foreign keys.
CREATE UNIQUE INDEX schedules_one_current ON medication_schedules (medication_id) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX slots_one_per_time ON schedule_slots (schedule_id, local_time)
  WHERE is_active = 1 AND deleted_at IS NULL;
CREATE INDEX schedules_medication ON medication_schedules (medication_id);
CREATE INDEX slots_schedule ON schedule_slots (schedule_id);
CREATE INDEX outbox_medication ON outbox (medication_id);
CREATE INDEX conflicts_medication ON conflicts (medication_id);

-- The file can never change owner. With the foreign keys above, no row can belong to anyone else.
CREATE TRIGGER meta_owner_fixed BEFORE UPDATE OF owner_id ON meta
  WHEN NEW.owner_id <> OLD.owner_id BEGIN SELECT RAISE(ABORT, 'owner is fixed'); END;
```

| Table | Primary key | Foreign keys | Unique | Owner | Version | Soft delete |
| --- | --- | --- | --- | --- | --- | --- |
| `meta` | `id` (always 1) | — | `owner_id` | **Is** the owner; can't be changed | `PRAGMA user_version` for the file | — |
| `profile` | `owner_id` | `meta` | — | `owner_id` | `version` (server's) | Server's value, informative |
| `medications` | `id` | `meta` | — | `user_id` | `base_version`, `local_revision` | `deleted_at` |
| `medication_schedules` | `id` | `medications`, `meta` | One current per medication | `user_id` | Same, covering its slots | `deleted_at` |
| `schedule_slots` | `id` | `medication_schedules`, `meta` | One current per time | `user_id` | Covered by the schedule | `deleted_at` |
| `outbox` | `op_id` | `medications`, `meta` | One per record | `owner_id` | `expected_version`, `sent_revision` | Row removed when confirmed |
| `conflicts` | Record type and ID | `medications`, `meta` | One per record | `owner_id` | `server_version` | Row removed when resolved |

**Fit with Supabase**

- Limits, allowed values and pattern rules match the Phase 3 and 4 checks. `color` has no format check here; the app can't edit it.
- SQLite counts text length slightly differently from Postgres for unusual characters. The form checks come first, and a server refusal is handled as `failed`, not lost.
- "At least one time" can't be a SQLite constraint. The local repository refuses a save without times, as the form already does.
- Nothing uses cascading deletes, so a mistake can't silently remove related rows.
- `updated_at` and `created_at` hold phone time until the server confirms the record.

**Keeping deleted rows.** A deleted row stays until the server confirms it, then 30 days. It is removed only if nothing waits or conflicts for that medication. A record that was never sent is removed at once.

**Later phases** add `dose_logs` as another table and outbox type. Slots and schedules are never physically replaced by a download, so dose records will be able to refer to them.

## 4. Transactions

### 4.1 One connection, one queue

The database module is the only code that can reach the connection. It offers three functions: `read(fn)`, `write(fn)` and `close()`. All of them go through one queue, so one job finishes before the next starts.

```ts
// Sketch
let tail: Promise<unknown> = Promise.resolve();
const enqueue = <T>(job: () => Promise<T>) => {
  const run = tail.then(job);
  tail = run.catch(() => undefined);
  return run;
};
const write = <T>(fn: (tx: Tx) => Promise<T>) =>
  enqueue(async () => {
    await db.execAsync('BEGIN IMMEDIATE');
    try {
      const result = await fn(tx);
      await db.execAsync('COMMIT');
      return result;
    } catch (e) {
      await db.execAsync('ROLLBACK').catch(() => undefined);
      throw e;
    }
  });
```

Rules, checked by tests and by lint where possible:

1. Only `src/data/local/` imports `expo-sqlite`. The Phase 1 Settings test keeps its own file until it is removed in step 7.
2. `tx` works only while its job runs. Using it later throws.
3. No network call, timer or reminder work inside a transaction.
4. A job can't start another job and wait for it, which would wait forever. This throws in development.

### 4.2 Why these calls are safe in `expo-sqlite` 58.0.19

| Call | Behaviour | Used? |
| --- | --- | --- |
| `withTransactionAsync` | Documented: other queries can slip into the transaction [Code] | No |
| `withExclusiveTransactionAsync` | Opens a new connection and sends `BEGIN` before our code [Code]. Turning foreign keys on after `BEGIN` does nothing (Gate 1 test) | No |
| `execAsync('BEGIN IMMEDIATE')`, `runAsync`, `getAllAsync` on one connection | Plain statements on that connection, run in the order the queue sends them | **Yes** |
| `openDatabaseAsync(name, { useNewConnection: true })` | A connection that no other code in the app can share [Code] | **Yes** |

Safety comes from the queue, not from the library. `BEGIN IMMEDIATE` also takes the write lock at the start, so a job can't fail halfway because it can't get the lock.

### 4.3 Opening a file

1. Check that the user ID is a valid UUID, then build the name `meditrack-<user id>.db`.
2. Open it and set, outside any transaction: `foreign_keys = ON`, `journal_mode = WAL`, `synchronous = FULL`, `secure_delete = ON`, `busy_timeout = 5000`.
3. Read `foreign_keys` back. Stop if it isn't 1.
4. Read `user_version`. Newer than the app → stop with "Update MediTrack". Older → upgrade.
5. New file → create the tables and the owner row in the same transaction.
6. Compare `meta.owner_id` with the signed-in user. Different → close it and report an error. Never read further, repair or delete.
7. Put `in_flight` entries back to `pending`, keeping their frozen copy.

`FULL` is chosen so that a confirmed save survives the phone losing power. Saves are rare, so the cost is small.

### 4.4 Changing something

One transaction contains all of these, or none:

1. Read the row and check the version the screen was editing.
2. Apply the change and the same side effects the server has: archive pauses the schedule, delete removes it, restore doesn't resume it.
3. Set `changed_at`, raise `local_revision`, and set `effective_from` if the timing changed or the schedule resumed (the Phase 4 rule).
4. Recalculate the outbox entry (section 5).

After the commit, in this order: refresh the queries (which updates reminders), then ask for a sync.

### 4.5 When something fails

| Failure | Result |
| --- | --- |
| A statement or the outbox step fails | Everything is undone; the screen says it wasn't saved and keeps what was typed [Tested: both undone] |
| App killed inside a transaction | SQLite discards it on the next opening [Tested with a killed process] |
| App killed after commit, before refresh | Reminders catch up at the next start, as today |
| Disk full | The save fails and is undone. Earlier data is safe |
| An upgrade fails or is interrupted | Each step and its version number are one transaction, so the file stays at the old version [Tested] and is tried again next time. After an error the app shows "Couldn't open your data" with **Try again**. Nothing is deleted and reminders already set stay |

Each upgrade ends with `PRAGMA foreign_key_check` before it commits.

## 5. Outbox

### 5.1 What an entry means

One entry per medication and one per schedule (with its slots). After every local change the app compares the row with `base_json`, the last server version:

| Comparison | Entry |
| --- | --- |
| No base, not deleted | `CREATE` |
| Same as base | Entry removed, unless a sent request is unsettled |
| Deleted here | `DELETE` |
| Only active changed | `ARCHIVE` or `RESTORE`; for a schedule, `UPDATE` |
| Anything else | `UPDATE` |
| No base, deleted here, **never sent** | Record and entry physically removed |

`operation` is a label for ordering and the status screen. What is actually sent is always worked out from the row and its base, so an old payload can't be replayed.

| Field | Meaning |
| --- | --- |
| `op_id` | Identifies this work until it is confirmed. Edits made while it is uploading get a new ID afterwards |
| `expected_version` | `base_version` when sent |
| `sent_*` | The exact request whose result isn't known yet |
| `ever_sent` | Whether the server might know this record |

The server doesn't store `op_id`. Repeats are safe because of the phone's own record IDs, the version check, and comparing content with the frozen copy. `op_id` and `sent_revision` are used to reject replies that belong to something older.

### 5.2 Lifecycle

| From | Event | To |
| --- | --- | --- |
| — | Local change | `pending` |
| `pending` | Edited again | `pending`, same `op_id` |
| `pending` | Sent. The frozen copy is saved **before** the request leaves | `in_flight` |
| `in_flight` | Confirmed, not edited since | Entry removed; row takes the server's values |
| `in_flight` | Confirmed, but edited since or more steps remain | `pending`, new base, new `op_id` |
| `in_flight` | No answer, timeout, 5xx | `pending`, frozen copy kept, retry time set |
| `in_flight` | App killed | `pending` at next start, frozen copy kept |
| `in_flight` | Server has moved on and differs | `conflict` |
| `in_flight` | Refused as invalid or not allowed | `failed` |
| `conflict` | User decides | `pending` or removed |
| `failed` | User edits it, or taps **Try again** | `pending` |
| `failed` | User discards the change | Row returns to the base; entry removed |

**Settling an unknown result.** If a frozen copy exists, the app reads the server's record before sending anything else:

- It equals the frozen copy → it had arrived. The base moves forward and newer local edits stay waiting.
- It is still at the old version → it hadn't arrived. The *current* row is sent, not the old copy.
- Anything else → conflict rules (section 7).

### 5.3 Required cases

| Case | Result |
| --- | --- |
| Create, edit, edit | One create with the final details |
| Create, delete, never sent | Nothing is sent; nothing remains |
| Create, sent without an answer, delete | Read the server. If it arrived, delete it. If not, keep the local deleted row for 30 days; should the late create still appear in a download, it is deleted then |
| Edit, delete | One delete |
| Archive, restore before syncing | Medication: nothing. Schedule: one pause, because restoring doesn't resume it |
| Edit while uploading | The frozen copy finishes; the newer edit is sent next, against the new version |
| Answer lost | Settled as above; no duplicate and no false conflict |
| Killed after sending | Same as answer lost |
| Repeated retries | Same record ID and expected version. At most one can succeed [Tested: of four simultaneous saves one won and three got 409] |
| Schedule deleted, then added | Two records. The old one is deleted first; the new one waits until that is confirmed |
| Medication deleted with a waiting schedule | Schedule entry removed; one medication delete. The server deletes its schedule |
| Old answer arrives late | Ignored unless `op_id` and `sent_revision` both match |

**No stale operation can overwrite a newer edit:** the row is written from a server answer only if its `local_revision` still equals `sent_revision`.

### 5.4 Order, and archiving without false conflicts

For each medication, oldest waiting change first:

1. Medication create, edit or restore
2. Delete the old schedule
3. Create or edit the schedule, including paused or active
4. Archive the medication
5. Delete the medication (nothing else is sent for it)

Why archive comes fourth: a schedule with its own waiting edit is sent already paused, so archiving then has nothing left to pause on the server and its version doesn't move again.

Two cases remain:

- **The only schedule change is the pause caused by archiving.** Step 3 is skipped; the archive does it.
- **The schedule was edited again around the same moment.** After an archive is confirmed, the app reads the schedule in the same step. If its version is exactly one higher **and its `updated_at` equals the medication's**, our archive caused it and the base moves forward. Both are written in one server transaction, so the timestamps are identical [Tested]. A change from another device can't share that timestamp in practice, and anything else goes to the conflict rules.

## 6. Sync engine

### 6.1 States

| State | Meaning | Leaves when |
| --- | --- | --- |
| `IDLE` | Not run yet since the app opened | A trigger |
| `SYNCING` | Running | It ends |
| `SUCCESS` | Finished, nothing waiting | A change or trigger |
| `RETRY_PENDING` | No connection or a temporary failure. A `reason` of `offline`, `server` or `auth` decides the wording | Timer, connection or sign-in |
| `CONFLICT` | Finished; at least one decision is needed | It is resolved |
| `FAILED` | Finished; at least one change was refused, or the local file can't be used | User acts |

If several apply, the order is SYNCING, FAILED, CONFLICT, RETRY_PENDING, SUCCESS. Apart from `IDLE` and `SYNCING`, the state is worked out from the stored tables, so a restart doesn't hide a problem.

### 6.2 A run

1. **Start.** If a run is active, note "run again" and return. Several requests become one extra run.
2. **Identify.** Get a valid token. Its user must equal the file's owner.
3. **Push.** For each medication, do the steps in 5.4. Before each: check the run hasn't been cancelled, then save the frozen copy, then send.
4. **Pull.** Call `pull_changes` with the saved cursor, or with none for a full pull.
5. **Check** that the answer's `user_id` equals the file's owner and its shape is valid. Otherwise discard it all.
6. **Apply** in one transaction, including the new cursor.
7. **Refresh** screens and reminders if anything changed.
8. If work remains and wasn't blocked, run again.

Push comes first so that our own changes come back as already known. It is safe because every push is version-checked.

### 6.3 When it runs

App start, return to the app, connection restored, sign-in, each local change, **Sync now**, and retry timers. `expo-network` is only a hint to try sooner; the result of the request decides whether we are offline. **Only while the app is open. No background sync is promised.**

### 6.4 Failures and retries

| Answer | Class | Action |
| --- | --- | --- |
| No connection, 15 s timeout | Temporary | Stop the run and wait |
| 5xx, 408, 429, or database codes 40001, 40P01, 55P03, 57014 | Temporary | Skip that medication, continue. Stop after two in a row |
| 401, expired token | Sign-in | Refresh once. If still refused, pause with `reason: auth`. Attempts are not counted |
| 409, or an update that matched nothing | Version | Read the record and apply section 7 |
| 400 with code 22xxx or 23xxx, 403 | Permanent | `failed`. Exception: "medication is not active" first triggers a pull, as another device probably archived it |
| Unrecognised | Temporary, up to 8 tries | Then `failed` |

Wait time: 5 s, doubling to at most 5 minutes, multiplied by a random 0.5 to 1. A manual sync, a restored connection or reopening the app ignores the wait. Temporary failures never expire.

### 6.5 Full, incremental and paging

- **Full** on first use, at least every 24 hours when syncing, after a repair, and after resolving a conflict. Otherwise **incremental**.
- **Cursor:** the server's own `server_time`. The server re-reads the 5 minutes before it, because a change is stamped when its transaction begins but visible only when it ends. A change missed by one pull was caught by the next. [Tested]
- **No paging, on purpose.** One answer is one consistent snapshot: a schedule can't arrive without its medication, or half updated. The API's 1,000-row limit doesn't apply. 3,000 medications with 9,000 times came back in about 0.6 s and 7 MB on this PC [Tested]. That is far beyond expected use; a phone will be slower and will be measured.
- If a user ever outgrows it, the call fails with a timeout, not a silently shortened list. Paging would be added then.
- **Missing rows mean nothing.** If a full pull lacks a record the phone has, the record is kept and a count is logged. Only an explicit `deleted_at` deletes.

### 6.6 Applying a pull

One transaction: deletions first, then medications, then schedules with slots, then profile and cursor. For each record:

| Local record | Server version | Action |
| --- | --- | --- |
| Unknown | Current | Insert |
| Unknown | Deleted | Ignore |
| No waiting change | Higher | Replace, deletions included |
| No waiting change | Same or lower | Ignore |
| **Waiting change** | Same as base | **Ignore: the local row is never touched** |
| **Waiting change** | Higher | Apply section 7 to the base and conflict record only |
| In conflict | Higher | Update the server copy in `conflicts` |
| Deleted here, never confirmed | Current | Send the delete, if the content is ours; otherwise a conflict |

- Slots are first all marked inactive, then written, so swapped times don't collide. [Tested]
- A schedule is never made active under a medication that is archived or deleted here.
- A clean local schedule and a new one for the same medication: the old one's deletion is in the same snapshot and is applied first.
- If applying fails, everything is undone, the cursor included, and the next run downloads it again.

### 6.7 Switching accounts during a sync

- Each run has its own cancel signal, database handle and Supabase client. **That client carries the first account's token explicitly.** Without this, a request sent just after a switch would carry the *new* user's token, and the server would save the medicine under the wrong person. `supabase-js` keeps an explicit token. [Tested with the installed version]
- On a switch: cancel the run, wait for the current database job, close the file, then open the other one.
- A late answer finds a cancelled run and a closed file, so it can't write anywhere. The request stays unsettled and is resolved when that account returns.

## 7. Conflicts

### 7.1 Detection

When the server's version is higher than the base:

1. Same content as the frozen copy → our own change. Not a conflict.
2. Same content as what the user wants now → already agreed. Not a conflict.
3. Our own archive (section 5.4) → not a conflict.
4. Otherwise → conflict.

"Content" is every field the user can set, plus active and deleted, and for schedules each slot's ID, time, label and order. Server-set times and version numbers are ignored.

In one transaction the app saves the base, our version and the server's version in `conflicts`, and marks the entry `conflict`. The live row isn't changed. The user can keep editing it meanwhile. `local_json` preserves what we had at detection; resolving uses the live row.

**Nothing is merged automatically**, schedule times least of all.

### 7.2 Cases

| Case | Kind | Use the other version | Keep mine |
| --- | --- | --- | --- |
| Medication edited in both places | `both_edited` | Row becomes the server's | Sent again against the server's version |
| Schedule edited in both places | `both_edited` | Row and slots become the server's | Same, keeping my slot IDs |
| Both devices added a schedule | `second_schedule` | Mine is removed; theirs is added | Theirs is deleted on the server, then mine is created |
| Edited here, deleted there | `edited_here_deleted_there` | Deleted here too | **Saved as new**, with new medication, schedule and slot IDs, because deletion is final |
| Deleted here, edited there | `deleted_here_edited_there` | Comes back, with its schedule | Deleted, against the new version |
| Archived here, medication edited there | `both_edited` | Stays active, with their edit | Archived, with my details |
| Archived here, only its **schedule** edited there | None | — | The archive pauses the edited schedule. Both survive |
| Schedule edited here, medication archived there | None if the schedule is paused or sent paused. If mine is active, the server refuses it: `both_edited` | Paused, as on the server | Offered as "Restore the medication and use my schedule" |
| Schedule replaced there while edited here | `both_edited`, showing their new schedule | Mine is removed; theirs is added | Theirs is deleted; mine is created with new IDs |

While a medication has a conflict, its later steps (schedule, archive, delete) wait. Other medications continue.

For medications there is a third choice, **Combine by hand**: the edit form opens with my values and the differences listed, as today's conflict notice does.

### 7.3 If things change again

- **The server changes while the choice is on screen.** The screen refreshes and says so. The choice is tied to the server version that was shown; if it no longer matches, nothing happens and the user chooses again.
- **The server changes just after the choice.** "Keep mine" is an ordinary version-checked send, so it produces a new conflict with the newer version. There is no forced write anywhere.
- **The app is killed while resolving.** The choice is one transaction: done or not done.

### 7.4 Reminders during a conflict

This phone keeps reminding from its own version, and a notice appears on Today and on the medication. **A risk to accept knowingly:** if a medication was stopped on another device but edited on this one, this phone goes on reminding until the user decides. The notice therefore says it plainly: "You archived this on another device. This phone is still reminding you."

## 8. Supabase migration

Proposed file: `20261217120000_sync.sql`. **Not added to `supabase/migrations` and not applied.**

```sql
-- MediTrack — Phase 6: server rules and functions for offline sync.
-- Adds objects only. No existing table, column, policy, function or trigger is
-- changed, and no row is rewritten. `save_medication_schedule` stays for
-- installed apps that don't sync yet.

-- ---------------------------------------------------------------------------
-- 1. Medications: the version rule and final deletion that schedules already
--    have. Runs before medications_touch_updated_at (triggers fire in name order).
-- ---------------------------------------------------------------------------
create function public.check_medication_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.deleted_at is not null then
    raise exception 'medication is deleted' using errcode = 'PT409';
  end if;
  if new.version is distinct from old.version + 1 then
    raise exception 'version must increase by exactly 1' using errcode = 'PT409';
  end if;
  if new.deleted_at is not null then
    new.deleted_at := now();
  end if;
  return new;
end;
$$;

create trigger medications_check_write
  before update on public.medications
  for each row execute function public.check_medication_write();

-- ---------------------------------------------------------------------------
-- 2. Schedules: one current schedule per medication, paused ones included.
-- ---------------------------------------------------------------------------
create unique index medication_schedules_one_current_idx
  on public.medication_schedules (medication_id) where deleted_at is null;

-- A current schedule has at least one time. Checked at commit, because a
-- schedule is written before its slots. Slots can't change without their
-- schedule (Phase 4), so checking on the schedule is enough.
create function public.check_schedule_has_slot()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if exists (select 1 from public.medication_schedules s where s.id = new.id and s.deleted_at is null)
     and not exists (
       select 1 from public.schedule_slots t
       where t.schedule_id = new.id and t.is_active and t.deleted_at is null
     ) then
    raise exception 'a schedule needs at least one time' using errcode = '23514';
  end if;
  return null;
end;
$$;

create constraint trigger medication_schedules_has_slot
  after insert or update on public.medication_schedules
  deferrable initially deferred
  for each row execute function public.check_schedule_has_slot();

-- ---------------------------------------------------------------------------
-- 3. When a change counts from. sync_medication_schedule leaves the allowed
--    times in a setting that lasts for its transaction: {"<row id>": "<time>"}.
--    Without it (installed apps, direct updates) Phase 4's now() stands.
--    Runs after …_check_write and before …_touch_updated_at (name order).
-- ---------------------------------------------------------------------------
create function public.apply_schedule_change_time()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_at timestamptz := (nullif(current_setting('meditrack.effective_from', true), '')::jsonb
                       ->> new.id::text)::timestamptz;
begin
  if v_at is not null then
    new.effective_from := least(v_at, now());
  end if;
  if tg_op = 'UPDATE' and new.deleted_at is not null then
    new.deleted_at := now();
  end if;
  return new;
end;
$$;

create trigger medication_schedules_client_time
  before insert or update on public.medication_schedules
  for each row execute function public.apply_schedule_change_time();
create trigger schedule_slots_client_time
  before insert or update on public.schedule_slots
  for each row execute function public.apply_schedule_change_time();

-- ---------------------------------------------------------------------------
-- 4. Saves a schedule, its paused state and all its times, or nothing.
--    p_expected_version null = create; otherwise the version the edit was based on.
--    p_slots = [{"id", "local_time", "label", "effective_from"}] in display order.
--    effective_from (here and in p_slots) is optional: sent only when the timing
--    changed on the phone. Accepted from the schedule's last server change
--    (90 days back for a new one) up to now; anything else moves to the nearer limit.
-- ---------------------------------------------------------------------------
create function public.sync_medication_schedule(
  p_id uuid,
  p_medication_id uuid,
  p_expected_version integer,
  p_frequency_type text,
  p_interval_days integer,
  p_days_of_week smallint[],
  p_timezone_mode text,
  p_timezone text,
  p_start_date date,
  p_end_date date,
  p_is_active boolean,
  p_effective_from timestamptz,
  p_slots jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_floor timestamptz := now() - interval '90 days';
  v_result jsonb;
begin
  if jsonb_typeof(p_slots) is distinct from 'array' or jsonb_array_length(p_slots) not between 1 and 24 then
    raise exception 'a schedule needs 1 to 24 times' using errcode = '23514';
  end if;
  if (select count(distinct (e ->> 'id')::uuid) from jsonb_array_elements(p_slots) e)
     <> jsonb_array_length(p_slots) then
    raise exception 'each time needs its own id' using errcode = '23514';
  end if;

  if p_expected_version is not null then
    select s.updated_at into v_floor
      from public.medication_schedules s
      where s.id = p_id and s.medication_id = p_medication_id
        and s.version = p_expected_version and s.deleted_at is null
      for update;
    if not found then
      raise exception 'schedule changed or no longer exists' using errcode = 'PT409';
    end if;
  else
    -- Phase 4 checks the medication only for active schedules. The lock makes a
    -- simultaneous delete wait, so it can't miss a schedule added here.
    perform 1 from public.medications m
      where m.id = p_medication_id and m.deleted_at is null
      for share;
    if not found then
      raise exception 'medication does not exist' using errcode = '23514';
    end if;
    if exists (
      select 1 from public.medication_schedules s
      where s.medication_id = p_medication_id and s.deleted_at is null
    ) then
      raise exception 'medication already has a schedule' using errcode = 'PT409';
    end if;
  end if;

  perform set_config('meditrack.effective_from', (
    select coalesce(jsonb_object_agg(x.id::text, greatest(x.at, v_floor)), '{}'::jsonb)::text
    from (
      select p_id as id, p_effective_from as at
      union all
      select (e ->> 'id')::uuid, (e ->> 'effective_from')::timestamptz from jsonb_array_elements(p_slots) e
    ) x
    where x.at is not null
  ), true);

  if p_expected_version is null then
    insert into public.medication_schedules
      (id, medication_id, frequency_type, interval_days, days_of_week, timezone_mode, timezone,
       start_date, end_date, is_active)
    values
      (p_id, p_medication_id, p_frequency_type, p_interval_days, p_days_of_week, p_timezone_mode, p_timezone,
       p_start_date, p_end_date, p_is_active);
  else
    update public.medication_schedules s
      set frequency_type = p_frequency_type,
          interval_days = p_interval_days,
          days_of_week = p_days_of_week,
          timezone_mode = p_timezone_mode,
          start_date = p_start_date,
          end_date = p_end_date,
          is_active = p_is_active,
          version = p_expected_version + 1
      where s.id = p_id;
  end if;

  update public.schedule_slots t
    set deleted_at = now(), version = t.version + 1
    where t.schedule_id = p_id and t.deleted_at is null
      and t.id not in (select (e ->> 'id')::uuid from jsonb_array_elements(p_slots) e);

  -- Several offline edits can add up to "08:00 and 09:00 swapped". Free a time
  -- first when another slot is moving onto it.
  update public.schedule_slots t
    set is_active = false, version = t.version + 1
    from jsonb_array_elements(p_slots) mine
    where t.schedule_id = p_id and t.deleted_at is null and t.is_active
      and (mine ->> 'id')::uuid = t.id and (mine ->> 'local_time')::time <> t.local_time
      and exists (
        select 1 from jsonb_array_elements(p_slots) other
        where (other ->> 'id')::uuid <> t.id and (other ->> 'local_time')::time = t.local_time
      );

  update public.schedule_slots t
    set local_time = n.local_time, label = n.label, sort_order = n.sort_order, is_active = true,
        version = t.version + 1
    from (
      select (e ->> 'id')::uuid as id, (e ->> 'local_time')::time as local_time,
             e ->> 'label' as label, (o - 1)::integer as sort_order,
             (e ->> 'effective_from') is not null as retimed
      from jsonb_array_elements(p_slots) with ordinality as x (e, o)
    ) n
    where t.id = n.id and t.schedule_id = p_id and t.deleted_at is null
      and (n.retimed or (t.local_time, t.label, t.sort_order, t.is_active)
             is distinct from (n.local_time, n.label, n.sort_order, true));

  insert into public.schedule_slots (id, schedule_id, local_time, label, sort_order)
    select (e ->> 'id')::uuid, p_id, (e ->> 'local_time')::time, e ->> 'label', (o - 1)::integer
    from jsonb_array_elements(p_slots) with ordinality as x (e, o)
    where not exists (
      select 1 from public.schedule_slots t
      where t.id = (e ->> 'id')::uuid and t.schedule_id = p_id and t.deleted_at is null
    );

  perform set_config('meditrack.effective_from', '', true);

  select to_jsonb(s) || jsonb_build_object('slots', (
      select coalesce(jsonb_agg(to_jsonb(t) order by t.local_time, t.id), '[]'::jsonb)
      from public.schedule_slots t where t.schedule_id = s.id
    ))
    into v_result
    from public.medication_schedules s where s.id = p_id;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Everything the caller owns that changed since p_since (null = everything),
--    deleted rows included. One statement reads it all, so the parts always
--    belong together and the API's row limit doesn't apply.
--    p_since is the `server_time` received last time.
-- ---------------------------------------------------------------------------
create function public.pull_changes(p_since timestamptz default null)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  -- Re-reads 5 minutes: a change is stamped when its transaction starts but
  -- seen only when it ends. API transactions last seconds (8 s per statement).
  v_since timestamptz := p_since - interval '5 minutes';
  v_result jsonb;
begin
  if auth.uid() is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'user_id', auth.uid(),
    'server_time', now(),
    'full', p_since is null,
    'profile', (select to_jsonb(p) from public.profiles p where p.id = auth.uid()),
    'medications', (
      select coalesce(jsonb_agg(to_jsonb(m) order by m.id), '[]'::jsonb)
      from public.medications m
      where m.user_id = auth.uid() and (v_since is null or m.updated_at >= v_since)
    ),
    'schedules', (
      select coalesce(jsonb_agg(to_jsonb(s) || jsonb_build_object('slots', (
          select coalesce(jsonb_agg(to_jsonb(t) order by t.local_time, t.id), '[]'::jsonb)
          from public.schedule_slots t where t.schedule_id = s.id
        )) order by s.id), '[]'::jsonb)
      from public.medication_schedules s
      where s.user_id = auth.uid() and (v_since is null or s.updated_at >= v_since)
    )
  ) into v_result;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- Privileges: nothing by default, then the minimum.
-- ---------------------------------------------------------------------------
revoke all on function public.check_medication_write() from authenticated, anon, public;
revoke all on function public.check_schedule_has_slot() from authenticated, anon, public;
revoke all on function public.apply_schedule_change_time() from authenticated, anon, public;
revoke all on function public.sync_medication_schedule(
  uuid, uuid, integer, text, integer, smallint[], text, text, date, date, boolean, timestamptz, jsonb
) from authenticated, anon, public;
revoke all on function public.pull_changes(timestamptz) from authenticated, anon, public;

grant execute on function public.sync_medication_schedule(
  uuid, uuid, integer, text, integer, smallint[], text, text, date, date, boolean, timestamptz, jsonb
) to authenticated;
grant execute on function public.pull_changes(timestamptz) to authenticated;
-- A schedule added and paused offline is created paused.
grant insert (is_active) on public.medication_schedules to authenticated;
```

### 8.1 Functions

All five run with the caller's rights (`SECURITY INVOKER`), so grants and row-level security apply. All pin `search_path` to empty and name every object in full. [Tested: none is `SECURITY DEFINER`]

| Function | Who can run it | Ownership | All or nothing | Errors |
| --- | --- | --- | --- | --- |
| `check_medication_write` | Trigger only | Row already passed the update policy | Refuses the statement | `PT409` → HTTP 409 |
| `check_schedule_has_slot` | Trigger only, at commit | Same | Undoes the whole transaction | `23514` → HTTP 400 |
| `apply_schedule_change_time` | Trigger only | Same | Part of the write | `22007` if the time can't be read |
| `sync_medication_schedule` | `authenticated` | New rows take the owner from the session. Rows of others can't be seen, so they count as missing. The foreign key needs the same owner for medication and schedule | One transaction: schedule, pause and all times | `PT409` stale or already has one · `23505` taken ID or time · `23514` invalid or medication not active |
| `pull_changes` | `authenticated` | Filters by `auth.uid()` as well as row-level security; returns `user_id` for the phone to check | One read-only statement | `42501` if not signed in |

### 8.2 Points worth reviewing

- **The setting `meditrack.effective_from`** passes allowed times to the triggers for one transaction. It can't be set through the API [Tested], and the trigger limits it to now regardless. The column itself stays unwritable. [Tested]
- **Limits on the claimed time:** up to now; not before the schedule's last server change; 90 days back for a new schedule. [Tested] A longer offline period loses the part before the limit. That only affects which past doses count as planned, and only for the user's own data.
- **Order of checks:** triggers on one table run in name order, so the new ones run between the Phase 4 check and the `updated_at` update. The names are chosen for this.
- **One new permission:** `insert (is_active)` on schedules, so a schedule that was added and paused offline is created paused.
- **Stricter for old callers:** medication updates without the next version are now refused. The installed app always sends it, and its schedule save still works [Tested].
- **Older apps can still pause, delete and edit** while new ones sync.
- Existing database tests pass unchanged. [Tested: 40 + 104]

### 8.3 Applying it, later and only with approval

1. Add the file and its tests; run them locally.
2. On `meditrack-dev`, read-only: check that no medication has two current schedules, and no current schedule lacks times. Both counts were 0 on 2026-12-17. The unique index stops the migration if the first has changed.
3. Apply it as one transaction, then run the security and performance advisors.
4. Release the app that uses it only after that. **The app needs the migration; the migration doesn't need the app.**

### 8.4 Going back

It rewrites no rows, so undoing it loses nothing. If it must be undone, a **new** migration does this; applied files are never edited:

```sql
-- Undoes the Phase 6 migration. Removes no data.
begin;
revoke insert (is_active) on public.medication_schedules from authenticated;
drop function public.pull_changes(timestamptz);
drop function public.sync_medication_schedule(
  uuid, uuid, integer, text, integer, smallint[], text, text, date, date, boolean, timestamptz, jsonb);
drop trigger schedule_slots_client_time on public.schedule_slots;
drop trigger medication_schedules_client_time on public.medication_schedules;
drop function public.apply_schedule_change_time();
drop trigger medication_schedules_has_slot on public.medication_schedules;
drop function public.check_schedule_has_slot();
drop index public.medication_schedules_one_current_idx;
drop trigger medications_check_write on public.medications;
drop function public.check_medication_write();
commit;
```

Existing checks also pass after the rollback. [Tested] Phones that sync would then fail with "function not found", treated as temporary: changes stay on the phone. Prefer a corrected forward migration whenever synced apps are in use.

## 9. Sign-in and accounts

### 9.1 Step 0: fixing offline restore

1. At start, read the library's saved session from SecureStore first. If it holds a user, the app opens as that user straight away, without waiting about 25 seconds for the network.
2. Let the library refresh in the background. Judge its answer by type:

| Answer | Meaning | App |
| --- | --- | --- |
| Session | Signed in | Normal |
| Temporary error (network or 5xx) | **Unknown, so still signed in** | Offline; keep everything |
| `SIGNED_OUT` after the user tapped Sign out | Real sign-out | Clear reminders |
| `SIGNED_OUT` without that | Server ended the session | "Session ended" (9.2) |
| No saved session, no error | Signed out | Welcome |

3. Until step 6 stores the profile, an offline start shows "You're offline. Your reminders are still set." with **Try again**, not an endless splash screen or the welcome screen.

A small record in SecureStore keeps the account ID, guest or registered, and whether the session ended. It holds no token and no email. **Tokens stay only where they are now: in SecureStore, managed by the library.**

### 9.2 Every situation

| Situation | Data | Sync | Reminders |
| --- | --- | --- | --- |
| Offline start, token valid or expired | Shown | Waits | Kept and updated |
| Valid session | Shown | Runs | Updated |
| **Registered user, session ended by the server** | Hidden until sign-in | Paused; changes kept | Kept as they are; a notice asks to sign in |
| **Guest, session ended by the server** | **Still usable on this phone** | Stopped for good, and the app says so | Kept and updated |
| Signs in again, same account | Same file opens | Waiting changes upload | Updated |
| Sign-in fails | Nothing changes | Paused | Kept |
| Guest links an account | Same user ID and file | Continues | Unchanged |
| Link refused because it belongs to another account | Nothing changes; nothing merged | Continues | Unchanged |
| Another account signs in | Its own file opens. The first is closed and unread | Only its own | Rebuilt for the new account |

Hidden means the file stays closed. Reminders don't need it: they already sit in the phone's own list, up to 30 days ahead.

### 9.3 Signing out

| | Nothing waiting | Changes or conflicts waiting |
| --- | --- | --- |
| Registered | Confirm, then delete the local file | **Sync, then sign out** · **Sign out and keep them on this phone** · **Stay signed in** |
| Guest | Warn that the account can't be opened again; offer linking; then delete the file | Same warning, naming how many changes exist only here; **Link an account** · **Delete and sign out** · **Stay signed in** |

- Order: cancel sync → close the file → clear reminders → sign out → delete the file if chosen. The file goes last, so an interruption leaves data, never a half-done deletion.
- "Nothing waiting" is checked in the database at that moment, not from what the screen shows.
- If "Sync, then sign out" can't finish, nobody is signed out and the choice is shown again.
- Sign-out will affect **this device only**. Today it signs out every device and fails offline. This is a behaviour change (decision 4).
- A kept file is opened only when its owner signs in. `SECURITY.md` §4 currently says it is wiped when someone else signs in, and would be updated. The welcome screen mentions that unsynced changes are kept, without saying whose.

## 10. Schedules and reminders

| Trigger | Path |
| --- | --- |
| Local change, online or offline | Commit → refresh `listActive()` from SQLite → existing plan and reconciler |
| Downloaded change | After the pull commits and only if something changed → same path |
| Conflict found | Nothing: the local rows didn't change |
| Conflict resolved | Same path |
| Profile downloaded with a new home zone or "show names" | Same path |

- **Unchanged files:** `domain/schedule.ts`, `domain/occurrence-id.ts`, `domain/timezone.ts`, `domain/reminder-plan.ts`, `reminder-reconciler.ts`, `notification-gateway.ts`. Notification IDs stay `med-reminder:<occurrence id>`.
- In `ReminderSync.tsx` only the source of schedules changes. Submitting `'clear'` requires a confirmed sign-out, not merely the absence of a session.

**"Not loaded yet" is not "empty".** While `initial_sync_at` is null:

- `list()` and `listActive()` report `not-ready` rather than an empty list.
- `ReminderSync` does nothing, so existing reminders stay.
- Screens show loading, or "Connect once to load your medicines" when offline.
- Saving is disabled. A guest or new user always has a connection at sign-in, so this is short.

`initial_sync_at` is written in the same transaction as the first full pull. A download that fails halfway therefore leaves it null, and **an incomplete download can't clear reminders**. A damaged or unreadable file is also `not-ready`, never empty.

## 11. Tests

Every module under `src/domain/sync` and `src/data/{local,sync}` takes its database, gateway, clock and random source as arguments, so the real code runs in each environment below.

### 11.1 Automated

| File (proposed) | Runs on | Tests |
| --- | --- | --- |
| `auth-restore.test.tsx` (step 0) | Jest | Expired token offline stays signed in and clears no reminders · expired then back online · server refusal isn't a sign-out · confirmed sign-out clears · opens without waiting for the network |
| `local-db.test.mjs` | Desktop SQLite | Every rule in section 3 · commit, undo, killed process · two overlapping saves stay separate · a read waits for the write before it · late `tx` use throws · foreign keys on after every opening |
| `local-upgrade.test.mjs` | Desktop SQLite | New file · interrupted at each statement · failing step · newer file refused · upgrade keeps rows and waiting changes · damaged file |
| `local-accounts.test.mjs` | Desktop SQLite | Wrong owner refused, file untouched · two accounts never see each other · invalid user ID refused |
| `local-repositories.test.mjs` | Desktop SQLite | Every method of both interfaces, offline · side effects of archive, restore and delete · stale form refused · undo when the outbox fails · `not-ready` |
| `outbox.test.mjs` | Node | Each row of 5.1 to 5.4, named after it |
| `pull-apply.test.mjs` | Desktop SQLite | Each row of 6.6 · undone with its cursor on failure · missing rows kept · wrong `user_id` discarded · swapped times |
| `conflicts.test.mjs` | Node and desktop SQLite | Each row of 7.2 both ways · change during and after the choice · killed while resolving · both versions kept until then |
| `sync_security.sql` | Disposable Postgres | The 39 new checks run for this document, plus the existing 144 |
| `sync-e2e.test.mjs` | Desktop SQLite + disposable Postgres and PostgREST | Two devices: first and incremental sync, offline then online, lost answers, killed after every step, deletions, conflicts, expired and refused tokens, account switch with a request in the air |
| `sync-random.test.mjs` | Same | Random edits, failures and syncs on two devices. Afterwards: both agree, nothing undecided was lost, every schedule follows the rules, slot IDs are unchanged. Failing seeds are printed and kept |
| `offline.test.tsx` | Jest | Offline edits show at once and update reminders · download updates reminders · conflict leaves them alone · first load clears nothing · status wording · sign-out choices |
| Existing tests | As now | All Phase 2–5 tests |

- Occurrence IDs are generated for 30 days before and after a round trip and must be identical.
- End-to-end tests start their own containers. The script refuses any address that isn't this computer, so `meditrack-dev` can't be reached.
- Docker must be running. If it isn't, the script fails rather than skipping.
- **Reporting:** results are listed as "desktop SQLite", "disposable server" or "phone", never combined.

### 11.2 On a phone

Test first on the POCO C71, then an iPhone. Fictional data only.

| # | Check |
| --- | --- |
| P1 | Same local database tests, run on the phone from a development-only Settings button: foreign keys, undo, upgrade, two overlapping saves |
| P2 | Airplane mode, wait until the token has expired, kill and reopen: still signed in, reminders still listed |
| P3 | Offline: add, edit, archive, restore, delete, schedule, pause, resume. Reminders follow |
| P4 | Kill the app and restart the phone while offline: everything is still there |
| P5 | Reconnect: everything uploads once |
| P6 | Kill during an upload, reopen: no duplicate, nothing lost |
| P7 | Edit on two devices: conflict shown, each choice works |
| P8 | Update over the installed app: reminders survive the first start, online **and** offline |
| P9 | Sign out with waiting changes, sign in as someone else, then return |
| P10 | 500 medications: time to open, save and sync |
| P11 | The main Phase 5 reminder checks, again |
| P12 | Backup: confirm the database isn't in an Android backup; see what iOS does |

## 12. Security and recovery

**This is not a claim that local storage is ready for production.** Phone encryption protects a locked, switched-off phone. It doesn't protect against someone who can unlock it, malware with full access, or a developer build.

| Topic | Today or proposed | Open |
| --- | --- | --- |
| Data at rest | Readable SQLite file in the app's private folder. `secure_delete` overwrites removed content, but flash storage may keep old copies | Encryption, below |
| Android backup | Backup is on, but the installed SecureStore rules include only shared preferences, so database files are **already left out** [Code] | Confirm on a real build (P12). Phase 5 reminders are stored in shared preferences, possibly with names. Recommend turning backup off entirely; that is a setting in `app.json` |
| iOS backup | The default folder is inside Documents, so it **is** expected in iCloud and computer backups | There is no setting for this in `expo-sqlite`. It needs a small native addition. Must be solved or accepted before an iOS release |
| Sign-out | Section 9.3 | — |
| Reinstall | Android removes the file. Registered users download again; waiting changes are lost. Guests lose everything. iOS can keep SecureStore after removal, so a session may return without its file: treated as a first download | — |
| Lost phone | Synced data is safe in the account; unsynced changes are lost. Signing out this device only means there is no remote sign-out in the app | "Sign out all devices" as a later feature |
| Damaged file | See below | — |
| Unsynced changes | Exist only on this phone until synced. The count is shown in Settings and at sign-out | — |
| Logs | Counts and error categories only, through the existing logger. Never SQL, rows, payloads or record IDs | Test that checks the output |
| Developer tools | The library registers open databases with its inspector in development. Use fictional data only | Confirm it is absent from release builds |

**Damaged file.** If SQLite reports damage, or the weekly `quick_check` fails:

1. Close it. Reminders already set stay.
2. Try to read waiting changes from it into a **new** file (`meditrack-<user id>-2.db`).
3. Download everything again.
4. Tell the user what was saved, or that some changes may be lost. The damaged file is kept until they confirm.

**Files are deleted only** after a confirmed sign-out with nothing waiting, an explicit "Delete and sign out", account deletion (later phase), or a confirmed repair. Never because of a network or server error.

**Encryption later.** `expo-sqlite` supports SQLCipher through a build setting. [Code] It needs a key in SecureStore, a conversion of existing files, and a plan for a lost key, which would make unsynced changes unreadable. It can't be tested in Expo Go.

**Before store release:** decide on encryption · settle iOS backup · confirm Android backup on a release build · app lock or hiding the app preview · test on a rooted phone · outside review of sign-out and account switching.

## 13. Implementation steps

| Step | Work | Depends on | Done when |
| --- | --- | --- | --- |
| **0** | Offline session restore | Nothing; can start first | `auth-restore` tests, all existing tests, P2 in Expo Go |
| **1** | Migration file and database tests, **locally only** | Nothing | All database checks pass |
| **2** | Local database, upgrades, accounts | — | `local-db`, `local-upgrade`, `local-accounts` |
| **3** | Pure sync rules | — | `outbox`, `conflicts` |
| **4** | Local repositories | 2, 3 | `local-repositories`, `pull-apply` |
| **5** | Engine and gateway | 1, 4 | `sync-e2e`, `sync-random` |
| **6** | Stored profile, sign-out and switching. Adds `expo-network` | 0, 5 | Account tests |
| **7** | Switch screens and reminders to local data | 6, **and the migration on `meditrack-dev`** | `offline` tests, every existing test, reminder code unchanged |
| **8** | Status, Sync section, conflict screen | 7 | Screen tests, light and dark |
| **9** | Full checks, documents, phone tests, report | 8 | Your acceptance |

Screens use Supabase until step 7, so steps 1 to 6 don't change what users see, apart from the step 0 fix and sign-out.

**Needs its own approval:** applying the migration · adding `expo-network` · changing backup in `app.json` · each cloud build · each commit and push.

**Earlier issues to resolve first:** A2, B3 and B4, all in the migration. A3, A5 and F10 are solved by the design. B1 and B2 wait for Phase 7. The unfinished Phase 5 phone checks (B12, B13, B18, B24) don't block the work, but the third build should include step 0.

## 14. Decisions needed

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Approve the local schema, outbox, sync and conflict rules? | Yes |
| 2 | Approve the migration **text**? It would be added to the repository and tested locally. Applying it is a separate approval | Yes |
| 3 | Guest whose session the server ended: keep the data usable on that phone? | Yes. Otherwise it is lost for good |
| 4 | Sign out only this device, which also works offline? | Yes |
| 5 | During a conflict, keep reminding from this phone's version, even if the medicine was stopped elsewhere? | Yes, with the plain notice in 7.4 |
| 6 | Turn Android backup off completely? | Yes. Reminder text may otherwise be backed up |
| 7 | Start with step 0 alone, then continue? | Yes |

## 15. Limits of this design

- Not proven on a phone, with `expo-sqlite`, or on the hosted project.
- Changes from another device arrive only when the app is open and online.
- Two offline timing edits become one; the first isn't kept. This matters from Phase 7 on.
- Profile settings, including the home time zone, still need a connection.
- A phone with a wrong clock can claim a wrong start time, within the server's limits.
- Server deletions are never purged today. A future purge needs its own rule, because missing rows are ignored.
- The tests were written by the same assistant as the design. A second reviewer is worthwhile, above all for sections 8 and 9.
