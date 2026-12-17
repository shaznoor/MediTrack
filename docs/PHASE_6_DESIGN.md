# Phase 6 — Offline database and sync: Gate 1 design

Date: 2026-12-17. Inspected at commit `c848633` (clean tree, same as `origin/master`).
**Status: accepted. The detailed design is [PHASE_6_GATE2_DESIGN.md](PHASE_6_GATE2_DESIGN.md), which replaces this file where they differ.** G1 is fixed and checked on a phone in Expo Go; reminders surviving it still need the next installed build.

Evidence labels: **[Code]** read in the repository or an installed library · **[Probe]** run for this report with fake data and no network · **[Remote]** read-only query of `meditrack-dev` · **[Proposed]** not built.

## 1. Summary

The app is ready for this phase in shape: screens use hooks, hooks use two repository interfaces, and the scheduling engine is pure code that accepts whatever schedules it is given. The proposal is to put SQLite behind those same interfaces and run a separate sync engine against Supabase.

Four findings shape the design:

| # | Finding | Consequence |
| --- | --- | --- |
| **G1** | **Opening the app offline after the sign-in token has expired (tokens are normally set to last an hour) is treated as signing out, and that cancels every reminder.** Present today | Fix before or at the start of Phase 6 (section 3) |
| **G2** | The database dates a schedule edit from when it *arrives*, not when it was made | An offline edit would lose the doses due in between. Needs a small server change (section 10) |
| **G3** | The "next version" rule for medications exists only in the app | A sync bug could change data without other devices noticing. Needs the migration already recommended as A2 |
| **G4** | Archiving a medication also raises its schedule's version on the server | The phone would report a conflict with its own change unless sync handles it (section 8.4) |

Eight decisions are needed; they are in section 18.

## 2. Existing architecture

| Area | Now | Evidence |
| --- | --- | --- |
| Reads and writes | Screens → TanStack Query hooks → repository → Supabase. Nothing is stored on the phone | `features/{medications,schedules}/hooks.ts` |
| Repository interfaces | `MedicationRepository` (6 methods) and `ScheduleRepository` (5), written so that a local version can replace them | `data/medication-repository.ts:41`, `data/schedule-repository.ts:58` |
| IDs | Medications, schedules and slots already get their UUID on the phone | `AddMedicationScreen.tsx`, `ScheduleScreen.tsx` |
| Concurrency | Each update names the version it expects. No match means `conflict`, carrying the server's copy | `medication-repository.ts` `write()` |
| Lost replies | Recognised by comparing content with what was sent | `matches`, `matchesInput` |
| Conflict screens | Already in Add, Edit and Schedule: load the latest, or keep mine | `EditMedicationScreen.tsx`, `ScheduleScreen.tsx` |
| Schedule save | One atomic database function for the schedule and its times | `save_medication_schedule` |
| Reminders | `listActive()` → engine → `planReminders` → reconciler → phone. Does not depend on where schedules come from | `ReminderSync.tsx` |
| State | Zustand: session, profile, theme, reminder health. TanStack Query: everything else. The cache is cleared when the user changes | `stores/`, `AppProviders.tsx` |
| Profile | Fetched at each start and kept in memory only. Time zone, "show names" and onboarding come from it | `auth-store.ts`, `profile-service.ts` |
| SQLite | `expo-sqlite` 58.0.19 installed. Used only by a Settings test button | `data/sqlite-spike.ts` |
| Connectivity | No network-state package | `package.json` |
| Web app | No medication or schedule screens or queries | `apps/web/src` |
| Remote database | The same 5 migrations as the repository. No rows break the rules proposed in section 17 | [Remote] |

The repository matches the earlier reports, apart from G1.

## 3. Finding G1: offline start cancels reminders

**What happens**

