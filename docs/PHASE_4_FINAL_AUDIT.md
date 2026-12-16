# MediTrack — Phase 4 Final Consistency Audit

Date: 2026-12-15 · Scope: commit `5a07d03` and the `meditrack-dev` database.

## Verdict: PASS WITH ISSUES

**Accepted by the owner on 2026-12-15.** B1–B8 stay open and are handled as proposed in section 1.

Migrations match, users can't reach each other's schedules, saves are all-or-nothing, versions are enforced, and occurrence IDs are stable. Nothing found puts current data at risk, because no dose records exist yet.

Two issues (B1, B2) must be handled before or during dose tracking, or history could be wrong. The rest are low.

**Independence:** this audit was done by the same assistant that wrote Phase 4. It is not an independent review.

**How it was done:** `meditrack-dev` was read with SELECT queries only. All probes that write ran in a throwaway PostgreSQL 17 container, since removed. No code, migration, configuration or remote data was changed; this file is the only addition.

Evidence labels: **[Code]** source inspection · **[Remote]** read-only query on `meditrack-dev` · **[Probe]** one-off check for this audit · **[Test]** automated tests re-run for this audit.

## 1. Issues

| ID | Severity | Issue | Proposed handling |
| --- | --- | --- | --- |
| B1 | Medium before dose tracking; no effect now | Changing the **medication's own** start or end date can add doses in the past | Fix before dose records exist |
| B2 | Medium before dose tracking; no effect now | Changing the home timezone or mode recalculates the UTC time of doses that already passed, under the same ID | Dose records must win over recalculation (section 6) |
| B3 | Low | A direct API call can create a schedule with no times, or a second one while the first is paused | Accept, or remove the direct insert permission in a later migration |
| B4 | Low | If one slot ID is sent twice to the save function, one time is silently dropped | Reject repeated IDs in a later migration. The app never sends them |
| B5 | Low | Adding an earlier time raises the version of later slots, because their display order changes. IDs, times and effective dates don't change | Accept; the Phase 4 report's "other slots are untouched" is slightly too strong |
| B6 | Low | The ID function checks the time format but not the date format | Validate the date before another module calls it. The generator always passes correct dates |
| B7 | Low | Text in the app names old phase numbers, e.g. Settings: "Account deletion and data export arrive in Phase 4" | Reword with the next app change |
| B8 | Docs | A2 was planned as the first Phase 4 task but was left out of Phase 4 by the owner's brief; later phases are not numbered in the roadmap | See section 7 |

## 2. Migration consistency — PASS

| Version | Name | Repository hash = remote hash |
| --- | --- | --- |
| 20261210120000 | profiles_auth | Yes |
| 20261210130000 | fix_profile_function_advisors | Yes |
| 20261210140000 | harden_profiles_grants | Yes |
| 20261215120000 | medications | Yes |
| 20261216120000 | medication_schedules | Yes (`2c5f8004…`) |

[Remote] Five files, five remote entries, same order. Hashes ignore whitespace and semicolons, which the Supabase CLI changes when it stores the statements. The five live function bodies also match the file, and all seven triggers are enabled.

**Why a 16 December file was applied on 15 December.** The number in the filename is an ordering label, not a record of when it ran. It was typed by hand while writing the file on 15 December, and set later than the previous migration (`20261215120000`) so it sorts after it. It should have used the real time.

Evidence for the real date:

- [Remote] During this audit the database clock read 2026-12-15 13:32 UTC, and the migration was already recorded.
- Supabase's advisor listed the new tables at 13:01 UTC that day, and the file was committed at 13:30 UTC.
- Supabase's history table stores only the version, name and statements. It has no "applied at" time, so the history itself can't show it.

**Effect:** none on the schema. The next migration must be numbered after `20261216120000`, or the CLI will treat it as out of order. Applied files must not be renamed.

## 3. `save_medication_schedule` — PASS

| Check | Result | Evidence |
| --- | --- | --- |
| Security mode | `SECURITY INVOKER`: runs with the caller's own rights, so RLS and column permissions apply | [Remote] |
| Who can run it | `authenticated`, plus `service_role` and the owner `postgres`. Not `anon` or `PUBLIC` | [Remote] |
| `search_path` | Empty, and every table name includes its schema. A decoy temporary table with the same name was ignored | [Remote] [Probe] |
| Ownership | No user ID is accepted. The owner is `auth.uid()`, checked by RLS, and by composite foreign keys that also hold for roles bypassing RLS | [Code] [Test] |
| All-or-nothing | A save that failed after the schedule row had been updated left the version and times unchanged | [Probe] |

