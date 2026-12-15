# MediTrack — Phase 3 Final Audit (Medicine Management)

Date: 2026-12-15 · Scope: uncommitted Phase 3 working tree on top of `cab0abb`, and the `meditrack-dev` database.

## Closure status (2026-12-15, checked against commit `e5139fd`)

**Current verdict: ready for owner acceptance.** No open blocker. A2, A3, A5, A6 and A7 are proposed as accepted known issues, pending the owner's decision. The two-account check on `meditrack-dev` has since passed (below).

This section is current. Everything from section 1 onwards is the original audit, kept as written; its A1 and A4 findings and its line numbers describe the code before the fix and commit. The independence caveat in section 1 also applies here.

### A1 — fixed

| Check | Result | Evidence in current code |
| --- | --- | --- |
| A retried add writes only if the record is still at version 1 | Yes | `medication-repository.ts:219–220`; the write itself also filters on `version = 1` (`:177`), so a change landing in between is caught |
| A newer version is never written to | Yes | `:219` raises a conflict before any write. If the stored record already matches what was typed, it is returned without writing (`:218`) |
| The conflict reaches the UI with the current record | Yes | `:186`, `:219` → `AddMedicationScreen.tsx:23–25` |
| Both choices are offered | Yes | `AddMedicationScreen.tsx:50–64`. "Keep what I typed" needs a second Save, which is version-checked (`:81`) and can conflict again |
| The list reloads | Yes, after any failed add (`hooks.ts:82`) and after an edit conflict (`hooks.ts:63–72`, `:88`) | See A7 for the case not covered |
| Regression test | Passes | `medications.test.mjs:268`: no write is attempted on a newer version, and a last-moment change is still a conflict |

Also replayed earlier the same day on a phone (Expo Go, throwaway database): the message, both choices and the list reload worked. The list reload has no automated test.

The fix relies on every writer raising the version. Until A2 is done, a direct API write that skips the version would still look untouched.

### Known issues

| ID | Severity | Status | Proposed handling |
| --- | --- | --- | --- |
| A1 | Medium | **Fixed** | — |
| A2: database does not enforce version checks | Medium | Open | Defer: first task of Phase 4, before other tables copy the pattern. Must precede sync or a second client |
| A3: medications beyond 1,000 are missing without warning | Low | Open | Accept; warn or page later. Dose history needs paging from the start |
| A4: work not committed | Process | **Resolved** (`e5139fd`) | — |
| A5: a medication deleted elsewhere can stay visible if already open | Low | Open, not reproduced | Accept; fix with the next change to that screen |
| A6: no automated tests for hooks or screens | Low | Open | Accept; needs a decision on a test library |
| A7 (new): after an **edit** whose reply is lost, the list is not reloaded, so it may show the old text until it next refreshes | Low | Open, from code reading | Accept; display only, no data is lost |

### Test results

| Command | Result |
| --- | --- |
| `pnpm turbo typecheck lint test --force` | Pass: 14/14 tasks, none cached |
| Medication tests | 23/23, none skipped, including the A1 regression test |
| `pnpm test:db` | 40/40 on a throwaway PostgreSQL 16 container |

Not re-run: web build and `expo-doctor`.

### Phone test on `meditrack-dev`

Run on 2026-12-15 from a POCO C71 (Android 15, Expo Go 58) as a guest, using one fictional entry. Each step was confirmed in the database with a read-only query.

| Action | On the phone | In the database |
| --- | --- | --- |
| Edit | Generic name and strength saved and shown | Values stored, version 1 → 2 |
| Archive | Confirmation, then moved from Active to Archived | `is_active` false, details kept, version 3 |
| Restore | Back in Active | `is_active` true, version 4 |
| Delete | Confirmation, then gone, also after a refresh | `deleted_at` set, row kept, version 5 |

No errors were logged. Edit conflicts were not repeated on `meditrack-dev`; they were tested on the phone against a throwaway database.

### Two-account check on `meditrack-dev`

Run on 2026-12-15 on the same phone, with two guest accounts and one fictional entry.