1. The app calls `getSession()` at start (`auth-store.ts`, `init`).
2. If the token has expired and there is no connection, the library returns *no session* plus a network error. The real session is still stored safely. [Probe]
3. The app ignores the error and treats "no session" as signed out.
4. `ReminderSync` treats signed out as a real sign-out and cancels everything (`ReminderSync.tsx`, `submit('clear')`). The user sees the welcome screen.

Step 2 took 25.5 seconds, all spent on the splash screen. [Probe]

| Case | Session returned | Stored session kept | Time |
| --- | --- | --- | --- |
| Valid token, offline | Yes | Yes | 0 s |
| **Expired token, offline** | **No, network error** | **Yes** | **25.5 s** |
| Expired token, server refuses it | No, sign-in error | No | 0 s |

Steps 1, 3 and 4 are read from the code, and an existing test confirms that "signed out" clears reminders. The whole chain has **not** been reproduced on a phone.

**Impact.** Reminders return once the app is opened with a connection. Until then none will fire. A guest who sees the welcome screen might also start a new guest account and lose access to the first one. The Phase 5 audit's "reminders already set are left alone when offline" holds only while the token is valid.

**Fix.** Treat a network error as "still signed in, offline", and clear only on a real sign-out. I recommend doing this first, as its own small change with tests, before the third Android build.

**Related.** With a valid token but no connection, the profile can't load and the route check waits on the splash screen indefinitely (`auth-utils.ts`, `if (!ctx.profileLoaded) return null`). Phase 6 fixes this by keeping the profile on the phone.

## 4. Proposed architecture

```
Screens → hooks (TanStack Query) → local repositories → SQLite ─→ reminders (Phase 5)
                                                          ↑↓
                                             sync engine (push, then pull)
                                                          ↑↓
                                        Supabase gateway → Supabase
```

- **Local repositories** implement the two existing interfaces. A write saves the data and its outbox entry in one transaction, then returns. Screens never wait for the network.
- **The Supabase repositories become the sync engine's gateway.** Their error classification and lost-reply handling are kept. Screens stop importing them.
- **TanStack Query stays** as the layer that re-renders screens. Its function now reads SQLite, with `networkMode: 'always'`.
- **Pure logic goes in `src/domain/sync/`**: combining edits, ordering, comparing versions, conflict rules. It has no Expo or Supabase imports, so it runs under Node's test runner.
- **No new domain types.** `Medication`, `ScheduleWithSlots`, the form schemas, `assignSlots` and the scheduling engine are reused unchanged.
- **Web preview of the mobile app** keeps using Supabase directly. SQLite's exclusive transactions aren't available on web, and the web preview is only a development aid.

## 5. Local database

**One database file per account**: `meditrack-<user id>.db`. A forgotten filter can't then show one person's medicines to another, and removing one account's data means deleting one file. Rows still carry `user_id`, and the file records its owner, which is checked on opening.

Outline only; the exact schema is Gate 2.

| Table | Holds |
| --- | --- |
| `meta` | Owner, time of last complete sync, sync position, device ID |
| `profile` | Last known profile, for starting offline. Read-only in this phase |
| `medications` | Same fields as `Medication`, plus sync columns |
| `medication_schedules` | Same fields as `MedicationSchedule`, plus sync columns |
| `schedule_slots` | Same fields as `ScheduleSlot`, including deleted ones |
| `outbox` | Changes not yet confirmed by the server (section 7) |
| `conflicts` | Both versions of anything waiting for a decision (section 9) |

