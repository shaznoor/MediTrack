# Phase 8 — Dashboard, Calendar and Reports

**Status: DEFERRED — FUTURE RELEASE** (owner decision, 2026-12-21). Not completed, not cancelled.

This document keeps the Phase 8 Step 0 audit and design so that a later session can implement it without the original discussion. **Nothing in it is implemented.** No code, local schema, repository, Supabase migration or dependency was added for Phase 8.

## 0. Why it is deferred, and when it can start

**Reason (owner):**
- The core application already has substantial functionality.
- Too many features should not be added before the essential user experience is validated.
- The existing Today experience should first be made reliable using the actual Phase 7 dose-tracking data.
- Calendar and advanced reporting are useful enhancements, but not required for the initial MVP release.

**Conditions for starting implementation:**
1. The owner explicitly restarts Phase 8 with a new brief or approval. It is not started automatically, and its features are not moved into another phase without approval.
2. Phase 7 is the accepted implementation it depends on. **When work resumes, re-run the audit in §2 against the codebase as it is then**: repository methods, local schema version, indexes, screens and navigation may have changed during MVP work. Update this document first if anything differs.
3. The decisions in §5 are reconfirmed by the owner.
4. All Phase 2–7 regression suites pass before the first Phase 8 change.
5. The usual rules apply: one step at a time with approval; no hosted migration, hosted data change, cloud build or push without separate approval.

## 1. Objective

Help users understand, from actual application data only:
- which doses are coming up today, and what was already taken, skipped or missed;
- which days have medication activity, and what happened on a given date and for a given medication;
- how their recording has progressed over a day, a week and a month.

No hardcoded sample statistics, fabricated percentages or placeholder reports in production screens.

## 2. Audit at the time of design (codebase at `7af313f`, 2026-12-21)

Phase 7 was implemented, accepted and pushed (eight commits ending at `7af313f`). Migration `20261219120000_dose_tracking.sql` is applied to `meditrack-dev`. An EAS preview build of `7af313f` runs on the Android test phone. Not verified in Phase 7: missed doses and the two-device question on a phone; any iOS device.

### 2.1 Screens

| Screen | Route | State at design time |
|---|---|---|
| Today | `app/(tabs)/index.tsx` → `src/features/today/TodayScreen.tsx` | Real. Doses grouped Due, Upcoming, Taken, Skipped, Missed with Taken/Skip/Undo (`DoseCard`); "Earlier today" for doses planned before tracking began; 14-day strip of future plans from the Phase 4 engine (read-only). **No summary or progress.** |
| Medications | `app/(tabs)/medications.tsx` | Real (Phase 3). |
| History | `app/(tabs)/history.tsx` → `src/features/history/HistoryScreen.tsx` | Real (Phase 7 step 7). Monday-first month calendar with taken/skipped/missed marks; "This month: N taken, N skipped, N missed"; medication filter with 2+ medicines; day list opening the dose sheet. **Future days disabled; no planned activity; no week view; no medication breakdown; no reports.** |
| Dose sheet | `app/dose/[id].tsx` → `src/features/doses/DoseScreen.tsx` | Real. Corrections, notes, the two-answer decision. |
| Settings | `app/settings.tsx`, from the gear | Real. Not a tab. |
| Web | `apps/web` | Landing only. Mobile screens on the web preview say "History is in the phone app". |

Navigation: three tabs (Today, Medications, History) plus the central add button (`app/(tabs)/_layout.tsx`, `src/components/navigation/TabBar`).

