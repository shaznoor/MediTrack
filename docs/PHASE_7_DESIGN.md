# Phase 7 — Dose tracking and history: design report, revision 2

Date: 2026-12-18 · Based on commit `a32915f` · Status: **approved with all twelve recommendations. Steps 1 to 7 are done; the migration is applied to `meditrack-dev`.**

> **Step 1, 2026-12-18.** Migration `20261219120000_dose_tracking.sql` and its tests (`supabase/tests/plans-api.mjs`, `doses-api.mjs`). Tightened since the approved draft: made-up timezones such as "Mars+3", which Postgres accepts, are refused; plans sent from a phone are checked for impossible dates, repeated times, unknown weekdays and size; the time of a conflict decision is checked like any answer. All tests of rules go through the API or as the database owner in the two files above, so the planned `doses_security.sql` isn't needed. **Appendix B is the migration file itself from now on.**
>
> **Step 2, 2026-12-18.** The phone's database version 2 (`data/local/schema.ts`), the shared types, and `domain/doses.ts`: which doses were due, the state of unanswered ones, what may be recorded, and answers on two devices. Nothing uses it yet: no screen, sync or stored plan changes before step 3. Tests: `dose-plans` (with 300 random histories), `dose-rules`, and the upgrade stopped after every statement and killed at six points in `local-database`. Notes: "agree" is a separate outcome when both devices end on the same answer (no question, earlier answers are still recorded); a dose can be answered early only on its own day on this phone's calendar. **Appendix A is the second entry of `MIGRATIONS`.**
>
> **Step 3, 2026-12-18.** Every change by the user saves its plan in the same transaction. It is done in the one function all changes pass through (`data/local/repositories.ts`), which asks the database what was touched, so no operation can forget it (`data/local/plans.ts`). Doses can be recorded, corrected and taken back (`data/local/doses.ts`, contract in `data/dose-repository.ts`), and `due_doses` is brought up to date whenever doses are read. Nothing is shown or sent yet: plans and answers wait until step 4. Tests: `local-doses` (43). Notes:
> - A schedule, its medication and the start of tracking are all read on the schedule's clock. In step 2 each used its own, which was wrong for "home time" while travelling.
> - A decision between two versions counts from that moment; plans made only here before it are dropped.
> - Something added and deleted before it was ever sent leaves no plan. **Still open for step 4:** a medicine with recorded doses must then be sent after all.
> - Recording looks at what the user saw: if something else is stored by then, nothing changes.
> - The web preview has no doses.
>
> **Step 4, 2026-12-18.** Plans and answers are sent and downloaded in the existing sync run (`data/local/dose-sync.ts`, `data/sync/engine.ts`, `gateway.ts`). Medicines and schedules now go through `sync_plan_step`, with the time of the change and the plans before it. Waiting answers, their plans and the start of tracking are rescued from a damaged file. A medicine added and deleted offline is sent if doses of it were recorded. Tests: `sync-doses` (44, real requests between simulated phones), recovery in `accounts`. Notes:
> - **This code needs the migration on the server.** Without it every change waits on the phone. No build with it before the migration is applied.
> - Plans count as saved only when the server answers our own request. If the change is found there by reading, it may be the same one made by another phone, so the steps before it are dropped and the download brings the real ones.
> - Differs from section 5.2: after "keep theirs", a newer answer there is accepted without asking again. After "keep mine" the question comes back, as designed.
> - A plan starts at a time on the clock. When plans arrive or are dropped, due doses are therefore worked out again from 26 hours before, for phones in other timezones.
> - The database layout of version 2 changed slightly (two new columns, `dose_logs` with row numbers so that it can be read around damage). No phone has it yet.
> - A rescued dose whose place in the queue can't be read is sent as new. The server then compares it, and nothing is overwritten unasked.
> - Limits: schedule changes made offline just before the medicine is deleted offline aren't sent separately. A phone that tracked doses for more than 30 days before its first sync may show older missed doses that other phones don't, because the server goes back 30 days. If the server is restored from a backup, a phone keeps showing a newer answer that the server lost.
> - The question about two answers can be decided in code only; its screen comes in step 6.