| Step | Result |
| --- | --- |
| Guest A adds an entry | Saved under A's account and shown in A's list |
| Sign out, continue as a new guest (B) | The database shows a separate account with no medications |
| B opens Medications | Empty; A's entry was not seen while the list loaded |
| B opens A's entry by its direct link | "Medication not found" |
| Read-only query afterwards | A's entry is still there at version 1, not deleted |

This covers reading only. Changing or deleting another account's entry was not attempted on `meditrack-dev`; the local database tests cover it.

### Git

- Branch `master`. Phase 3 is commit `e5139fd` (42 files), already pushed to `origin/master` at the owner's request before this checklist. It was not amended, so its message is "Phase 3: medicine management".
- The working tree was clean before this report was updated. `git diff --check` found no problems in it or in the Phase 3 commit.
- All 42 files belong to Phase 3. Two Phase 2 files were changed for it: `auth-utils.ts` (allows the medication screens) and `AppProviders.tsx` (clears cached data when the user changes). The three Phase 2 migrations are untouched.
- A pattern scan of the full history found no keys, tokens or passwords. No real `.env` file, build output or temporary file is tracked; only the `.env.example` templates.

### Migration

Read-only check of `meditrack-dev`: `20261215120000_medications` is recorded as applied, and its recorded SQL has the same hash as the repository file (ignoring whitespace and semicolons). RLS is on with three owner-only policies; clients cannot delete rows or change the owner; signed-out users have no access.

### Remaining manual verification

1. iOS, light mode, screen reader, large text, and a standalone build.
2. The hosted API row limit (Dashboard → API settings).

Phase 4 has not been started.

## 1. Original audit verdict: PASS WITH ISSUES

Database security, archive/delete behaviour and the phase boundary hold up. One concurrency requirement **fails**: retrying an "add" whose reply was lost can silently overwrite a newer change (A1). It is narrow, reproducible, and should be fixed before acceptance.

**Independence:** this audit was done by the same assistant that wrote Phase 3. It is not an independent review. To offset that, the checks below were run again or written fresh for this audit. A second reviewer is still worthwhile.

**Changes made:** this file only. Nothing was written to Supabase. Probes ran in throwaway local containers, since removed.

### Issues

| ID | Severity | Issue | Status |
| --- | --- | --- | --- |
| A1 | **Medium — fix before acceptance** | Retried "add" can overwrite a newer edit | Reproduced |
| A2 | Medium — fix before offline sync or any second client | Version check exists only in the app; the database accepts unversioned updates | Reproduced |
| A3 | Low now | Beyond 1,000 medications, rows are silently missing from the list and search | Reproduced |
| A4 | Process — resolve before acceptance | The migration is live, but it and all Phase 3 code are uncommitted | Verified |
| A5 | Low | A medication deleted on another device can stay visible from cache, with a notice, if its details were open | Inferred from code |
| A6 | Low | No automated tests for hooks or screens; the A1 case was not covered | Verified |

Evidence labels used below: **[Code]** source inspection · **[Test]** automated tests re-run for this audit · **[Probe]** one-off check against a throwaway PostgreSQL 16 + PostgREST 13 · **[Remote]** read-only inspection of `meditrack-dev` · **[Device]** earlier phone session, not repeated for this audit.

Unless stated otherwise, line numbers refer to `apps/mobile/src/data/medication-repository.ts`.

## 2. Findings

### 2.1 Optimistic concurrency — FAIL on one requirement, otherwise pass

| Requirement | Result | Evidence |
| --- | --- | --- |
| Updates filter by id and expected version | Pass | [Code] 171–177 (edit, archive, restore), 229–236 (delete) · [Test] `medications.test.mjs` |
| Version increments | Pass | [Code] 172, 231 · [Test] |
| Simultaneous updates cannot both win | Pass, for versioned writes | [Probe] two open transactions at version 1: the first updated 1 row, the second 0 |
| Stale version detected | Pass | [Code] 179–183, 238–241 · [Test] · [Device] both conflict choices |
| Lost reply does not create a duplicate | Pass | [Code] 204–214, client-chosen id and primary key · [Test] · [Probe] |
| Lost reply on **update** does not overwrite newer data | Pass | [Probe] reported a conflict and kept the newer text |
| Lost reply on **add** does not overwrite newer data | **Fail (A1)** | [Probe], below |