No sample statistics remained in production screens (History's sample data was removed in Phase 7 step 7).

### 2.2 Data the phone could already answer (local SQLite, one file per account)

`DoseRepository` (`apps/mobile/src/data/dose-repository.ts`, local implementation `src/data/local/doses.ts`):

| Method | Gives | Phase 8 use |
|---|---|---|
| `today()` | Today's `DoseEntry`s with `state` (`taken`, `skipped`, `due`, `upcoming`, `missed`), `waiting`, `question`, `corrected`, plus `trackedSince` | Daily summary as a pure count over this list; no new query. |
| `day(date, med?)` | One planned date's entries | Selected calendar day; daily report. |
| `counts(from, to, med?)` | Per date: taken, skipped, missed. Same rules as `unanswered`: open doses within the window are not missed | Calendar marks; week and month totals. |
| `medications()` | Every medication with doses, deleted ones included, under its last name | Filter; medication breakdown. |

Supporting facts:
- `scheduled_local_date` (planned date) is stored on `dose_logs` and `due_doses`. Days never move with travel.
- `due_doses` is calculated from versioned `plan_revisions` from `meta.tracking_from` up to now by `refreshDue` (`src/data/local/plans.ts`). Past days are never re-derived from the current schedule.
- `meta.tracking_from`: nothing before it is missed. It syncs, and rewinds to the earliest start any device had (`dose-sync.ts`).
- `meta.doses_loaded_at`: null while older history is still downloading. **Gap:** History's `FirstDownload` only checks `lastSyncAt`, not this.
- Missed window: `profile.grace_window_minutes`, default 120.
- Snapshots: `dose_logs` keeps the medication name, dose and form as recorded.
- Indexes: `doses_by_day (scheduled_local_date, scheduled_at)`, `doses_by_medication (medication_id, scheduled_local_date)`, `due_by_day`, `due_by_medication`.
- Future plans: `planDay()` in `src/domain/day-plan.ts` (pure), used by Today's strip.
- No chart or SVG library is installed.

### 2.3 Answers to the brief's audit questions

1. Screens: §2.1.
2. Real vs placeholder: all real; missing are the Today summary, future planned days on the calendar, and reports.
3. Queryable locally: all dose facts, past planned doses, counts by date/status, the medication list. **No server query is needed.**
4. Derived: missed (time-based, never stored), due/upcoming, totals.
5. The model supports the reports; one new grouped query (by medication and status) is the only new SQL.
6. Indexes: none expected; proven by the performance test (§8, items 17–18).
7. Offline/sync/conflict display: reuse `SyncNotices`, the `waiting` and `question` flags and the sync state; add one "may be incomplete" line (§4.4).
8. Overlap with Phase 7: the History calendar, month counts, filter, day list and Today groups exist. Phase 8 **extends** them; it builds no second calendar and no second dose engine.

## 3. Features

### A. Today Dashboard
- Today's dose status grouped Due, Upcoming, Taken, Skipped, Missed (exists; reused).
- A daily activity summary card under the date, built only from `today()`:
  > **3 of 5 recorded** · 2 still to come — Taken 2 · Skipped 1 · Missed 0
  - A thin neutral bar of recorded vs still to come; no "good/bad" colours.
  - "Still to come" is split into **Due now** (time has come, still open) and **Later today** (time not yet come) in the caption and the accessibility label.
  - **Recorded** means a person answered. A delivered or dismissed reminder never counts as taken.
  - "Earlier today" doses (before tracking began) are left out and the card says so ("1 dose before recording began isn't counted").
- Uses actual Phase 7 dose records; works offline from local SQLite.
- Reuses existing dose actions and logic (`DoseCard`, `useQuickAnswer`, the dose sheet).
- Shows unsynced answers, two-answer questions and incomplete-history notices (§4.4).
- Empty state: "Nothing planned today"; no card on the web preview.

### B. Calendar
- Extends the existing History tab, which gets a **Calendar | Reports** switch at the top.
- Monthly calendar (existing), previous/next month navigation.
- Shows days with planned doses: recorded marks for past days and today; a hollow "Planned" dot for today's remaining doses and for future days.
- Future days are selectable **through the end of next month**; "Next month" allowed one month ahead. They show planned times from `planDay()` with no status and no actions.
- Selecting a past day or today shows the existing `day()` list.
- Past days without records stay plain; they are never marked missed unless a planned dose after `tracking_from` exists (the `counts` rule).
- Days before tracking began are dimmed, with "Recording began on …" when visible.
- Historical planned dates are kept across timezone changes.
- **Never creates persistent dose records for future dates**; future plans are calculated, never stored.

### C. Reports
- One view with a **Day | Week | Month** switch and previous/next arrows. Week runs Monday–Sunday.
- **Day:** planned, taken, skipped, missed, still to come; "4 of 6 recorded"; link to the day list.
- **Week:** recorded, taken, skipped, missed, still to come; daily breakdown of seven rows or bars.
- **Month:** doses with a known status, taken, skipped, missed; a daily activity chart (one small stacked bar per day from plain React Native `View`s); a medication-wise breakdown (name, taken/skipped/missed, a thin bar). Deleted medications appear under their recorded name with "(deleted)".
- Corrections are reflected (the current answer is counted; history keeps every version).
- Incomplete-history and unsynced-answer notices; works offline.
- **Counts only. No adherence percentage or score** (decision D2). A percentage needs a new owner decision; if ever reconsidered, the formula proposed in design was `taken / (taken + skipped + missed)` with the denominator on screen, excluding future, open and pre-tracking doses, never described as a medical measure.
- Neutral wording ("Missed: 2"); no alarming colours beyond the existing missed dot; no recommendations, targets or streaks.

## 4. Architecture and data

### 4.1 Sources
- **Phase 7 dose records are the source of truth.** Local SQLite is the mobile primary data source; the server is not queried for reports.
- Layering stays: screens → hooks → `DoseRepository` → SQLite. Maths in a pure `src/domain/` module.

### 4.2 Planned additions (not created)
- `src/domain/reports.ts` (pure, Node-tested):
  - `summarizeDay(entries, trackedSince)` → `{ planned, taken, skipped, missed, dueNow, later, beforeTracking }`
  - `totals(dayCounts[])`, `weekOf(date)`, `monthDays(month)` — date strings only, no millisecond arithmetic (leap years, DST).
- `DoseRepository` additions (local only; `noDoses` rejects as today):
  - `breakdown(from, to)` → per medication `{ id, name, deleted, taken, skipped, missed }`: the `counts` query grouped by medication, same indexes.
  - `coverage(from, to)` → `{ trackedFrom, historyComplete (doses_loaded_at not null), waiting, questions }`.
  - `counts`, `day`, `today` reused unchanged.
- Future planned days: `planDay()` over the active schedules already loaded (`useActiveSchedules`), at most ~40 days, never stored.
- Hooks: `useDaySummary`, `useMonthPlan`, `useReport(range)`, `useBreakdown(range)`, `useCoverage(range)`, all under the existing `dosesKey` so answers, corrections and syncs refresh them.
- **Database:** no server change. No local change expected; an index only if the performance test fails, as a new local schema version (never editing an existing one).

### 4.3 Data-correctness rules
- Use Phase 7 dose records as the source of truth.
- Do not count upcoming or open doses as missed.
- Do not count untracked days (before `tracking_from`) as missed, or count them at all.
- Do not count the same occurrence twice (identity is `occurrence_id`).
- Use historical medication snapshots from `dose_logs`.
- Group historical records by planned date (`scheduled_local_date`).
- Never treat an incomplete historical download as complete.
- Preserve account isolation (one database file per account).
- Local SQLite is the mobile primary data source.

### 4.4 States shown

| Situation | Shown |
|---|---|
| Older history downloading (`doses_loaded_at` null) | "Older history is still loading, so totals may be incomplete." |
| Answers not yet sent | Counted, with "Includes N answers not synced yet." |
| Two answers for one dose | Counted as this phone's answer, with "N doses have two answers to choose from" and the existing notice. |
| Offline | Works from local data; existing offline notice. |
| Correction | Current answer counted. |
| Deleted medication | Under its recorded name, "(deleted)". |
| Timezone change / travel | By planned date; nothing moves. |
| Before tracking / new device | Not counted, not missed; "Recording began on …". |
| Schedule can't be worked out | Existing "Some times may be missing" notice. |
| Web preview | "Reports are in the phone app." |

## 5. Product decisions (proposed defaults; reconfirm before implementation)

| Decision | Proposed choice |
|---|---|
| D1 Navigation | Three tabs; Calendar and Reports inside History |
| D2 Percentages | Counts only; no adherence percentage or score |
| D3 Future calendar range | Through the end of next month |
| D4 Charts | Native React Native `View` bars; no chart library |
| D5 Week start | Monday |
| D6 Performance target | Under 50 ms per month query on ~17,500 records in Node SQLite tests |

These decisions must not trigger any code change until Phase 8 is restarted.

## 6. Accessibility and UI requirements
- Follow the existing design system and tokens; light and dark themes.
- Large text: tested at the largest system font size; bars fall back to rows of numbers; the 7-column grid stays usable.
- Screen readers: each calendar day, bar and summary has a spoken label with the numbers ("Monday 5 January, 2 taken, 1 missed"); selected states announced.
- Accessible contrast for marks and bars; status never shown by colour alone (labels/legend).
- No dense charts, no excessive cards, neutral wording, no medical recommendations, no fabricated statistics.
- Dates and times follow the existing timezone rules.

## 7. Implementation steps (each stops for owner approval)

1. Dashboard query layer: `src/domain/reports.ts` (`summarizeDay`) and tests.
2. Today summary card with loading, empty, offline, sync and error states.
3. Calendar query layer: `useMonthPlan` (future planned days), `coverage`.
4. Calendar UI: selectable future days, planned dots, tracking-start caption, next month.
5. Reporting repository: `breakdown`, totals, week/month helpers, performance test.
6. Reports UI: Calendar | Reports switch, Day/Week/Month, bars, medication breakdown.
7. Regression and optimisation (tests 6–12, 17–18).
8. Full checks (typecheck, lint, Jest, local database and sync tests, web build, Android/iOS export, expo-doctor), phone tests, completion report, sample-data search.

## 8. Test plan (all 18 scenarios)

Node tests (`apps/mobile/scripts/tests`, real SQLite) and Jest screen tests (`src/test/offline.test.tsx` style, fake server). Fixed clocks only; fictional medicines only; never production or real medication data.

1. Daily summary: due, upcoming, taken, skipped, missed and before-tracking.
2. Weekly totals equal the sum of daily results.
3. Monthly totals equal the sum of daily results.
4. Open and future doses excluded from completed counts.
5. Untracked days are neither missed nor counted.
6. A correction changes the report.
7. Changing the phone timezone moves no historical doses.
8. Deleted medication remains in the breakdown using its recorded name.
9. Today and Reports work without network access.
10. An answer downloaded through sync changes report counts.
11. Switching accounts shows only the new account's numbers.
12. Partial history displays the incomplete-data notice.
13. Month-boundary handling.
14. Leap day: 29 February 2028.
15. DST transition days in Europe/London and America/New_York.
16. Empty states: no medicines, no doses and nothing this week.
17. Generated dataset of approximately 17,500 records (2 years × 6 medicines × 4 doses): month counts, medication breakdown and day queries each under 50 ms.
18. `EXPLAIN QUERY PLAN` verifies appropriate index usage.

Plus all existing Phase 2–7 regression suites, unchanged and passing.

## 9. Risks and dependencies

- **Depends on Phase 7** (`dose_logs`, `due_doses`, `tracking_from`, `doses_loaded_at`, `DoseRepository`) and the Phase 4 engine (`planDay`). Revalidate on restart (§0).
- **Overlap with Phase 7 screens:** extend History in place; no second calendar.
- **Future dots vs later edits:** a schedule change alters the future; future days are labelled "Planned" as of now.
- **Partial download shown as complete:** `coverage` and the "may be incomplete" line.
- **Large-text layout of bars and the grid:** tested at the largest size, with a numbers fallback.
- **A percentage read as a health score:** avoided by D2 (counts only).
- **Needs separate approval:** iOS device checks; any cloud build; any hosted migration or data change.