> **Step 5, 2026-12-21.** The migration is on `meditrack-dev`. Today shows the day's doses as Due, Upcoming, Taken, Skipped and Missed, with Taken, Skip and Undo on each card (`features/doses/`, `features/today/TodayScreen.tsx`). An answered dose gets no reminder, and one already shown is removed (`domain/reminder-plan.ts`, `data/reminder-reconciler.ts`). Tests: 4 in `reminders`, 11 on Today in `offline.test.tsx`, 1 in `sync-doses`. Checked on the Android phone: Upcoming, Due, Taken, Skip, Undo, the server copy with every answer in its history, and no 12:30 reminder after the dose was skipped. Notes:
> - Doses planned on the first day before the app started recording are shown under "Earlier today" and are never called missed.
> - Fixed from step 4: if the server's answer left a dose out, the phone sent it again forever. The sync run now stops and the dose waits.
> - Other days still show only the plan. A dose shown as Missed was tested only in screen tests, not on the phone.
> - The phone build was made on this computer from the Phase 6 build with today's app code and a test signature, so it replaced the installed app.

> **Step 6, 2026-12-21.** Pressing a dose on Today opens the dose sheet (`features/doses/DoseScreen.tsx`, route `app/dose/[id].tsx`): Taken, Skipped or Not recorded, the day and time taken, an optional note (500 characters), and every earlier answer. Nothing changes without Save; leaving with changes asks first. A dose recorded differently on another device shows both answers instead, with two equal buttons, and Today and Settings list such doses (`SyncNotices`, `SyncSection`). The repository has `questions`, `question` and `decide` for this (`data/local/doses.ts`, `decideIn` and `readQuestion` in `dose-sync.ts`). Tests: 9 on the sheet in `offline.test.tsx`, the signed-in screens in `verify-auth-utils`. Checked on the Android phone: the sheet in dark and light, a corrected time with a note reaching the server as a correction. Notes:
> - Found on the phone: the sign-in gate sent every screen it didn't know back to Today, so the sheet didn't open. `dose/` is now allowed, with a test for each signed-in screen.
> - If the dose is changed elsewhere while the sheet is open, Save changes nothing, says so, and the sheet then shows what is stored.
> - A note alone keeps the stored time taken to the second, so it is recorded as a note, not a correction.
> - Not tried on the phone: the question with two devices, which needs a second signed-in device. It is tested with real requests in `sync-doses` and on screen in `offline.test.tsx`.

> **Step 7, 2026-12-21.** History replaces the sample data (`features/history/HistoryScreen.tsx`): a month calendar with a mark for taken, skipped and missed on each day, the month's counts (no percentage or score), the chosen day's doses with "Corrected" and "Two answers", and a medicine filter that appears once there is more than one, deleted ones included. Days are planned dates; days to come and later months can't be chosen. A dose opens its sheet. While the first download runs: "Loading older history…". The web preview says history is in the phone app. Tests: 7 in `offline.test.tsx`; the History check in `edges.test.tsx` now has the query provider the screen needs. Checked on the Android phone: December with one taken dose marked Corrected, opening it, and November. Notes:
> - A dose planned later today isn't listed in History; it is on Today.
> - Changing month keeps the chosen day, so its list stays below the calendar until another day is chosen.
> - Not on the phone: the filter (there is only one medicine with doses) and missed doses (none yet). Both are in the screen tests.

Sections 1 to 14 are the report as approved.

**[Tested]** = run for this report with throwaway code outside the repository: the server SQL on disposable Postgres and its API, the phone SQL on this computer's SQLite, simulated phones using the real Phase 4 engine. Nothing was tried on a phone, and the app itself contains none of this yet.

| Test run | Checks | Result |
| --- | --- | --- |
| Server rules, history, paging, concurrency | 74 | Pass |
| Several phones, offline changes, lost requests, account switch | 21 | Pass |
| Phone database upgrade and speed | 19 | Pass |
| Existing Phase 3, 4 and 6 database checks with the new migration in place | 184 | Pass |

## What changed since revision 1

| Review point | Revision 1 | Now |
| --- | --- | --- |
| **1. Past schedules** | Each phone saved due doses using the plan it knew. **Wrong after another device's change** | The server keeps **every plan that was ever in force**, and every phone downloads that history |
| **2. Server rules** | "Missed" was sent by the app; the server couldn't tell whether it was true | **"Missed" is no longer stored or sent.** It is calculated, so no one can submit or forge it. All other rules are checked by the server |
| **3. History** | The app sent history rows; clients could insert them | The server writes history itself from accepted answers. Clients have no write access at all |
| **4. Paging** | By time, with ties and late transactions handled approximately | By a **gapless change number** per person |
| **5. Phone upgrade** | `SELECT *` | Explicit columns, plus a count that stops the upgrade if a row is missing |
| **6. Tests** | Planned | The main cases already run against the draft |