`service_role` keeps its usual Supabase access. It bypasses RLS by design and is not used in the app.

**User B (a guest) against user A's schedule** [Probe]:

| Attempt | Result |
| --- | --- |
| Save over A's schedule with the correct version | Refused (409) |
| Move A's schedule to B's medication | Refused (409) |
| Create a schedule under A's medication | Refused |
| Reuse A's schedule ID or slot ID | Refused |
| Read A's schedules | None visible |

Afterwards A's slots were unchanged. These ran locally, not with two accounts on `meditrack-dev`, though the live policies, permissions and function match the tested file.

**B3:** the function is not the only way in. `authenticated` may insert into `medication_schedules` directly, with RLS applied. That allows a schedule without times, or a second one while the first is paused. It affects only the caller's own data, and two *active* schedules are still impossible.

## 4. Version enforcement — PASS

| Check | Result |
| --- | --- |
| Schedule update that keeps, skips, lowers or clears the version | Refused [Test] |
| Slot update that keeps or skips its version, even alongside a valid schedule update | Refused [Probe] |
| Slot added or changed without its schedule changing in the same transaction | Refused [Test] |
| Save with an old version | Refused, nothing changed [Test] |
| Two saves at the same moment from the same version | One saved; the other refused [Probe] |
| App response to a refusal | Shows the conflict and both choices; never overwrites silently [Test] |

Enforced by `check_schedule_write` and `check_schedule_slot_write`, both live and enabled [Remote].

The "same transaction" rule compares the schedule's `updated_at` with the transaction's start time. Each API request is its own transaction, so a client can't split the two.

## 5. Occurrence identity — PASS

| Check | Result |
| --- | --- |
| `08:00`, `08:00:00` and `08:00:00.000` | Same ID [Probe] |
| Upper- and lower-case IDs | Same ID [Probe] |
| Malformed times | Refused [Test] |
| Malformed dates | **Accepted by the ID function (B6)**; the generator never produces them [Probe] |
| Editing one slot | The other slot's IDs are identical over a full year; the edited slot shares none with before [Probe] |
| 8 timezones × both modes, full year | Identical IDs, no duplicates (730 of 730 unique) [Probe] |
| Slot deleted and recreated in a later save | New slot, no shared IDs [Probe] |

Two behaviours to know about:

- **Changed and changed back:** a slot moved from 08:00 to 09:00 and later back gets its original 08:00 IDs again. That is correct, as it is the same slot, date and time. Dose records must expect an ID they have already seen.
- **Removed and re-added before saving** keeps the original slot, because nothing was deleted yet.

## 6. Historical data

### What can't be reconstructed

- **Earlier revisions.** Schedules are edited in place. The old pattern, dates, mode and times are not kept. Only the current version and when it took effect are stored. Removed slots remain as deleted rows, with their last time only.
- **Doses before an edit, on the same day.** [Probe] After a pattern change at 11:30, that day's 08:00 dose is no longer generated.
- **B1 — medication dates.** [Probe] `effective_from` follows the schedule and its slots, but not the medication's own dates. With a medication that ended on 5 January and was extended on 20 January, the engine then produced 30 doses for 6–20 January that were never planned. With dose tracking they would appear as missed.
- **B2 — timezone.** [Probe] After the home timezone changed from Kolkata to London, a past 08:00 dose moved from 02:30 to 08:00 UTC, with the same ID. Switching mode can also bring back a dose taken earlier that day: the same ID, later in the day.
- **Past device-mode times** after travel, because travel history isn't stored.

### What Phase 7 dose records must store

Once written, a record must be readable without the schedule. The approved `dose_logs` design (DATABASE_SCHEMA §2.5) already covers the first group.