**A1 — retried add overwrites a newer edit.** Lines 209–213: when the id already exists, the code reads the row and updates it using *that row's current version*. That version always matches, so the check protects nothing.

Reproduced:

1. Phone saves a new medication. The server stores it, but the reply is lost and the phone shows a connection error.
2. Another device edits it to "newer edit from tablet".
3. The user taps Save again on the phone.
4. Result: **reported as saved, version 3, and the tablet's text is gone.** No conflict is shown.

It needs a lost reply, the same account on a second device, and an edit before the retry, so it is unlikely. The loss is silent, though, which the requirement forbids.

*Recommendation:* treat the row as our own earlier attempt only if it is still at version 1; otherwise raise a conflict. The Add screen would also need to offer the conflict choices that Edit has. Add a test for it.

**Where protection is enforced.** The comparison is atomic because it is part of the SQL `UPDATE` filter, but *requiring* it is **application-level only (A2)**. [Probe] As a signed-in user calling the API directly:

- an update with no version filter succeeded and left the version unchanged, so other devices would not notice it;
- the version could be set to any number, including −5.

This affects only a user's own rows, so it is an integrity risk rather than a data leak. It follows the documented Phase 2 convention, but any future client or sync bug would bypass it.

*Recommendation:* a trigger that rejects updates unless the new version is exactly the old version plus one. That guarantees every change is visible to other devices. Callers must still send the version they expect.

### 2.2 Archive and delete — PASS

| Requirement | Result | Evidence |
| --- | --- | --- |
| Archive / restore change only `is_active` | Pass, with a note | [Code] 219–226 · [Test] asserts the exact body. `version` also increments, and a trigger sets `updated_at`, by design |
| Delete sets `deleted_at` | Pass | [Code] 231 |
| No permanent delete available | Pass | [Code] no `.delete(` call in the mobile or web source · [Remote] no DELETE or TRUNCATE privilege, no DELETE policy · [Test] database refuses it |
| Archived and deleted handled separately | Pass | [Code] deleted rows are excluded by the query (193, 153); archived rows by the filter, `src/domain/medication.ts:84` |
| Deleted rows cannot reappear in lists | Pass | [Code] every list read has the filter, and the filter sits before active/archived · [Device] |

Notes:

- The app has no undelete, but a direct API call can clear `deleted_at` on the user's own row [Probe]. Decide before sync whether deletion should be final.
- `deleted_at` uses the phone's clock (231). A server timestamp is better for later sync.
- **A5:** after a deletion elsewhere, a refresh reports "no longer exists", but the details screen keeps showing cached data because it checks for data before errors (`MedicationDetailScreen.tsx:45–46`). Lists are unaffected.

### 2.3 Database security — PASS

All [Remote] unless noted.

| Requirement | Result |
| --- | --- |
| RLS enabled | Yes, on `medications` |
| SELECT / INSERT / UPDATE limited to the owner | Yes: three policies, each `user_id = auth.uid()`, for `authenticated` only. UPDATE checks both the old and new row |
| Clients cannot change `user_id`, `id`, `created_at`, `updated_at` | Yes: none are in the updatable column list. `user_id` cannot be sent on insert either; it defaults to the session user |
| No permanent delete by signed-in users | Yes: no DELETE, TRUNCATE, REFERENCES or TRIGGER privilege |
| Signed-out (`anon`) access | None. A live signed-out read returned 401 "permission denied" |
| Grants and policies work together | Yes: grants limit columns and actions, policies limit rows. Neither role bypasses RLS or inherits another role |
| No way around through other objects | No views in `public`. The only `SECURITY DEFINER` function is the Phase 2 sign-up trigger |
| Live schema matches the repo file | Yes: the recorded migration and the local file have the same hash, ignoring whitespace and semicolons |

- **Meaning of "anonymous":** guests are real signed-in users with the `authenticated` role. They can reach their own rows only, which is intended and is why Supabase's advisor flags it.
- **Two-user isolation** was shown by the 40 local database checks [Test] and the policies match the live ones. It was **not** exercised with two real accounts on `meditrack-dev`.
- `service_role` has full access, as Supabase designs it. A search found no reference to it in the mobile or web source.