**The central idea:** store facts, calculate conclusions. Facts are the plans that were in force and what people recorded. "Due" and "missed" follow from them, the same on every phone.

Decisions needed are in section 14.

---

# 1. Audit

## 1.1 Does anything keep past schedules? No.

Checked in the code and on `meditrack-dev` (read only):

| Place | Finding |
| --- | --- |
| `medication_schedules`, `schedule_slots` | Edited in place. `effective_from` holds only the **latest** timing change |
| Pausing, archiving, deleting | Doesn't move `effective_from`. When a pause began isn't recorded |
| Medicine name, strength, dates | Overwritten. No date of change except `updated_at` |
| Several offline edits (Phase 6) | Sent as one; the ones between are lost |
| `pull_changes` | Returns current rows only |
| Local `base_json` | The last server version, replaced at each change |
| Tables on `meditrack-dev` | Only `profiles`, `medications`, `medication_schedules`, `schedule_slots` |

So your example is right: device A can't know what applied while it was away. The history must be added.

## 1.2 Reused unchanged

Occurrence ids (`domain/occurrence-id.ts`), the Phase 4 engine (`domain/schedule.ts`), timezone rules, one file per account, the job queue and transactions, the engine's run, backoff, token and account handling, `grace_window_minutes` (120, already on server and phone), and the existing notices and form parts.

## 1.3 Missing today

Plan history, dose records, History and Calendar. **History shows sample data.** Today already shows real times but records nothing. There is no separate Schedule tab; the day strip on Today replaced it.

---

# 2. Architecture and data flow

```mermaid
flowchart LR
  subgraph Phone
    P[plan_revisions<br/>every plan in force] --> C[Calculation<br/>Phase 4 engine]
    C --> D[due_doses<br/>rebuildable]
    A[dose_logs and history<br/>what people recorded]
    D --> S[Today and History]
    A --> S
  end
  subgraph Server
    SP[plan_revisions] 
    SA[dose_logs and history]
  end
  E[Edit a medicine or schedule] --> P
  T[Taken or Skip] --> A
  P -- sync_plan_step --> SP
  A -- sync_doses --> SA
  SP -- pull_dose_changes --> P
  SA -- pull_dose_changes --> A
```

| Data | Kind | Sent? | Can change? |
| --- | --- | --- | --- |
| `plan_revisions` | Fact | Yes | Never. Rows are only added |
| `dose_logs` | Fact: a person's answer | Yes | The answer, with a version. Never what was planned |
| `dose_status_history` | Fact: every answer ever accepted | Written by the server | Never |
| `due_doses` | Calculated | No | Rebuilt at any time |
| "Due", "Missed" | Calculated when read | No | Follows from the above |

## 2.1 Plan history

One row per version of a medicine or schedule, whenever its name, strength, form, dates, times, pattern, pause, archive or deletion changes. Changing only notes adds nothing [Tested].

| Field | Meaning |
| --- | --- |
| `entity`, `entity_id`, `version`, `part` | Which record and version. `part` counts plans that were in force offline before the one that was sent |
| `valid_from`, `zone` | When it began, and the clock it was read from |
| `content` | The complete plan |
| `change_no` | Position in the download |

**Who writes it:** two triggers on the server, for every way a record can change, including apps without Phase 7 [Tested]. So the history can't be forgotten by one code path.

**When a change counts from.** The phone sends the time the user made it. The server never accepts one before the plan it replaces, or in the future [Tested].

**Several offline changes** are sent as one, as today, but with the plans between them: moved to 09:00, paused, moved to 10:00, sent once, and the other phone sees all three periods [Tested].

**Existing plans** start their history when the migration is applied. Nothing earlier can be known.

## 2.2 Which doses were due

For each schedule, take its plans in order. A dose planned for a date and time belongs to the **last plan that had begun by then**, compared as clock time. The unchanged Phase 4 engine generates the doses of each plan; the medicine's own history is applied the same way.

Because clock times are compared, a past day's list doesn't depend on the timezone the phone is in now [Tested].

**Your example** [Tested]: last synced with 08:00, changed elsewhere to 09:00 on day 5 at 10:00, reconnected on day 8:

| | Days 0 to 5 | Days 6 to 8 |
| --- | --- | --- |
| A, still offline | 08:00 | 08:00, the only plan it knows |
| A, after reconnecting | 08:00 | **09:00** |
| B | 08:00 | 09:00 |

**40 random histories** of moving, pausing and renaming, made on and offline, gave the same list on both phones, and the same as a separate record of the plan kept at every moment [Tested].

## 2.3 Statuses

```mermaid
stateDiagram-v2
  state "Calculated" as C {
    [*] --> Upcoming
    Upcoming --> Due: its time comes
    Due --> Missed: 120 minutes pass
  }
  state "Recorded by a person" as R {
    Taken --> Skipped
    Skipped --> Taken
    Taken --> Taken: other time or note
  }
  C --> R: Taken or Skip
  R --> C: taken back
```

| Status | Stored as | Rule |
| --- | --- | --- |
| Upcoming, Due | Nothing | In the plan, no answer, within the limit |
| **Missed** | **Nothing** | In the plan, no answer, **120 minutes after its time** |
| Taken | `taken` with the time | Only a person |
| Skipped | `skipped` | Only a person |
| Taken back | `pending` | The answer no longer counts; Due or Missed applies again |

**Missed** depends only on the plans, the answers and the time, never on whether the app was open. The screen says "Missed: nothing was recorded". Recording it later is allowed, and no advice is given.

**One slot, one dose a day.** If a slot's dose was answered and the slot then moved to a later time that day, the new time is shown as due, but is not called missed when left unanswered. The same medicine, date and time never counts twice, even if the schedule was deleted and made again.

**When late news changes a day.** If B's offline change arrives days later, missed doses on A are recalculated. **Answers never change** [Tested]. That is the price of being right, and the reason for not storing "missed".

## 2.4 The rule you asked to preserve

A recorded dose keeps its planned date, time, zone, medicine name, strength, form and label for ever. The server refuses any change, even from its own functions [Tested]. Missed doses take these from the plan history of that day, so a renamed medicine appears under the name it had [Tested].

---

# 3. Server rules

Clients can **read** their own rows and nothing else. All writing goes through `sync_doses` and `sync_plan_step`. The functions that write are in a `private` schema that the API can't reach [Tested].

| Rule from the review | Enforced by | Tested |
| --- | --- | --- |
| Only the app can create an automatic MISSED | No such value exists in the database. It can't be stored or sent | Yes |
| MISSED not before 120 minutes | Calculated from the planned time on every read. The server has nothing to check, as nothing is stored | Used in the simulations; the exact minute gets its own test |
| A user can't submit MISSED | Refused, like any unknown status | Yes |
| A missed dose must really be due | Comes from the accepted plan history, nowhere else | Yes |
| An automatic update can't overwrite a person | There are no automatic updates | — |
| Allowed status changes | Trigger and `save_dose`: a record starts as taken or skipped; taking back needs an answer; a change must change something | Yes |
| `taken_at` at most a day before | Trigger | Yes: 23 hours accepted, 25 refused |
| `taken_at` not in the future | Trigger, with **5 minutes** for clock differences | Yes |
| Occurrence id fits medicine, slot, date and time | Trigger recomputes the Phase 4 id and compares | Yes: each part changed in turn |
| The slot belongs to the medicine | Trigger, if the server knows the slot | Yes |
| Planned moment fits date, time and zone | Trigger, within 3 hours for clock changes | Yes, four clock changes |
| What was planned never changes | Trigger | Yes, also against the server's own role |
| Version exactly +1 | Trigger | Yes, also against the server's own role |
| Only your own data | Owner from the session, row security, foreign key with the owner | Yes |

### What the database can't enforce

| | Why | Protection instead |
| --- | --- | --- |
| That a dose was really taken | Only the person knows | It is their record, with a history of every change |
| That a request came from the app and not a script with the user's own sign-in | Both look the same to any server | A script can only do what the app can: record valid answers for its own account |
| That an offline plan change was made when the phone says | The phone's clock is the only witness | Limited to between the last known change and now; affects only the user's own missed doses |
| That an answer belongs to a plan the server accepted | The user may have followed a plan that later lost a conflict | Accepted on purpose: refusing would throw away a real answer. Id, medicine and time must still fit |
| That the medicine name sent with an answer is right | Same reason | Copied from the phone's plan at that moment, then fixed |
| Exactly "not in the future" | Phone clocks differ by seconds | 5 minutes of tolerance. Beyond that the answer waits on the phone and is sent when it is true |

