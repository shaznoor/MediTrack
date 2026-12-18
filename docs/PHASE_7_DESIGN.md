# Phase 7 — Dose tracking and history: design report, revision 2

Date: 2026-12-18 · Based on commit `a32915f` · Status: **approved with all twelve recommendations. Step 1 is done; nothing is applied to a hosted project.**

> **Step 1, 2026-12-18.** Migration `20261219120000_dose_tracking.sql` and its tests (`supabase/tests/plans-api.mjs`, `doses-api.mjs`). Tightened since the approved draft: made-up timezones such as "Mars+3", which Postgres accepts, are refused; plans sent from a phone are checked for impossible dates, repeated times, unknown weekdays and size; the time of a conflict decision is checked like any answer. All tests of rules go through the API or as the database owner in the two files above, so the planned `doses_security.sql` isn't needed. **Appendix B is the migration file itself from now on.**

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

# Appendix A — Phone database, version 2 (proposed)

```sql
-- Version 2: plan history and dose records. One transaction, like every upgrade.

-- Every plan that was in force, from the server or made here. Screens calculate
-- due and missed doses from these, never from the current schedule alone.
CREATE TABLE plan_revisions (
  row_id        INTEGER PRIMARY KEY,              -- order in which they were made here
  user_id       TEXT NOT NULL REFERENCES meta (owner_id),
  entity        TEXT NOT NULL CHECK (entity IN ('medication', 'schedule')),
  entity_id     TEXT NOT NULL,
  medication_id TEXT NOT NULL,                    -- no foreign key: history outlives the medication's row
  version       INTEGER,                          -- the server's; null = not sent yet
  part          INTEGER NOT NULL DEFAULT 0 CHECK (part BETWEEN 0 AND 100),
  valid_from    TEXT NOT NULL,
  zone          TEXT NOT NULL CHECK (length(zone) BETWEEN 1 AND 64),
  content       TEXT NOT NULL CHECK (json_valid(content)),
  local_revision INTEGER                          -- made here: the record's revision it belongs to
) STRICT;
CREATE UNIQUE INDEX plan_from_server ON plan_revisions (entity, entity_id, version, part) WHERE version IS NOT NULL;
CREATE INDEX plan_of_medication ON plan_revisions (medication_id, entity, entity_id);

-- What people recorded. The row shows the newest answer, sent or not.
CREATE TABLE dose_logs (
  occurrence_id        TEXT PRIMARY KEY NOT NULL CHECK (length(occurrence_id) = 36 AND occurrence_id = lower(occurrence_id)),
  user_id              TEXT NOT NULL REFERENCES meta (owner_id),
  medication_id        TEXT NOT NULL,
  schedule_slot_id     TEXT NOT NULL,
  scheduled_local_date TEXT NOT NULL CHECK (scheduled_local_date IS date(scheduled_local_date)),
  scheduled_local_time TEXT NOT NULL CHECK (scheduled_local_time GLOB '[0-2][0-9]:[0-5][0-9]' AND scheduled_local_time < '24:00'),
  timezone             TEXT NOT NULL CHECK (length(timezone) BETWEEN 1 AND 64),
  scheduled_at         TEXT NOT NULL,
  medication_name      TEXT NOT NULL CHECK (length(medication_name) <= 120 AND trim(medication_name) <> ''),
  dosage_amount        REAL CHECK (dosage_amount > 0),
  dosage_unit          TEXT CHECK (length(dosage_unit) <= 20),
  form                 TEXT CHECK (form IN ('tablet','capsule','liquid','inhaler','injection','patch','drops','cream','other')),
  slot_label           TEXT CHECK (length(slot_label) <= 60),
  status               TEXT NOT NULL CHECK (status IN ('taken', 'skipped', 'pending')),
  taken_at             TEXT,
  answered_at          TEXT NOT NULL,
  note                 TEXT CHECK (length(note) <= 500),
  version              INTEGER CHECK (version >= 1),   -- the server's; null = never confirmed
  CHECK ((status = 'taken') = (taken_at IS NOT NULL))
) STRICT, WITHOUT ROWID;
CREATE INDEX doses_by_day ON dose_logs (scheduled_local_date, scheduled_at);
CREATE INDEX doses_by_medication ON dose_logs (medication_id, scheduled_local_date);

-- Confirmed rows are copies of the server's. Rows without a version are answers
-- given here that still wait, in the order of `row_id`; their id never changes.
CREATE TABLE dose_status_history (
  row_id        INTEGER PRIMARY KEY,
  answer_id     TEXT NOT NULL UNIQUE CHECK (length(answer_id) = 36),
  occurrence_id TEXT NOT NULL REFERENCES dose_logs (occurrence_id),
  version       INTEGER CHECK (version >= 1),
  from_status   TEXT,
  to_status     TEXT NOT NULL CHECK (to_status IN ('taken', 'skipped', 'pending')),
  from_taken_at TEXT,
  to_taken_at   TEXT,
  reason        TEXT NOT NULL CHECK (reason IN ('answer', 'correction', 'note', 'conflict')),
  not_kept      TEXT CHECK (not_kept IS NULL OR json_valid(not_kept)),
  note          TEXT CHECK (length(note) <= 500),    -- only while waiting
  answered_at   TEXT NOT NULL,
  made_here     INTEGER NOT NULL CHECK (made_here IN (0, 1))
) STRICT;
CREATE UNIQUE INDEX history_versions ON dose_status_history (occurrence_id, version) WHERE version IS NOT NULL;

-- Calculated from plan_revisions, only to make screens fast. Never sent, can be
-- rebuilt at any time, and is when a plan from before now arrives.
CREATE TABLE due_doses (
  occurrence_id        TEXT PRIMARY KEY NOT NULL,
  medication_id        TEXT NOT NULL,
  schedule_slot_id     TEXT NOT NULL,
  scheduled_local_date TEXT NOT NULL,
  scheduled_local_time TEXT NOT NULL,
  timezone             TEXT NOT NULL,
  scheduled_at         TEXT NOT NULL,
  medication_name      TEXT NOT NULL,
  dosage_amount        REAL,
  dosage_unit          TEXT,
  form                 TEXT,
  slot_label           TEXT
) STRICT, WITHOUT ROWID;
CREATE INDEX due_by_day ON due_doses (scheduled_local_date, scheduled_at);
CREATE INDEX due_by_medication ON due_doses (medication_id, scheduled_local_date);

ALTER TABLE meta ADD COLUMN dose_position INTEGER NOT NULL DEFAULT 0;  -- last change number stored
ALTER TABLE meta ADD COLUMN doses_loaded_at TEXT;                      -- null = older history still on its way
ALTER TABLE meta ADD COLUMN tracking_from TEXT;                        -- nothing is missed before this
ALTER TABLE meta ADD COLUMN tracking_zone TEXT;
ALTER TABLE meta ADD COLUMN calculated_until TEXT;                     -- due_doses is complete up to here
ALTER TABLE meta ADD COLUMN calculated_zones TEXT;                     -- and was calculated with these zones

-- SQLite can't change a CHECK, so these two are rebuilt to accept doses. A dose
-- has no medication_id here, because it may outlive the medication's row.
CREATE TABLE outbox_2 (
  op_id            TEXT PRIMARY KEY NOT NULL,
  owner_id         TEXT NOT NULL REFERENCES meta (owner_id),
  entity_type      TEXT NOT NULL CHECK (entity_type IN ('medication', 'schedule', 'dose')),
  entity_id        TEXT NOT NULL,
  medication_id    TEXT REFERENCES medications (id),
  operation        TEXT NOT NULL CHECK (operation IN ('CREATE','UPDATE','ARCHIVE','RESTORE','DELETE')),
  state            TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'in_flight', 'conflict', 'failed')),
  expected_version INTEGER,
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
  CHECK ((entity_type = 'dose') = (medication_id IS NULL)),
  CHECK ((sent_at IS NULL) = (sent_payload IS NULL)
     AND (sent_at IS NULL) = (sent_revision IS NULL)
     AND (sent_at IS NULL) = (sent_step IS NULL)),
  CHECK (state <> 'in_flight' OR sent_at IS NOT NULL)
) STRICT;
INSERT INTO outbox_2 (
  op_id, owner_id, entity_type, entity_id, medication_id, operation, state, expected_version,
  sent_step, sent_revision, sent_payload, sent_at, ever_sent, attempts, next_attempt_at, last_error, created_at, updated_at
) SELECT
  op_id, owner_id, entity_type, entity_id, medication_id, operation, state, expected_version,
  sent_step, sent_revision, sent_payload, sent_at, ever_sent, attempts, next_attempt_at, last_error, created_at, updated_at
FROM outbox;

CREATE TABLE conflicts_2 (
  entity_type    TEXT NOT NULL CHECK (entity_type IN ('medication', 'schedule', 'dose')),
  entity_id      TEXT NOT NULL,
  owner_id       TEXT NOT NULL REFERENCES meta (owner_id),
  medication_id  TEXT REFERENCES medications (id),
  kind           TEXT NOT NULL CHECK (kind IN ('both_edited', 'edited_here_deleted_there',
                                               'deleted_here_edited_there', 'second_schedule')),
  base_json      TEXT CHECK (base_json IS NULL OR json_valid(base_json)),
  local_json     TEXT NOT NULL CHECK (json_valid(local_json)),
  server_json    TEXT NOT NULL CHECK (json_valid(server_json)),
  server_version INTEGER NOT NULL,
  detected_at    TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (entity_type, entity_id),
  CHECK ((entity_type = 'dose') = (medication_id IS NULL))
) STRICT, WITHOUT ROWID;
INSERT INTO conflicts_2 (
  entity_type, entity_id, owner_id, medication_id, kind, base_json, local_json, server_json, server_version, detected_at, updated_at
) SELECT
  entity_type, entity_id, owner_id, medication_id, kind, base_json, local_json, server_json, server_version, detected_at, updated_at
FROM conflicts;

-- Stops the upgrade, and so undoes all of it, if a single row is missing.
CREATE TABLE upgrade_check (ok INTEGER NOT NULL CHECK (ok = 1)) STRICT;
INSERT INTO upgrade_check SELECT (SELECT count(*) FROM outbox) = (SELECT count(*) FROM outbox_2);
INSERT INTO upgrade_check SELECT (SELECT count(*) FROM conflicts) = (SELECT count(*) FROM conflicts_2);
DROP TABLE upgrade_check;

DROP TABLE outbox;
ALTER TABLE outbox_2 RENAME TO outbox;
CREATE INDEX outbox_medication ON outbox (medication_id);
DROP TABLE conflicts;
ALTER TABLE conflicts_2 RENAME TO conflicts;
CREATE INDEX conflicts_medication ON conflicts (medication_id);
```

# Appendix B — Server migration

[20261219120000_dose_tracking.sql](../supabase/migrations/20261219120000_dose_tracking.sql)
