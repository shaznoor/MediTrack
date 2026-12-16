# MediTrack — Phase 5 Report (Local Reminders)

Date: 2026-12-16 · Status: **code complete; automated tests pass; every Android test that Expo Go can run has passed.** Tapping a reminder, reboot, app update and our own channel need an installed build, and iOS needs an iPhone. Closing Phase 5 without them is the owner's decision.

The owner approved the design and all six recommendations at Gate 1. No database migration, server change or push notification was involved.

## 1. Status at a glance

| Group | Items |
| --- | --- |
| Verified on the Android phone | Permission explanation and prompt; refusing it; exact alarms; delivery with the app open, in the background and with its process ended; two medications at once; edit, pause, resume, archive and delete; timezone change; notifications switched off and on; names hidden |
| Verified by automated tests only | Tap handling; limits; failures; name setting; schedule types other than daily |
| Not verified anywhere | Tapping a real reminder; reboot; app update; anything on iOS; our own Android notification channel |
| Out of scope, not built | Taken/skipped/snooze, dose history, push, offline storage, server scheduling |

## 2. How it works

Schedules → Phase 4 engine → **plan** → **reconciler** → phone.

| File (`apps/mobile/src`) | Job |
| --- | --- |
| `domain/reminder-plan.ts` | Pure logic: which reminders should exist, limits, text, payload checks |
| `data/reminder-reconciler.ts` | Makes the phone's pending list match the plan |
| `data/notification-gateway.ts` | The only file that calls `expo-notifications` |
| `features/reminders/ReminderSync.tsx` | Runs it at launch, on reopening and after changes |
| `features/reminders/ReminderTaps.tsx` | Opens the medication for a tapped reminder |
| `features/reminders/ReminderStatus.tsx` | "Reminders are on/off" with the one step that fixes it |

The Phase 4 engine is unchanged. The schedule repository gained one read-only query, `listActive`, which joins each active schedule to its medication. It reads every page, or fails.

The [final audit](PHASE_5_FINAL_AUDIT.md) found four defects, fixed on 16 December.

**Rules**