---

# 4. History

**Every accepted answer has exactly one row, and every row is an accepted answer.** For each dose, the history is versions 1 to n without gaps; this held for every dose after all server tests [Tested].

| Requirement | How |
| --- | --- |
| Real transitions only | The server fills `from` from the stored record and `to` from what it just stored. The phone sends only its answers |
| No arbitrary history | No insert right. `reason` is worked out by the server |
| Fixed order | By version, not by time |
| Repeats add nothing | Each answer has an id made on the phone, unique per person [Tested] |
| Lost responses | The phone sends the same answers again. Those already stored are skipped, the rest are added [Tested] |
| Refused dose leaves nothing | Dose and history are undone together, without affecting other doses in the request [Tested] |
| Append only | No update or delete right, and a trigger that refuses updates. Only account deletion removes rows |

**Several corrections offline** are sent as a list and replayed in order: three answers give three versions and three rows [Tested].

**Both answers of a conflict** are in one row with `reason = conflict`:

| Choice | Record | History row |
| --- | --- | --- |
| Keep this phone's | Becomes this phone's answer | From the server's to this phone's. `not_kept`: the server's, added by the server itself |
| Keep the other | Unchanged, version +1 | From and to are the same. `not_kept`: this phone's answers |

In 15 random runs with two phones, **365 lost requests or answers and 66 conflicts, no human answer disappeared**, none was stored twice, and both phones ended with the same records [Tested].

---

# 5. Synchronization

Same engine, same run, one at a time. Only the steps grow:

1. Send medicines and schedules, now with the time of each change and the plans between (`sync_plan_step`).
2. Download medicines and schedules (`pull_changes`, unchanged).
3. Send answers, up to 50 doses per request (`sync_doses`).
4. Download plan history and answers (`pull_dose_changes`), page by page.

| Topic | Rule |
| --- | --- |
| Result per dose | `saved`, `conflict`, or `refused`: *invalid*, *no medicine yet*, *later* |
| Offline changes of one dose | One outbox entry, all answers in order |
| Medicine not on the server yet | Its doses wait. A conflict about the medicine doesn't hold them back |
| Medicine added **and** deleted offline, with answers | Sent in order: medicine, answers, deletion |
| Refused as invalid | Shown in Settings like other refused changes |
| "Waiting" counts and the sign-out question | Every entry is now something a person did, so no exceptions are needed |
| Account switch | The token is fixed per run; a dose sent under the wrong account is refused [Tested] |

## 5.1 Download position

Each person has a counter. Every stored dose or plan takes the next number, and **taking a number locks the counter until that transaction has finished**.

| Question | Answer |
| --- | --- |
| Ties | Impossible: no two rows share a number, even from one request [Tested] |
| A slow transaction with a lower number | The next one waits for it, so a higher number never appears first [Tested] |
| A row changed while pages are being read | It gets a new, higher number and comes again later [Tested] |
| The same page twice | Rows are stored by id and version. Repeats change nothing [Tested] |
| Interrupted | A page and its position are saved in one transaction, so reading goes on from there |
| First download and later ones | The same function, starting at 0 |
| Server restored from a backup | It reports a last number below the phone's, and the phone starts again from 0 [Tested] |

**Proof by force:** 693 doses read in pages of 37 while three writers made 186 changes, with 17 pages lost or repeated. The copy was exact, every history row present once [Tested].

**Cost:** one person's writes happen one after another. With a few phones per person that isn't noticeable.

## 5.2 Conflicts

| Here | Server | Result |
| --- | --- | --- |
| Answer waiting | No record, or the version it was based on | Saved |
| Answer waiting | The same answer | No question. Earlier answers given here are still written to the history |
| Answer waiting | **Another answer**, including TAKEN at another time | **Question.** Both are shown, none is recommended |
| Decision made | Changed again meanwhile | Asked again |

Nothing is merged and no human answer is replaced without a decision. The "missed" cases of revision 1 no longer exist.

**Conflict about a schedule** (Phase 6 question): the server's timeline counts until the decision, and the chosen plan from then on. Answers given meanwhile stay, and aren't doubled by a missed dose of the same slot [Tested].

## 5.3 The scenarios