| Field | In the approved design? | Why |
| --- | --- | --- |
| `occurrence_id`, unique per user | Yes | Same dose is never stored twice |
| `medication_id`, `schedule_slot_id` | Yes | Links only; never used to rebuild the record |
| `scheduled_local_date`, `scheduled_local_time` | Yes | What was planned |
| `timezone`, `scheduled_at` | Yes | What it meant at that moment |
| `status`, `taken_at`, and the status history table | Yes | What happened |
| `schedule_id`, schedule version, slot version | **No — add** | Shows which revision produced it |
| `timezone_mode` | **No — add** | Explains the timezone used |
| Medication name, strength, unit and form at that time, and the slot label | **No — add** | Renaming a medication or changing its strength would otherwise rewrite what the history shows |

### Rules for writing them

1. **Save due doses before any change** to a schedule, the medication's dates, its archive state, the home timezone or the mode. This includes changes arriving from another device.
2. **A saved record is never recalculated.** If an ID already exists, keep the stored times, timezone and status.
3. **Only untouched future doses may be replaced.** When an edit removes one, retire its pending record instead of letting it become "missed".
4. **Don't create "missed" doses from before tracking began**, or from a period that was paused or outside the medication's dates when it passed (B1).
5. **The order matters:** if edits can be made offline (Phase 6) before dose records exist (Phase 7), doses due between the last save and an edit are lost. Decide this in the Phase 5 and 6 designs.

## 7. Documentation

### Phase 3 issues

| ID | Phase 3 audit says | Status now | Evidence |
| --- | --- | --- | --- |
| A2: database doesn't enforce `medications` versions | Open; "first task of Phase 4" | **Open.** Done for the new tables only. The Phase 4 brief required separate approval to change `medications` | [Probe] an unversioned update was accepted |
| A3: medications beyond 1,000 missing | Open | **Open**, unchanged. Schedules are read one medication at a time, so they aren't affected | [Code] |
| A5: medication deleted elsewhere stays visible if open | Open | **Open**, unchanged | [Code] `MedicationDetailScreen.tsx:47` |
| A6: no hook or screen tests | Open | **Partly closed.** 20 screen tests cover schedules, adding and editing a medication, and archiving. The list, restoring, deleting a medication, and sign-in screens have none | [Test] |
| A7: list not reloaded after an edit whose reply is lost | Open | **Open** for medications. Schedules reload after any failure | [Code] |

A1 stays fixed: the repository file is unchanged since Phase 3 and its test passes. A4 stays resolved.

A2 now also matters for schedules: [Probe] an unversioned change can still archive a medication, which pauses its schedule. The schedule's own version does go up.

### Phase 4 report

Its known limitations are accurate, but incomplete:

- **Missing:** B1, B3 and B4.
- **Understated:** "Changing the home timezone moves future home-mode times" also applies to past times (B2).
- **Slightly too strong:** "Other slots are untouched" (B5).

### Other

- The Phase 3 audit still lists A2 as the first task of Phase 4.
- The roadmap names Phase 4 and Phase 6 only. This brief places dose records in Phase 7; Phase 5 has no recorded scope.
- `AGENTS.md` still describes the Phase 1 scope only.

None of these were changed, as the brief allowed only this file.

## 8. Regression — PASS

| Check | Result |
| --- | --- |
| `pnpm turbo typecheck lint test --force` | 14/14 tasks, none cached |
| Phase 2 sign-in logic; Phase 3 medications | Pass; 23/23 |
| Scheduling engine; screens | 27/27 in 5 machine timezones; 20/20 |
| `pnpm test:db` (throwaway container) | 144/144, including all 40 Phase 3 checks |
| Web build | Pass |

[Code] Since Phase 3, no sign-in, session, navigation-gate or medication repository code has changed. The changes to Phase 3 screens are the Schedule section, button names, a shared form frame and dialog wording. Settings has new timezone wording.

Not re-run: the phone tests (done earlier today) and `expo-doctor`. Phase 2's email, Google and Apple sign-in have never been tested on a device.

## 9. Recommendations

Nothing here needs to block Phase 5, unless Phase 5 lets a schedule edit affect saved doses.

1. Decide the scope of Phases 5 to 7, including rule 5 in section 6.
2. Approve one small migration before offline sync: A2, B3 and B4 together.
3. Fix B1 before dose records are introduced.
4. Correct the wording in B5, B7 and section 7 with the next change.

Phase 5 has not been started.
