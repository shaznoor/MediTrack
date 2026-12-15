# MediTrack — Phase 4 Report (Medication Scheduling Engine)

Date: 2026-12-15 · Status: **accepted by the owner on 2026-12-15, with the limitations in section 9.** The migration is applied to `meditrack-dev` (Gate 2).

The owner approved the design, including the deviations in section 8, at Gate 1 on 2026-12-15.

## 1. Status at a glance

| Group | Items |
| --- | --- |
| Implemented and verified | Recurrence, timezones, clock changes, occurrence IDs, edits and revisions; schedule tables, RLS, grants, database-enforced versions; repository; scheduling screens |
| Implemented, not verified | Schedules of two accounts side by side, edit conflicts and a timezone change on `meditrack-dev` (the first two pass locally); iOS; light mode; screen reader; large text; standalone build |
| Not implemented | "Every N hours" (dropped, owner-approved); restoring a deleted schedule in the app |
| Deferred to later phases | Reminders, dose tracking and history, offline storage and sync, real data on the Today and Schedule tabs |

## 2. Domain model

`apps/mobile/src/domain/` — pure TypeScript with no React, Expo, Supabase or notification imports.

| Concept | Where |
| --- | --- |
| `MedicationSchedule`, `ScheduleSlot` | `packages/types`; stored |
| `RecurrenceRule` | `schedule.ts`; the recurrence fields of a schedule |
| `TimezoneMode`, `TimezoneContext` | Mode per schedule; the caller supplies the home and device zones |
| `ScheduleRevision` | Schedule version, slot version and the moment they took effect |
| `ScheduledOccurrence` | Calculated, never stored |
| `OccurrenceGenerationResult` | Occurrences, zone used, and how many were left out for being before the revision |

`generateOccurrences` takes a schedule, its medication, the zones and a date range. `nextOccurrences` lists the next few. Both give the same result for the same input.

**Recurrence:** every day, chosen weekdays, every 1–90 calendar days from the start date, or once (a daily schedule whose start and end are the same day). The medication's own dates also limit the result.

**Limits:** 366 days per request and 24 times per schedule. Going over is an error, never a shortened list.

## 3. Timezones and clock changes

- **Home mode** uses the home timezone in the profile. **Device mode** uses the zone the device reports at that moment. The server never guesses it.
- **Time that doesn't exist (clocks forward):** the first valid moment after the gap. The intended time is kept, and the screen shows both.
- **Time that happens twice (clocks back):** the first one.

`date-fns-tz`, the library named in the architecture, does not follow this policy: it moved New York 02:30 to 01:30, and its answer for repeated times changed with the machine's own timezone. `domain/timezone.ts` uses the platform's `Intl` data instead.

## 4. Occurrence identity and revisions

`occurrence_id` = UUIDv5 of medication, slot, local date and local time, as already approved. The time is always hashed as `HH:mm`; Postgres returns `08:00:00`, which would otherwise give one dose two IDs.

| Change | Result |
| --- | --- |
| A time changes | Same slot, new IDs. Other slots are untouched |
| Weekdays, interval or dates change | Dates that still apply keep their IDs |
| A time is removed, then added again in a later save | New slot, new IDs |
| Pause and resume | Same IDs; the paused period is not filled in |
| Timezone or mode changes | Same IDs, new UTC time |
| Schedule deleted and recreated | All new IDs |

Schedules are edited in place. The database sets `effective_from` on the schedule or slot whose timing changed, and nothing is generated from before it. The version is not part of the ID, because every edit would then duplicate unchanged doses.

## 5. Database

Migration: [`20261216120000_medication_schedules.sql`](../supabase/migrations/20261216120000_medication_schedules.sql). Columns and rules: [DATABASE_SCHEMA.md](DATABASE_SCHEMA.md) §2.3–2.4.

- Two new tables, `medication_schedules` and `schedule_slots`, with RLS on and owner-only select, insert and update. There is no client delete, and signed-out users have no access.
- Clients can't write the owner, effective dates or creation times, or change IDs, the parent medication or the creation timezone.
- Composite foreign keys make a schedule or slot belong to the same user as its parent, even for roles that bypass RLS.
- The database rejects any update that doesn't raise the version by exactly 1, and any slot change made without its schedule.
- `save_medication_schedule` saves a schedule and its times together, with the caller's own rights.

**Change to the Phase 3 table `medications` (owner-approved):** a unique key on `(id, user_id)`, and a trigger that pauses or deletes schedules when a medication is archived or deleted. No column, row, policy or grant changes. Version enforcement on `medications` itself (A2) is **unchanged and still open**.

**Applied to `meditrack-dev` on 2026-12-15.** Read-only checks afterwards:

- The recorded SQL has the same hash as the repository file, and it was the only migration applied.
- RLS is on, with the three owner-only policies per table. Table, column and function permissions match the migration. Signed-out API reads are refused (401).
- The two existing medication rows are unchanged, and no schedules exist yet.
- Security advisor: no new kind of warning. It lists both new tables under "anonymous access", which is expected because guests use the app. Leaked-password protection is still off.
- Performance advisor: informational notes only, about index use on new tables.

## 6. App

- The medication details have a Schedule section: summary, next three calculated times, and Edit, Pause/Resume and Delete. It says that reminders aren't sent yet.
- The schedule form covers pattern, weekdays, times with labels, dates and timezone mode. It warns before discarding changes.
- **Conflicts:** nothing is overwritten. The user loads the latest version or keeps what they entered and saves again.
- **Lost replies:** saving again doesn't create a second schedule.
- The medication form's frame moved into a shared `FormScreen`; its behaviour is unchanged and now has screen tests.
- The Settings timezone choice is now worded as the default for new schedules.

## 7. Tests and results

| Check | Result |
| --- | --- |
| `pnpm turbo typecheck lint test --force` | 14/14 tasks pass |
| Scheduling engine | 27/27, repeated under 5 machine timezones |
| Clock changes in every IANA timezone, 2026–2027, compared with `Temporal` | No differences. Skipped on Node versions without `Temporal` |
| Phase 3 medication tests; Phase 2 auth tests | 23/23; pass |
| Screen tests (`jest-expo`, React Native Testing Library) | 20/20: 17 scheduling, 3 medication form |
| `pnpm test:db` | 144/144 on PostgreSQL 16 and 17: 40 medications, 104 schedules. The hosted project runs 17.12 |
| Repository against real PostgREST 13 and Postgres (one-off) | 27/27, including two creates at the same moment |
| Web build | Pass |
| `npx expo-doctor` | 1 check fails: three Expo packages have newer releases. Not caused by Phase 4 |

**Test fix:** the database test helper granted `EXECUTE` on every function, which would have hidden a missing revoke. It no longer does.

**Phone (POCO C71, Android 15, Expo Go 58, dark mode, disposable local database):** validation, create on chosen days, pause, resume, edit conflict, loading the latest version, archive, restore and delete all worked, with no errors logged. The phone's own engine moved New York 02:30 on 14 March 2027 to 03:00. A repeated (clocks-back) time was not checked on the phone.

**Phone on `meditrack-dev` (same phone, guest account, one fictional medication),** each step confirmed with a read-only query:

| Step | In the database |
| --- | --- |
| Add a daily schedule at 08:00 and 11:00 | Version 1, two slots, owned by the guest |
| Change 08:00 to 09:00 and remove 11:00 | Version 2; same slot id with a new effective date; the other slot soft-deleted |
| Pause, then resume | Versions 3 and 4; resuming moved the effective date |
| Archive the medication | Schedule paused, version 5 |
| Restore, then restart the app | Schedule still there and still paused |
| Delete the schedule | Version 6; schedule and slots soft-deleted |
| Add a new schedule, then delete the medication | Medication, schedule and slot soft-deleted |

No errors were logged. The run found one annoyance, now fixed: adding a time opened the keyboard on the optional label.

New development-only packages: `jest`, `jest-expo`, `@testing-library/react-native`, `test-renderer`, `@types/jest`. No new package ships in the app.

## 8. Deviations from the approved architecture

All approved at Gate 1:

1. Timezone mode is per schedule instead of per user.
2. Start and end are dates instead of timestamps.
3. "Every N hours" is dropped, and "once" is added as a one-day daily schedule.
4. Additive changes to `medications` (section 5).
5. A database function saves schedules.
6. Screen-test packages are added.

Also different: `date-fns-tz` is not used for scheduling (section 3). Database types are still written by hand, not generated, as in Phase 3.

## 9. Known limitations

- Earlier versions of a schedule can't be replayed, and past device-mode times can't be recalculated after travel. Dose records must be written before later phases rely on history.
- After an edit, earlier times that same day are left out for whatever was changed, even if they were due. The dose-tracking phase must save due doses before an edit.
- `effective_from` uses the server's clock at save time. Offline edits (Phase 6) will need a rule for this.
- Changing the home timezone moves future home-mode times, without a confirmation.
- The Today and Schedule tabs still show sample medicines. Their notes mention old phase numbers.
- Times are shown in 24-hour format only.
- Phase 3 issues A2, A3, A5 and A7 remain. A6 is partly closed by the new screen tests.

## 10. Manual checks still to do

On `meditrack-dev`, with fictional names:

1. Sign in as another user. The first user's schedule is not visible.
2. Change the phone's timezone. A "Use local time" schedule follows it; a "Keep home time" schedule does not.
3. iOS, light mode, screen reader, large text and a standalone build.

## 11. Next step

Phase 4 is closed. Phase 5 has not been started and needs the owner's go-ahead.