| | Scenario | Result |
| --- | --- | --- |
| A | TAKEN and SKIPPED at the same moment | Always one saved, one question, in 20 of 20 races [Tested] |
| B | A records offline, B changes the schedule | A's dose keeps 08:00; the plan history shows both [Tested] |
| C | Response lost | Nothing twice [Tested] |
| D | B deletes the medicine | The answer is accepted and can be corrected [Tested] |
| E | Both correct one dose at once | One saved, one question, two history rows, in 20 of 20 races [Tested] |
| F | A returns after days offline | Correct plan for each day [Tested] |

---

# 6. Phone database, version 2

Full SQL in appendix A.

| Table | Change |
| --- | --- |
| `plan_revisions`, `dose_logs`, `dose_status_history`, `due_doses` | New |
| `meta` | Six new columns: download position, tracking start, calculation state |
| `outbox`, `conflicts` | Rebuilt to accept doses, **with explicit columns** |

| Requirement | Result |
| --- | --- |
| Waiting changes survive | Every column of each entry compared: new, sent without an answer, in conflict, refused [Tested] |
| In-flight requests | Their frozen copy is kept, and the next step asks the server what happened [Tested] |
| Conflicts | Identical [Tested] |
| Owner | Same, and still can't be changed [Tested] |
| Foreign keys | On, and no broken reference [Tested] |
| Interrupted | An error after **each** of the 31 statements, and the process killed at 7 points: the old file was intact every time [Tested] |
| Older app | Refuses the newer file and leaves it byte for byte as it was [Tested] |
| Failed upgrade | Reported; no new file is started and nothing is removed, so waiting changes stay [Tested] |
| A row lost in copying | The upgrade counts rows, stops and undoes itself [Tested] |

**First start after the upgrade:** plans made offline before the upgrade get the time stored in `changed_at`. Tracking begins at that moment; nothing before it is missed.

**Speed on this computer**, ten years at six doses a day: a month's counts in about 2 ms, file 22 MB [Tested]. Generating 900 doses took about 40 ms, so a new or late plan only recalculates its own medicine from its own start. A cheap phone is much slower; that must be measured (A15).

---

# 7. Changes to Phases 2 to 6

**Phase 4 engine: none.** Phase 2 and 3 code: none.

| # | Change | Files | Tables, functions | Tests |
| --- | --- | --- | --- | --- |
| 1 | Plan history on the server | New migration | `plan_revisions`; two new triggers on `medications` and `medication_schedules` that only write to it | `doses_security.sql`, `plans-api.mjs`, all 184 existing |
| 2 | **Phase 6:** send changes with their time and the plans between | `data/sync/gateway.ts`, `data/local/outbox.ts`, `domain/sync/plan.ts` | `sync_plan_step`, which calls the existing `sync_medication_schedule` | `sync-e2e`, `sync-random`, `gateway` |
| 3 | **Phase 6:** every local change also adds a plan row, in the same transaction | `data/local/store.ts`, `repositories.ts`, `apply.ts` | `plan_revisions` | `local-repositories`: every kind of change |
| 4 | **Phase 6:** doses in the run | `data/sync/engine.ts`, `gateway.ts` | `sync_doses`, `pull_dose_changes` | `sync-e2e`, `sync-random` |
| 5 | **Phase 6:** a medicine with answers isn't forgotten when added and deleted offline | `domain/sync/records.ts` | — | `sync-rules` |
| 6 | **Phase 6:** doses in recovery, notices and sign-out | `rescue.ts`, `attention.ts`, `accounts.ts`, `ConflictScreen.tsx` | `outbox`, `conflicts` | `accounts`, `offline`, `sign-out` |
| 7 | **Phase 5:** no reminder for an answered dose; its shown notification goes away | `domain/reminder-plan.ts`, `ReminderSync.tsx`, `notification-gateway.ts` | — | `reminders` |
| 8 | Phone database version 2 | `data/local/schema.ts` | Appendix A | `local-database` |
| 9 | Shared types | `packages/types`: `DoseLog`, `DoseStatusHistory`, `DoseStatus` without `snoozed` | — | typecheck |

**New files:** `domain/doses.ts` (calculation and rules), `data/local/doses.ts`, `data/dose-repository.ts`, `features/doses/`, `features/history/`.

Until an installed app is updated, it keeps using the old functions, and its changes are still in the plan history [Tested].

---

# 8. Screens

**Today:** groups Due, Upcoming, Taken, Skipped, Missed, shown only when not empty. Each dose has name, strength and form, time, label, instructions and status. **Taken** and **Skip** save with one tap, with **Undo**. A late dose from yesterday stays under Due until its limit. Other days on the strip are a plan only.