### 2.4 Data handling and scale — acceptable now, with a limit

- **The limit is silent (A3).** `list()` (190–198) sets no limit or page. [Probe] With 1,501 medications and a 1,000-row API limit, 1,000 came back; the newest was missing from both "Recently updated" and search, with no message. The limit is set in `supabase/config.jsonc:20`; the hosted project's own setting was **not** readable and is assumed to be Supabase's default of 1,000. Archived rows count towards it.
- **Search and sort** run on the phone over loaded rows (`src/domain/medication.ts:76–94`), so they are correct only while everything is loaded. Search also matches generic names.
- **Performance is not a concern at realistic sizes.** Each refresh downloads every column, including notes of up to 1,000 characters.
- **Indexes:** [Remote] the query plan uses the owner part of an index and then sorts. The `lower(name)` part does not help, because the query sorts by plain `name`. The other index is currently unused, as expected with one row.
- **Is pagination needed?** Not for a personal medication list. It will be for dose history.

*Recommendations for later:* detect and report a full page now or soon; if lists grow, page by name and id and move search, filter and sort to the server together; load notes only on the details screen; use pagination from the start for dose logs.

### 2.5 Phase boundary — PASS

[Code] A search of all Phase 3 additions for schedule, recurrence, reminder, notification, dose, outbox, sync, SQLite and refill terms found only comments, test file names and ordinary JavaScript `async`.

| Excluded | Result |
| --- | --- |
| Scheduling, recurrence | None. The schedule types and schema in `packages/` predate Phase 3 |
| Notification scheduling | None. `notifications-spike.ts` is from the first commit, unchanged, and only checks capabilities |
| Dose tracking / history | None. Today, Schedule and History still show labelled Phase 1 sample data |
| Offline sync | None. `sqlite-spike.ts` is also from the first commit and unchanged |

No dependencies were added.

## 3. Evidence summary

| Source | What it supports |
| --- | --- |
| Source inspection | Sections 2.1, 2.2, 2.4, 2.5 |
| Automated tests, re-run uncached | Typecheck, lint, tests: 14/14 tasks; medication tests 22/22; database checks 40/40 |
| New probes | Simultaneous updates, A1, A2, A3, lost replies, undelete |
| Remote read-only queries | Section 2.3, query plan, applied migration |
| Device (earlier the same day) | Screens against a throwaway database; on `meditrack-dev`, only **list and add** |

The web build and `expo-doctor` were not re-run. `expo-doctor` last reported one pre-existing failure: three Expo packages have newer patch releases.

## 4. Risks

**Security:** no cross-user access path was found.

**Concurrency and integrity:**

1. A1: silent loss of a newer edit after a retried add.
2. A2: the database does not enforce versioning. The risk grows with sync or a second client.
3. A4: the live database is ahead of git. If the working tree is lost, so is the source for a live table.

## 5. Remaining manual verification

1. On `meditrack-dev`: edit, archive, restore, delete and an edit conflict from the phone.
2. On `meditrack-dev`: two real accounts cannot see each other's medications.
3. iOS, light mode, screen reader, large text.
4. A standalone build; all device work used Expo Go.
5. The hosted API row limit (Dashboard → API settings).
6. Remove the "Testacillin" test entry from `meditrack-dev`.

## 6. Ready for formal acceptance?

**Not yet.** Two things first:

1. Fix A1 and add a test for it.
2. Commit the Phase 3 work, including the applied migration (A4).

After those, Phase 3 can be accepted with A2, A3, A5 and A6 recorded as known issues. Checks 1 and 2 in section 5 are strongly recommended beforehand.

## 7. Can Phase 4 safely begin?

**Yes, once the two items above are done.** Nothing in the schema blocks scheduling; a schedules table can reference `medications(id)`.

Recommended early in Phase 4:

- Add database-enforced versioning (A2) before more tables copy the same pattern.
- Decide what archiving or deleting a medication does to its schedules.
- Confirm the remaining phase numbers in the roadmap.

Phase 4 has not been started.