- Identifier: `med-reminder:<occurrence_id>`. Setting one twice replaces it.
- Window: 30 days ahead, at most 50 pending on iOS (of Apple's 64) and 200 on Android, soonest first across all medications.
- One place is kept for "Open MediTrack to keep your reminders going", sent after the last planned reminder when more doses follow.
- If schedules can't be read, for example offline, reminders already set are left alone.
- Signing out cancels all reminders and clears any on screen.
- The first run of each app start sets every reminder again. Android keeps *listing* reminders whose alarms it dropped after a force stop.
- A reminder up to two hours overdue that Android hasn't shown yet is left alone.
- Cancelling comes before adding, so the platform limit is never passed.
- Logs contain counts only.

**Privacy:** names are hidden unless the user turns them on, when enabling reminders or in Settings. The payload holds a version, kind, time, medication id and occurrence id, all checked before use.

## 3. Found on the phone and fixed

| Problem | Fix |
| --- | --- |
| A failed permission request closed the dialog silently | Shows a message, logs the error code |
| Creating the Android channel fails in this Expo Go version, which would have stopped **every** reminder | Logged; reminders go out on the library's default channel |
| Reading the channel also failed, shown as "couldn't check" | Treated as "not switched off" |
| Without exact alarms Android may deliver up to **an hour** late, not minutes | The screen says so, and overdue reminders are kept for two hours |

The channel error happens even with no options set, and with or without an Expo project link, so it looks like an Expo Go fault. **Not confirmed:** it must be checked in a real build.

## 4. Automated tests

| Check | Result |
| --- | --- |
| `pnpm turbo typecheck lint test --force` | 14/14 tasks |
| Reminder plan, reconciler and schedule reading | 35/35 |
| Reminder screens, changes, permissions and taps | 26/26 |
| Notification gateway (mocked native module) | 5/5 |
| Phase 4 engine; Phase 4 and 3 screens; Phase 3 medications; Phase 2 sign-in | 27/27 in 5 machine timezones; 20/20; 23/23; pass |
| `pnpm test:db` | 144/144 (no database change in this phase) |
| `listActive` against real PostgREST (one-off) | 11/11 |
| Web build | Pass |

## 5. Phone results so far

POCO C71, Android 15, Expo Go 58.0.7, throwaway local database, fictional medication.

| Test | Result |
| --- | --- |
| Reminders off at first; no prompt until chosen | Pass |
| Explanation, then the system prompt | Pass |
| Prompt refused | Pass: reminders stay off and can be asked for again |
| Permission allowed | Pass: 61 alarms set (60 doses and the "keep going" notice) |
| Exact alarms off | Pass: notice shown. Android allowed itself 1 hour for tomorrow's doses |
| 19:40 dose, app in the background | Delivered 19:41:39 as "You have a dose scheduled for 19:40." |

**16 December, exact times allowed:**

| Test | Result |
| --- | --- |
| A1 Allow exact times | Pass: notice gone, all 61 alarms exact (Android's delay window is 0) |
| A2 App open | Pass: shown 0.3 s or less after 12:40 |
| A2 App closed | Pass: 12:43 dose, 0.4 s late |
| A2 App process ended | Pass: 12:49 dose, 0.5 s late, with no app process running beforehand |
| A3 Tap a reminder | **Blocked: Expo Go crashes** (below) |
| A4 Times edited on another device | Pass: 60 cancelled, new ones set on reopening |
| A4 Pause / resume / archive / delete | Pass: 91 → 31 → 91 → 31 → 0 alarms; the other medication's were untouched |
| A5 Two medications at 12:40 | Pass: two reminders |
| A6 Phone on Berlin time | Pass: home-time dose stayed at 13:26 India time; local-time dose set for 20:00 Berlin |
| A7 Notifications off, then on | Pass: 91 → 0 → 91; the screen followed |
| A8 Tap the reminder of a deleted medication | Blocked, as A3 |

**The tap crash is in Expo Go, not MediTrack.** Tapping starts Expo Go's own `LauncherActivity`, which fails with "Cannot access database on the main thread" before any of our code runs. The phone's log shows the same crash at 19:41:45 on 15 December, so the first version of this report was wrong to say that reminder was cleared before it was tapped. Alarms survive the crash. Our tap handling has only been tested automatically.

**On the phone now:** no test reminders are left, checked after a full restart of the app. Expo Go keeps separate data per project link, so 59 reminders from the temporary link had come back on 16 December; they were removed by opening the app under that link once. `app.json` is unchanged. Notifications and exact alarms are allowed for Expo Go.

## 6. Device test plan

A1, A2 and A4–A7 are done in Expo Go. **A3 and A8–A12 need an installed build**, because Expo Go crashes on taps and its channels, permissions and startup are not ours. Local Android builds currently fail on this PC (Windows path length), and the cloud build was stopped at the owner's request, so this still needs a decision.

| # | Android | Expected |
| --- | --- | --- |
| A1 | Allow exact times from the app | Notice disappears; reminders arrive within seconds |
| A2 | Reminder with the app open, in the background, and closed | Arrives in all three |
| A3 | Tap it in each of those states | Opens that medication once |
| A4 | Edit, pause, resume, archive, delete before it is due | Only current reminders arrive |
| A5 | Two medications at the same minute | Two reminders |
| A6 | Change the phone's timezone and reopen the app | "Use local time" moves; "Keep home time" doesn't |
| A7 | Turn notifications off and on in system settings | The screen follows; reminders return |
| A8 | Delete the medication, then tap its old reminder | "Medication not found" |
| A9 | Reboot without opening the app | Reminders still arrive. Those due while off are lost |
| A10 | Install an update | Reminders still arrive |
| A11 | Switch off the "Medication reminders" channel | The screen says reminders are off |
| A12 | Names shown, phone locked with private content hidden | Text hidden on the lock screen |

| # | iOS (needs an iPhone and an Apple Developer account) | Expected |
| --- | --- | --- |
| I1 | Allow, refuse and change permission | As Android; refusal leads to system settings |
| I2 | Repeat A2–A8 | Same |
| I3 | More than 50 doses in 30 days | 50 pending; the rest appear as the app is reopened |
| I4 | Reboot; phone off when one is due | Record what happens; not known |

Clock-change days are covered by the engine tests; on a device, set the date to the day before one.

## 7. Known limitations

- The app can only plan while it is open. If it isn't opened before the window runs out, reminders stop after the "keep going" notice.
- Changes made on another device apply when this phone's app is next opened.
- A force stop on Android silences reminders until the app is opened.
- Focus modes, battery savers and muted channels can hide or delay reminders. Delivery is never guaranteed.
- With exact alarms on, Android shows an alarm icon in the status bar.
- If some reminders can't be planned or set, the app says they may be missing and offers "Try again". It doesn't retry by itself until it is reopened or something changes.
- Names, when shown, are kept in the phone's notification storage, which Android may back up.
- A medication screen left open keeps showing old times when the app is reopened after a change on another device; the reminders themselves are right. Leaving and reopening the screen refreshes it. This predates Phase 5.
- The Today, Schedule and History tabs still show sample data.

## 8. Changes outside the code

- An empty Expo project, `@shaznoor/meditrack`, was created for the cloud build, then left unused. The repository doesn't refer to it. It can be deleted on expo.dev.
- No packages were added. `expo-dev-client` was tried and removed.
- The Phase 1 notification test button in Settings was removed, because it replaced the app's notification handler.

## 9. Next step

Choose how to make an installed Android build, run A3 and A8–A12, then owner review. Phase 6 has not been started.