**Dose sheet:** change the answer, the time or an optional note; see earlier answers. Nothing changes without Save.

**History:** month calendar, the day's list, a filter by medicine including deleted ones, and counts of taken, skipped and missed. No percentage or score. Days are planned dates, so travel never moves them. "Corrected" appears when a person changed an answer.

**While other devices' news may be missing**, the existing "Offline" line is shown on History too. While the first download runs: "Loading older history…".

**Privacy:** notifications keep their setting. Logs contain counts and kinds only.

**Web preview:** has no local database, so it shows that doses need the phone app.

---

# 9. Automated tests

Everything marked [Tested] is rewritten as a permanent test with the real app code. All use fixed clocks and disposable databases, never `meditrack-dev`.

| File | Covers |
| --- | --- |
| `scripts/tests/dose-plans.test.mjs` | Which doses were due: every case of section 2, random histories, clock changes, travel, wrong phone clock |
| `scripts/tests/dose-rules.test.mjs` | Answers, taking back, limits, conflict table |
| `scripts/tests/local-database.test.mjs` | Upgrade: section 6, every statement interrupted, process killed |
| `scripts/tests/local-repositories.test.mjs` | Every kind of change adds its plan in the same transaction; answer and outbox entry together or not at all; history queries |
| `supabase/tests/doses_security.sql`, `doses-api.mjs`, `plans-api.mjs` | Section 3 and 4, races, paging |
| `scripts/sync/sync-e2e.test.mjs`, `sync-random.test.mjs` | The cases below, with the real engine |
| `doses.test.tsx`, `history.test.tsx`; `today`, `offline`, `reminders`, `sign-out` | Screens, offline, corrections, questions, reminders |
| Regression | All Phase 2 to 6 tests. None removed or weakened; `today.test.tsx` gains actions, which will be listed |

| Case from the review | Draft | Real engine |
| --- | --- | --- |
| Two devices create the same dose at once | Passed | `sync-e2e` |
| One records while the other has an unsent answer | Passed | `sync-e2e` |
| One records while the other changes the medicine | Passed | `sync-e2e` |
| Concurrent corrections | Passed | `sync-e2e` |
| Schedule changes while offline | Passed | `sync-e2e`, `sync-random` |
| Account switch during dose sync | Passed for requests | `accounts`: switch in the middle of a page and of a batch |
| App ended during an upload of many doses | Passed as lost answers | `sync-e2e`: stopped at every step |
| Lost responses for doses and history | Passed | `sync-e2e`, `sync-random` |
| Back after several days | Passed | `sync-e2e` |

---

# 10. Android tests, installed build

| # | Check | Expected |
| --- | --- | --- |
| A1 | Take, skip and undo online | At once; on the server in seconds |
| A2 | Change the time, add a note, correct yesterday's dose | Shown with the earlier answer |
| A3 | A1 and A2 in airplane mode, restart the app, reconnect | Nothing lost, each sent once |
| A4 | Restart the phone offline with answers waiting | Still there |
| A5 | Kill the app while 10 doses are sent | Nothing lost or doubled |
| A6 | App closed past the limit | Missed; can be recorded |
| A7 | Move a due dose, rename the medicine | Old dose keeps time and name |
| A8 | Pause, archive, delete | History unchanged |
| A9 | Change the timezone both ways | No past day changes; no dose asked twice |
| A10 | Take a dose before its reminder | No reminder for it; others arrive |
| A11 | Tap a reminder, then record | Notification goes away |
| A12 | Second device changes the schedule while the phone is offline for a day | Right plan for each day after reconnecting |
| A13 | Different answers on two devices | Question; each choice works |
| A14 | Update over the Phase 6 build with changes waiting | Data and reminders kept |
| A15 | 10 medicines, a year of records | Today and History open in under a second |
| A16 | Two accounts | Neither sees the other's doses |

A12 and A13 need a second signed-in device. A15 uses data made inside a development build.

# 11. iOS tests, installed build

A1 to A16 on an iPhone, plus: an answered dose frees its place among the 50 pending reminders (I1); date and time fields with VoiceOver and large text (I2). **All blocked** without an iPhone and an Apple Developer account. Android and desktop results don't count for iOS.

---

# 12. Remaining risks and limits