Sync columns: `base_version` (the server version last seen; null if never uploaded) and `base_json` (that version's content). Whether a row has pending changes comes from the outbox.

Local constraints mirror the server: one current schedule per medication, no two current slots at the same time, and foreign keys from slot to schedule to medication. `dose_logs` can later be added as another table and outbox entity without changing these.

**Deleted rows** are kept as tombstones locally until the server confirms them, then for 30 days, matching `SECURITY.md` §7.

### Two SQLite details that matter

- `withTransactionAsync` lets other queries slip into an open transaction; the library documents this. [Code]
- `withExclusiveTransactionAsync` opens a **new connection** and runs `BEGIN` before our code. Turning foreign keys on after `BEGIN` has no effect, and an orphan row was accepted. [Probe, desktop SQLite]

So the app will use **one connection and one queue**, with `BEGIN IMMEDIATE` for each transaction and foreign keys on from opening. This is small (about 30 lines) and testable.

### Database versions

`PRAGMA user_version` with an ordered list of steps. Each step and its version number commit together, so an interrupted upgrade runs again. If a file is *newer* than the app, the app refuses to open it and says so; it never deletes it. If a file is damaged it is set aside, not deleted, and data is downloaded again. The user is told if unsynced changes may be lost.

## 6. First download

An empty local database does not mean "no medicines". If `listActive()` returned an empty list before the first download, **every existing reminder would be cancelled** when a user updates the app.

Therefore, until the first download has completed, reads return a distinct "not loaded yet" state. Reminders are left alone and screens show loading or "Connect once to load your medicines".

## 7. Outbox

**One waiting entry per medication and one per schedule, holding the full state the user wants.** Further edits update that entry in the same transaction. A long list of old edits is never replayed, so stale payloads can't overwrite newer ones.

| Column | Purpose |
| --- | --- |
| `op_id` | Stable operation ID |
| `user_id`, `entity_type`, `entity_id` | What it belongs to |
| `operation` | CREATE, UPDATE, ARCHIVE, RESTORE or DELETE; pause and resume are schedule updates |
| `payload` | Desired state |
| `expected_version` | Server version the edit was based on; null for a new record |
| `local_revision` | Rises with each local edit |
| `state` | `pending`, `in_flight`, `conflict`, `failed` |
| `attempts`, `next_attempt_at`, `last_error` | Retry details. The error is a category only, never text containing medical details |
| `created_at`, `updated_at` | When it was first made and last changed |

### Combining edits

| Before syncing, the user… | Sent to the server |
| --- | --- |
| Creates, then edits twice | One create with the final details |
| Creates, edits, then deletes | Nothing |
| Edits, then deletes | One delete |
| Archives, then restores | Medication: nothing. Its schedule stays paused, as it does today, so one pause is sent |
| Edits, then undoes the edit | Nothing |
| Removes a schedule, then adds another | Delete the old one, then create the new one |
| Deletes a medication with a pending schedule | The medication's delete only; the server removes its schedule |

"Nothing" applies only if no attempt has been sent. If a create was already in flight, a delete follows it, because the server may have received it.

### Editing while an upload is running

The uploaded copy is frozen with its `local_revision`. On success the base version moves forward. If the user has edited since, the newer state stays pending and is sent next against the new version. If the app was killed in between, `in_flight` returns to `pending` at the next start and is safe to send again.

### Order

Within one medication:

1. Medication create, edit or restore
2. Schedule delete, then create or edit, then pause or resume
3. Medication archive or delete

This order matters: the server refuses to create or resume a schedule under an archived medication. Different medications are independent, so one failure doesn't block the rest.

## 8. Sync engine

### 8.1 States

`IDLE → SYNCING → SUCCESS | RETRY_PENDING | CONFLICT | FAILED`

Status is calculated from what is stored, so it survives a restart. Only one sync runs at a time. A request during a run causes one more run afterwards.

### 8.2 When it runs

App start, returning to the app, connection restored, sign-in or account change, after each local save, "Sync now", and a retry timer while the app is open. **There is no guaranteed background sync**, and the app will not claim any.

### 8.3 One run

1. Check that the session's user owns the open database file. If not, stop.
2. **Push** waiting changes in order, each with its expected version.
3. **Pull** everything changed since the last position, deletions included.
4. Apply the pull in one local transaction, medications before schedules. Records with waiting changes are not overwritten.
5. Save the new position in that same transaction.
6. If any schedule or medication changed, refresh the screens and the reminder plan.

The account is checked again before each write. A reply that arrives after an account change is discarded.

### 8.4 Our own archive is not a conflict

Archiving a medication raises its schedule's version on the server (G4). After such an upload, the phone re-reads the schedule. It moves its base forward only if the version rose by exactly one **and** the sole difference is "paused". Anything else is a real conflict.

### 8.5 Errors

| Error | What happens |
| --- | --- |
| No connection, timeout, server error | Retry after 5 s, rising to 5 min with some randomness. Never gives up |
| Session expired | Sync pauses and changes are kept. Continues after sign-in |
| Version mismatch | Conflict (section 9) |
| Refused as invalid or not allowed | `failed`: kept, shown, and the user can edit or discard it. Not retried automatically |

### 8.6 Pull position

Positions are based on the server's `updated_at`. A slow transaction can become visible after a newer one, so each pull goes back 5 minutes and repeats are ignored by version. A full pull runs on first use and at least once a day, which repairs anything missed.

## 9. Conflicts

A conflict exists when the server has moved past the version a local edit was based on, **and** its content differs from what the user wants. If both are identical, it is treated as synced.

Both versions are written to `conflicts` before anything else happens. **No automatic merging in this phase**, and never of schedule times. Conflicts should be rare for one person with two devices, and a wrongly merged strength or time is worse than a question.

| Case | Choices |
| --- | --- |
| Medication edited in both places | Use the other version · Keep mine · Open the form and combine by hand |
| Schedule edited in both places | Same. Both schedules are shown in full, with their times |
| Both devices added a schedule to one medication | Keep one; the other is removed |
| Edited here, deleted elsewhere | Accept the deletion · Save mine as a **new** medication |
| Deleted here, edited elsewhere | Keep the edited one · Delete anyway |

- "Keep mine" sends a new edit based on the server's current version. If that has changed again, the user is asked again.
- "Save as new" uses new IDs, because server deletion is final. Its occurrence IDs are therefore new too.
- The existing conflict wording and buttons are reused.
- **Until the user decides, this phone keeps using its own version for screens and reminders**, with a visible notice. Switching silently could change reminder times the user has just set.

## 10. Schedules, revisions and occurrence IDs

**Occurrence IDs don't change because of sync.** They are calculated from the medication ID, slot ID, local date and local time. All of these are created on the phone and stored unchanged on both sides. `assignSlots` still decides which slot a time belongs to.

IDs do change when the user picks another version that has different slots or times. That is correct: those are different planned doses.

**G2: the effective date.** The server sets `effective_from = now()` when it receives a timing change. Example: an edit made offline at 10:00 and uploaded at 20:00 would count from 20:00. The 12:00 dose, whose reminder already fired, would no longer exist in the plan. Today that only affects the display. In Phase 7 it would be a missing dose record.

**Proposed rule.** The phone sends when the change was made. The server accepts it only within limits: not in the future, and for an edit not before the schedule's last server change. Otherwise it uses the nearest limit. Older app versions send nothing and keep today's behaviour.

**Earlier revisions are still not kept**, as in Phase 4. If a schedule is edited twice offline, the first edit's timing is gone. Nothing depends on it until dose tracking exists.

**Time zones.** Home zone comes from the stored profile and device zone from the phone. The schedule's `timezone` stays a record only. Changing the home zone or other profile settings still needs a connection in this phase.

### What Phase 7 will need

- Dose records as another outbox entity, unique on `(user_id, occurrence_id)`.
- Due doses saved **before** any local edit *or pulled change* is applied. The pull transaction will have one clear place for this.
- The snapshot fields listed in `PHASE_4_FINAL_AUDIT.md` §6, plus B1 and B2 resolved.

## 11. Accounts

| Event | Behaviour |
| --- | --- |
| Start offline | The last signed-in account's file opens; status shows Offline |
| Guest links an email or provider | Same user ID, so same file; nothing moves |
| Different user signs in | Opens their own file. The other file is never read or uploaded |
| Session refused by the server | Data is hidden until the user signs in again. Nothing is deleted. Reminders: decision 5 |
| Sign out, nothing waiting | Local file deleted, reminders cleared |
| Sign out with waiting changes | The user chooses: **Sync and sign out** · **Sign out and keep changes on this phone** · **Cancel** |
| Same user signs in again | Kept changes upload |

- A kept file stays locked away until its owner returns. This replaces the rule in `SECURITY.md` §4 that wipes it when someone else signs in, because that would destroy unsynced changes.
- **Guests can't sign back in.** For them, "keep" would preserve data nobody can open, so the dialog offers linking an account or signing out with a clear loss warning.
- Signing out offline fails today, because it asks the server first. [Probe] It would become a sign-out of this device only, which the library supports offline. It currently requests sign-out on *all* devices.
- Only the user ID and account type are stored. Tokens stay in SecureStore.

## 12. Reminders

- `ReminderSync` keeps its code path: local change → `listActive()` from SQLite → engine → reconciler. There is no second scheduler, and notification IDs are unchanged.
- A local save updates reminders immediately, online or not.
- A pull that changes nothing doesn't trigger reconciliation.
- The local repository applies the same side effects as the server: archiving pauses the schedule, deleting removes it, restoring doesn't resume it.
- Reminder health no longer depends on connectivity, because schedules can always be read.
- **Remaining limit:** a change made on another device reaches this phone's reminders only when this app next syncs.

## 13. Screens

- A small status line on Today and Medications, shown only when there is something to say: Offline, Syncing, 3 changes waiting, Sync failed, or Needs your decision.
- Settings gains a Sync section: last synced, waiting changes, **Sync now**, and any conflicts or failures.
- Saving says "Saved on this phone" when offline. It never claims a server sync.
- One new conflict screen. No other redesign, and no pop-ups about connectivity.

## 14. Testing

| Level | Covers | Runs on |
| --- | --- | --- |
| Pure logic | Combining, ordering, conflicts, retries. Includes randomised sequences of edits across two simulated devices, checked for lost changes | Node |
| Local database | Schema, upgrades, rollback, foreign keys, account separation, the queue | Real SQLite through Node's built-in module |
| Server rules | New migration and all existing checks | Disposable Postgres in Docker |
| **Sync, end to end** | Two devices, lost replies, interrupted syncs, conflicts, deletions | Real SQLite against disposable Postgres and PostgREST |
| Screens | Offline editing, status, conflicts, reminder updates | Jest |
| Phone | Airplane mode, killing the app, restart, reminders | Manual plan, Android then iPhone |

- Interruption tests stop the engine after every step in turn and check that the next run finishes correctly.
- Node's SQLite is not the phone's SQLite library. Results there will be reported as desktop results until the phone tests pass.
- The end-to-end tests never touch `meditrack-dev`.

## 15. Risks

| Risk | Response |
| --- | --- |
| Reminders cancelled because local data looks empty | "Not loaded yet" state (section 6), with its own tests |
| Silent data loss | Expected versions everywhere, both versions stored, randomised tests |
| Medical details readable on a lost or backed-up phone | Decision 6 |
| Guest loses the phone or clears the app | Can't be solved here; the current warning stays and mentions waiting changes |
| Wrong phone clock | Server times decide order; the phone's time is accepted only within limits |
| Slow with large data | Expected sizes are tens of medicines. Will be measured on the POCO C71 with 500 medicines |
| Problems hard to trace between phases | Rerun the main Phase 5 reminder checks on the Phase 6 build |

## 16. Dependencies

| Package | Change | Why |
| --- | --- | --- |
| `expo-sqlite` | None, already installed | — |
| `expo-network` `~58.0.6` | **Add** | Tells the app when a connection returns. The version is the one listed for the installed SDK |
| Background task packages | Not added | Can't be relied on; not needed |
| ORM or sync framework | Not added | Seven small tables; the rules are specific to this app |

`expo-network` contains native code, so an installed app needs a new build. The third Android build hasn't been made yet, so this should not add one. The app version should rise to 0.2.0, so that updates are never mixed between the two.

## 17. Earlier issues and the Supabase migration

| Issue | Effect on sync | Proposal |
| --- | --- | --- |
| A2: medication version rule only in the app; deletion can be undone by direct calls | Changes could go unnoticed | **Fix in migration** |
| A3: lists cut off at 1,000 rows | Local copy would be incomplete | **Fixed** by the pull function |
| B3: direct calls can add a second schedule or one without times | Breaks the local rules | **Fix in migration** |
| B4: a repeated slot ID silently drops a time | Local and server times would differ | **Fix in migration** |
| G2: effective date set on arrival | Lost doses (section 10) | **Fix in migration** |
| A5, F10: stale screens | — | Solved by local reads |
| B1, B2 | Phase 7 only | Leave |

**One new migration**, adding to what exists. No applied migration is edited, no data is rewritten, and the currently installed app keeps working.

1. Medications: refuse an update unless the version rises by exactly one; deleted rows stay deleted; the server sets the deletion time.
2. Schedules: one current schedule per medication, paused included; every current schedule must have at least one time when saved.
3. A new save function that takes the schedule, its times, paused state and change time together, and refuses repeated slot IDs. The current function stays for installed builds.
4. A read function that returns all changes since a position from one consistent snapshot. This avoids the 1,000-row limit and half-updated results.

Both functions run with the caller's own rights, so the existing row-level security still applies. You will see the SQL at Gate 2. Applying it to `meditrack-dev` needs separate approval after local tests pass.

## 18. Decisions needed

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | Fix G1 now, as a separate small change? | **Yes.** It can silently stop reminders today |
| 2 | One database file per account? | **Yes** |
| 3 | No automatic merging? | **Yes**, always ask |
| 4 | During a conflict, which version drives this phone? | **This phone's own version** |
| 5 | If the server ends the session (not a sign-out), keep reminders? | **Yes.** Missing a dose is the greater harm, and names are hidden by default. A notice asks the user to sign in |
| 6 | Encrypt the local file? | **Not yet.** Rely on the phone's own encryption and exclude the file from Android backup. The encrypted version of SQLite can't be tested in Expo Go, and a lost key would lose unsynced changes. Review before store release. Excluding it from iCloud backup needs more research |
| 7 | Add `expo-network`? | **Yes** |
| 8 | Include the migration in section 17? | **Yes**, in principle; SQL reviewed at Gate 2 |

## 19. Proposed sequence

| Step | Work | Your approval |
| --- | --- | --- |
| 0 | G1 fix and tests | Decision 1 |
| Gate 2 | Exact SQLite schema, outbox and conflict rules, migration SQL | **Required before building** |
| 1 | Migration, tested locally only | Separate approval to apply it to `meditrack-dev` |
| 2 | Local database, upgrades, queue, account files | |
| 3 | Sync rules as pure code, with randomised tests | |
| 4 | Local repositories and outbox; "not loaded yet" state | |
| 5 | Sync engine and end-to-end tests | |
| 6 | Offline start, sign-out choices, stored profile | |
| 7 | Switch the hooks and reminders to local data | |
| 8 | Status, Settings and conflict screens | |
| 9 | Full checks, documents, phone test plans, report | Android build and final acceptance |

Screens keep using Supabase until step 7, so the app stays usable throughout.

**Not included:** dose tracking or history, push notifications, server reminders, offline profile editing, guaranteed background sync, and anything from Phase 7.

**Not verified in this phase yet:** nothing here has run on a phone. The G1 chain, the SQLite foreign-key behaviour and backup exclusion all need checking on a device.