| Risk | Effect | Handling |
| --- | --- | --- |
| While offline, a phone knows only its own plans | Its missed doses may be wrong until it syncs | Corrected when it syncs. "Offline" is shown |
| Another device's change arrives days later | Missed doses of those days change | Intended. Answers never change |
| A phone clock that is wrong **when a plan is changed** | That change counts from the wrong time, within the limits of section 2.1 | Can't be detected reliably offline |
| A phone clock that is wrong now | Wrong "missed" on that phone | Disappears when the clock is right, as nothing was stored |
| Moving 08:00 to 09:00 after taking 08:00 | 09:00 is shown as due the same day | That is how Phase 4 works. Not called missed. The app doesn't decide whether to take it |
| History before this version | Unknown | Starts when tracking starts |
| "Keep mine" after the medicine was deleted elsewhere makes a new medicine (Phase 6) | Its older doses stay in History, but not on the new medicine's page | Accepted |
| More than 100 plan changes of one record in one offline period | The oldest of them are joined | Accepted |
| Future reports on the server, such as export | "Missed" isn't in a table there | They need the same calculation. The plan history makes it possible |
| `uuid-ossp` must exist on the server | The id check needs it | Present on `meditrack-dev` (checked). The migration fails cleanly without it |
| More moving parts in Phase 6 code | New mistakes there | Changes 2 to 6 keep all existing tests, plus the random test |
| Same author for design, code and tests | Blind spots | An outside review of sections 2 to 5 is worthwhile |

Phase 6's open items, such as encryption, iOS backup and emailed codes, stay separate.

# 13. Steps after approval

Each ends with changed files, exact results, open issues and commit status, then your approval.

| Step | Work | Done when |
| --- | --- | --- |
| **1** | Migration file and server tests, local only | All server tests, old and new |
| **2** | Phone database version 2; calculation and answer rules; types | `dose-plans`, `dose-rules`, upgrade tests |
| **3** | Plan rows with every local change; dose repository | `local-repositories` |
| **4** | Sync of plans and doses; recovery; sign-out | `sync-e2e`, `sync-random`, `accounts` |
| **5** | Today; reminders for answered doses. **Needs the migration on `meditrack-dev`** | Screen tests, your phone |
| **6** | Dose sheet, corrections, conflict question | Screen tests, light and dark |
| **7** | History and calendar; sample data removed | Screen tests |
| **8** | Full checks, Android build, phone tests, report | Your review |

Steps 3 and 4 grew since revision 1. I expect 30 to 60 minutes of my own work for most steps and up to twice that for step 4; your reviews and the phone checks come on top.

# 14. Decisions needed

| # | Question | Recommendation |
| --- | --- | --- |
| 1 | **Calculate "missed" instead of storing it?** Your Phase 7 brief lists MISSED as a status to record | **Yes.** It can't be forged, can't overwrite an answer, needs no conflict rule, and corrects itself when another device's change arrives. On screen it is the same |
| 2 | **Keep the full plan history on the server?** New table and two triggers on existing tables | **Yes.** There is no other way to know past plans |
| 3 | **Change how Phase 6 sends medicines and schedules** (changes 2 to 6 in section 7)? | **Yes.** Otherwise plans between two offline edits are lost |
| 4 | Change Phase 5: no reminder for an answered dose? | **Yes** |
| 5 | TAKEN on two devices at different times: ask? | **Yes.** It could have been two doses |
| 6 | 5 minutes of tolerance for "not in the future"? | **Yes.** Zero would refuse correct answers from phones a few seconds ahead |
| 7 | A slot answered and then moved the same day: not called missed? | **Yes** |
| 8 | One history row for every answer, also the first? Revision 1 left the first out | **Yes.** Only then is history complete and checkable |
| 9 | Record early only within 24 hours before the planned time; the app offers it only on the dose's own day? | **Yes** |
| 10 | Tracking starts with this version, without filling in the past? | **Yes** |
| 11 | Copy name, strength, unit, form and label, not instructions; optional note? | **Yes** |
| 12 | Leave out snooze and unscheduled doses? | **Yes**, they aren't in the brief |

**Separate approvals later:** applying the migration · each commit and push · the fourth Android build · any change in `meditrack-dev`.

---

# Appendix A — Phone database, version 2

The second entry of `MIGRATIONS` in [schema.ts](../apps/mobile/src/data/local/schema.ts)

# Appendix B — Server migration

[20261219120000_dose_tracking.sql](../supabase/migrations/20261219120000_dose_tracking.sql)
