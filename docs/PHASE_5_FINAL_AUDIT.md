# MediTrack — Phase 5 Final Audit (Local Reminders)

Date: 2026-12-16 · Audited commit: `8835bce` · Verdict: **F1–F4 fixed; not ready for final acceptance until the installed Android build is tested.**

The audit confirmed four defects in unusual situations where reminders could be missing without the user knowing. **The owner approved all four fixes and they are now in the working tree, uncommitted** (section 4). Sections 1–3 describe commit `8835bce`, before the fixes, including line numbers. Taps, reboot and app updates still need an installed build, and nothing has been tested on iOS.

The Expo packages and notification icon were updated later the same day, also with approval. No database or Git history was changed, and no build was started.

## 1. Findings

Paths are under `apps/mobile/src`.

| # | Severity | Finding | Where |
| --- | --- | --- | --- |
| F1 | **High impact, very unlikely** | More than 1,000 active schedules are cut off silently. Reminders already set for the missing ones are then **cancelled** | `data/schedule-repository.ts:192-217` |
| F2 | **Medium** | If one schedule can't be calculated, its existing valid reminders are cancelled instead of kept | `domain/reminder-plan.ts:104-106`, `data/reminder-reconciler.ts:87-92` |
| F3 | **Medium** | If setting an alarm fails and a newer change interrupts the same run, that reminder looks set but has no alarm until the app restarts | `data/reminder-reconciler.ts:67-75, 100, 106` |
| F4 | **Medium** | Failures are only logged. The screen still says "Reminders are on" | `features/reminders/ReminderSync.tsx:18-21, 77`, `ReminderStatus.tsx` |
| F5 | Low | After a partial failure nothing retries by itself. The next app opening or change does | `data/reminder-reconciler.ts:112-123` |
| F6 | Low | If cancelling fails at sign-out, the old reminders stay until the next app start or sign-in | `data/reminder-reconciler.ts:79-93` |
| F7 | Low | If *every* cancellation failed while replacing a full plan, 99 could be pending. iOS keeps 64. The iOS library's cancel reports no errors, so this is theoretical | `data/reminder-reconciler.ts:86-105` |
| F8 | Low | Reminders already on screen stay there after pause or delete. Tapping one for a deleted medication is designed to show "Medication not found" | `data/reminder-reconciler.ts:93` |
| F9 | Low | No Android notification icon is set, so the app icon is used and may appear as a plain white shape | `app.json`, `expo-notifications` plugin |
| F10 | Low | A medication screen left open shows old times after a change on another device. Reminders are right. Predates Phase 5 | `providers/AppProviders.tsx:29` |
| F11 | Build blocker | `eas.json` names no environment and `.env` isn't in Git, so a cloud build made now would have no Supabase address or key | `eas.json` |
| F12 | Low | Found on the phone (B13): tapping a reminder for a deleted medication shows its saved details, marked "Active", under "This medication no longer exists", if that medication was opened since the app started. "Medication not found" appeared only when nothing was saved. **Fixed in the code with a test that failed first; not in the installed build, so B13 needs repeating on the next one** | `features/medications/MedicationDetailScreen.tsx` |
| F13 | Limit | Found on the phone (B15): after a restart, Android starts the app only once the phone is first unlocked. Reminders due before that are lost. The limit stays; on Android the app now says "After a restart, unlock your phone so reminders can start again." **Not in the installed build yet** | Android, `expo-notifications`; wording in `features/reminders/ReminderStatus.tsx` |
| F14 | **High** | Found while planning Phase 6: starting the app offline after the sign-in token had expired was treated as signing out, which cancelled every reminder. The "offline" pass above held only for a valid token. **Fixed in code 2026-12-17** with tests. Staying signed in passed on a phone in Expo Go. Not in the installed build; reminders surviving it still need checking there | `stores/auth-store.ts`, `features/reminders/ReminderSync.tsx` |

## 2. The 1,000-schedule limit

Tested with the real repository code against a throwaway database holding 2,500 fictional schedules, and an API limited to 1,000 rows (Supabase's default). The limit set on `meditrack-dev` was not read; it is shown in the Supabase dashboard under API settings.

| Question | Answer |
| --- | --- |
| Does the query cut off silently? | **Yes.** `listActive` returned 1,000 of 2,500 with no error |
| Can the app detect it? | Not today. It can: asking for an exact count returned "2,500" with the first page |
| Is paging safe? | **Yes.** Paging by `id` returned all 2,500 with no repeats, in 3 requests. `id` never changes, so edits during the read can't cause skips or repeats |
| Can the planner report incomplete coverage? | **No.** It returns `reminders`, `keep` and `failed`, and can't know that its input was cut short |

- Rows are sorted by random `id`, so the missing schedules are arbitrary and could include the next dose due.
- Times within a schedule can't be cut off: the save function allows at most 24.
- A medication has one current schedule, so a real user would need over 1,000 active medications. The fix is still worthwhile because the failure is silent.

**Phone limits are separate.** With 1,000 daily schedules, Android's 200 places covered only about four hours. Paging makes sure the *soonest* doses are chosen; it can't add places. The "Open MediTrack to keep your reminders going" notice covers that case. Planning 1,000 schedules took about 0.7 s on this PC and will take longer on a phone.

## 3. Repeats, cancellation and recovery

"Audit" results come from one-off scripts that ran the real planner and reconciler against the fake phone, and were not added to the repository.

| Check | Result | Evidence |
| --- | --- | --- |
| Repeating a sync creates no duplicates | **Pass** | Identifier is `med-reminder:<occurrence_id>` (`reminder-plan.ts:62`). Test "repeating it changes nothing". Audit: 20 syncs, 17 reminders, 17 schedule calls. Phone: reopening made 0 changes |
| One sync at a time, newest wins | **Pass** | `reminder-reconciler.ts:112-133`. Test "quick changes end on the newest plan" |
| Valid reminders aren't lost: offline | **Pass** | `ReminderSync.tsx:60-68`. Test "offline: reminders already set are left alone" |
| Valid reminders aren't lost: late, not yet shown | **Pass** | `reminder-plan.ts:101`. Test "a late reminder … is not cancelled" |
| Valid reminders aren't lost: one schedule can't be calculated | **Fail (F2)** | Audit: 12 → 6 pending; the failing schedule's 6 were cancelled |
| One failure doesn't stop the others | **Pass** | `reminder-reconciler.ts:67-75`. Test "one failure leaves the others in place and is retried" |
| Recovery after a partial failure | **Pass** when the run finishes | Audit: 12 listed, 11 real alarms → next sync 12 and 12 |
| Recovery when the failed run is interrupted | **Fail (F3)** | Audit: still 12 listed, 11 real alarms after two more syncs |
| Unreadable pending list | **Pass** | Nothing is changed, and the next run recovers. Test "an unreadable pending list is reported" |
| Alarms dropped by a force stop | **Pass** | First run of each app start sets everything again. Test "after a restart every reminder is set again" |
| iOS limit includes "keep going" | **Pass** | `reminder-plan.ts:112-113`. Audit: 50 total = 49 doses + 1 notice, never more than 50 |
| Outdated reminders removed | **Pass** | Tests for edit, pause, archive and delete. Phone: 91 → 31 → 91 → 31 → 0 |
| Other notifications left alone | **Pass** | Prefix filter, `reminder-reconciler.ts:84` |

**Why F3 happens:** Android's library saves a reminder *before* setting its alarm (`ExpoSchedulingDelegate.scheduleNotification`). If the alarm fails, the reminder is listed anyway. The reconciler normally notices and sets everything again, but it records the failure only at the end of a run, and an interrupted run never gets there. Automated tests miss this because the fake phone never lists a reminder whose alarm failed.

## 4. Fixes (approved and applied on 2026-12-16)

No migration, new package or scheduling engine change was needed.

| Fix | Change | Proof |
| --- | --- | --- |
| **1 (F1)** | `listActive` asks for the total, then reads further pages after the last `id` until it has them all. If any page fails or the total isn't reached, the **whole read fails**. Existing reminders are then left alone instead of being cancelled | Tests for several pages, one page, a failed page and a short total. Real database: 2,498 of 2,498 active schedules in 3 requests, own only |
| **2 (F2)** | The planner names the medications it couldn't calculate, and the reconciler leaves their pending reminders alone, soonest first, up to what the phone can hold (64 on iOS, 400 on Android) | Two tests, including the iOS limit |
| **3 (F3)** | Record a failure at once, so the next run sets everything again | Interrupted alarm failure: every listed reminder now has an alarm |
| **4 (F4)** | When the last sync was incomplete, or schedules couldn't be read while online, show "Some reminders may be missing on this phone" with **Try again**. This also gives F5 a way to retry. Being offline shows no warning | Five screen tests |

Each defect had a test that failed before its fix and passes now.

**Cost for ordinary users:** no extra requests. Fix 1 only adds a count to the existing one.

**One limit of fix 2:** if a schedule is edited and then can't be calculated, its older reminders stay until it can be. The warning from fix 4 is shown meanwhile.

**F9 is also fixed:** `assets/notification-icon.png`, a white capsule on a transparent background, is set in `app.json`. The resolved Android configuration uses it and all five sizes were generated. How it looks on a phone is checked in B2.

**Still open:** F5–F8 and F10 can wait.

## 5. Automated checks (run on 2026-12-16, after the fixes)

| Check | Result |
| --- | --- |
| `pnpm turbo typecheck lint test --force` | 14/14 tasks |
| Medication and reminder tests | 58/58 (23 + 35) |
| Screen, reminder and gateway tests | 58/58 in 4 suites, including two for F12, two for the restart message and three for the screen edges |
| Screen edges seen on a phone | 17 Dec 2026, commit `36f6251`, Expo Go on the POCO C71: welcome, register, sign-in (also with the keyboard open), reset password, verify email, set a new password (waiting state only), timezone setup, Today, Schedule, History and Settings stay clear of the status and navigation bars. The restart message shows in Settings. Two small layout faults found there are fixed since: the cut-off "Medications" tab label (seen fixed on the phone) and tight spacing on the new-password page (not seen on the phone). Not seen in an installed build |
| Scheduling engine | Passes in the same run; unchanged since Phase 4 |
| `pnpm test:db` (throwaway database) | 144/144 |
| Web build | Pass |
| `npx expo-doctor` | 20/20, after updating `expo` to 58.1.3, `expo-router` to 58.1.0 and `expo-sqlite` to 58.0.19 |
| Android and iOS JavaScript bundles | Both export |

One screen test could time out when Jest's cache was empty, because it also waited for React Native to compile. The limit is now 30 seconds.

Android phone results in Expo Go are in [PHASE_5_REPORT.md](PHASE_5_REPORT.md) section 5.

## 6. Installed Android build

### Which build

**Recommended: an EAS *preview* build (APK).**

| | Development build | Preview build |
| --- | --- | --- |
| Own identity, channel and permissions | Yes | Yes |
| Runs without this PC | No; it loads code from this PC | **Yes** |
| Tap that starts a closed app | Passes through the developer launcher | **Same as a released app** |
| Reboot and update | Muddied by the launcher | **Realistic** |
| New package needed | `expo-dev-client` | **None** |
| Changing code | Instant | New build each time |

The resolved configuration was checked without building. It has `com.meditrack.app`, the `medication-reminders` channel, and the notification, exact-alarm and restart permissions. It can sit beside Expo Go.

**Cost:** the Expo free plan includes 15 Android and 15 iOS builds a month. Free accounts can't be charged extra, but builds wait in a slower queue. Two Android builds should be enough.

### Steps

**Nothing here has been run. Steps 1–4 are setup; step 5 starts the build and uses your monthly allowance.** Run them in PowerShell from `apps/mobile`.

1. Sign in and check the account:

   ```powershell
   eas login
   ```

   ```powershell
   eas whoami
   ```

2. Link the empty project that already exists. This adds its ID to `app.json`, a change to review and commit:

   ```powershell
   eas init --id 2e7e3077-3819-459c-a7ad-3ba6ee6007b5
   ```

3. In `eas.json`, add two settings:

   - `"environment": "preview"` inside `build.preview`
   - `"appVersionSource": "local"` inside `cli`

4. Give the build the **dev** project's public address and key, the same two values as in `apps/mobile/.env`. The command asks for each value. They are public by design; **never** add the `service_role` key.

   ```powershell
   eas env:set preview --name EXPO_PUBLIC_SUPABASE_URL --visibility plaintext
   ```

   ```powershell
   eas env:set preview --name EXPO_PUBLIC_SUPABASE_ANON_KEY --visibility plaintext
   ```

5. Start the build. Let EAS create the signing key when asked. It must stay the same for updates to install:

   ```powershell
   eas build --platform android --profile preview
   ```

6. Open the link it prints on the phone and install the APK. Android will ask to allow installing from the browser.

The app then uses `meditrack-dev`, so create only clearly fictional medications.

### Android checklist

Allow notifications and exact times first, unless a test says otherwise. Set doses a few minutes ahead.

| # | Do | Expect |
| --- | --- | --- |
| **Channel** | | |
| B1 | Turn on reminders, then open system settings → Apps → MediTrack → Notifications | "Medication reminders" is listed. No "Miscellaneous" channel is used |
| B2 | Let one reminder arrive | It shows the MediTrack name and a small capsule icon, not a plain shape; makes a sound and pops up |
| B3 | Switch off only "Medication reminders", then reopen the app | "Reminders are off on this phone", with a button to settings |
| B4 | Switch it back on and reopen | "Reminders are on"; the next reminder arrives |
| B5 | Set the channel to silent | The next reminder is silent; the app doesn't change it back |
| **Taps** | | |
| B6 | App open on Today; tap the reminder | Opens that medication once; Back returns to Today |
| B7 | App in the background; tap | Same |
| B8 | App swiped away; tap | App starts, then opens that medication |
| B9 | Already on that medication; tap | Stays there; no second copy |
| B10 | Two medications at the same minute; tap each | Each opens its own |
| B11 | Reopen the app from its icon after B8 | It doesn't jump to the medication again |
| B12 | Signed out; tap an old reminder if one remains | Opens sign-in only |
| **Deleted medication** | | |
| B13 | Let a reminder arrive, don't tap it, delete the medication from the app, then tap the reminder | "Medication not found", with a way back. No crash |
| **Reboot** | | |
| B14 | Dose 10 minutes ahead; restart the phone, unlock it, don't open MediTrack | Arrives on time |
| B15 | Same, but leave the phone locked after restarting | Record what happens. It probably waits for the first unlock |
| B16 | Phone off when a dose is due | That one is lost; later ones arrive |
| **Update** | | |
| B17 | Dose 10 minutes ahead; install the same APK again with `adb install -r` | Still signed in; arrives without opening the app |
| B18 | Install a second, newer build over it | Same. **This is the real update test** |
| **Private content** | | |
| B19 | Names hidden (default); lock the phone | "You have a dose scheduled for …", no name |
| B20 | Names shown; phone set to hide sensitive content; lock it | The text is hidden on the lock screen |
| B21 | Names shown; phone set to show all content | The name is visible, as the app warned |
| **Repeat from Expo Go** | | |
| B22 | Delivery with the app open, in the background and swiped away | Within seconds |
| B23 | Force stop the app, then reopen it | Nothing arrives while stopped; reminders return after opening |
| B24 | Leave the phone locked and unplugged overnight with a morning dose | Arrives on time. Tests battery saving on this Xiaomi phone |

With the phone on USB, I can read its alarm list, channel settings and crash log for B1, B14, B17, B18 and B23. You would do the reboot and settings changes, or confirm that I may.

### Android results (2026-12-16)

Installed preview build `2d376b94` (0.1.0, `c982be0` plus the Expo link, build settings and two build dependencies) on a POCO C71 with Android 15, using fictional medications.

| # | Result | Seen |
| --- | --- | --- |
| B1 | Pass | `medication-reminders` is the app's only channel, high importance, with sound and vibration |
| B2 | Pass | MediTrack name, capsule icon and pop-up. With the ringer on, Android logged a sound and a vibration; on vibrate, a vibration only |
| B3 | Pass | Only the channel was switched off: "Reminders are off on this phone.", a button that opens the app's page in Android settings, and the alarms went from 151 to 0. A schedule added while off set none |
| B4 | Pass | Switched back on: "Reminders are on.", 200 alarms set within seconds, the next reminder arrived and vibrated |
| B5 | Pass | Silent: the next reminder arrived with no sound, vibration or pop-up. The app kept the choice after a full restart |
| B6 | Pass | Opened the right medication; one Back returned to Today |
| B7 | Pass | Opened the right medication from the home screen |
| B8 | Pass | Process gone, then the tap started the app on the right medication; Back went to Today |
| B9 | Pass | Stayed on the medication; one Back returned to Today, so no second copy |
| B10 | Pass | Two reminders for 15:56 each opened their own medication |
| B11 | Pass | Closed and reopened from the launcher: Today |
| B13 | **Differs (F12)** | No crash and Back works, but the deleted medication's saved details are shown with a warning. Fixed since; repeat on the next build |
| B14 | Pass | Restarted and unlocked: 192 alarms came back by themselves about a minute later. The next reminder was 0.2 s late; MediTrack was not opened |
| B15 | Recorded: a platform limit | Restarted and left locked: no alarms were set, and the 17:18 and 17:22 reminders did not arrive. After the first unlock at 17:22:33, 198 alarms were back within 36 s and 17:26 arrived 0.2 s late. The two missed reminders never appeared |
| B16 | Pass | Off from 17:27:44 to about 17:35, first unlocked at 17:48:15. The reminders due while off (17:30, 17:34) and while still locked (17:38, 17:42, 17:46) never appeared. Alarms came back by themselves; 17:50 and 17:53 arrived within 0.3 s |
| B17 | Pass | Still signed in, 198 alarms kept after `adb install -r`, next reminder arrived without opening the app |
| B19 | Pass | Locked phone: "You have a dose scheduled for 15:50.", no name |
| B20 | Pass | Names shown in MediTrack, sensitive notifications off in Android: the locked phone shows only "MediTrack", and trying to expand it reveals nothing |
| B21 | Recorded: as warned | Names shown, all content allowed: "Aanonymol is scheduled…" is readable from the shade on the locked phone |
| B22 | Pass | Open 0.07 s late, swiped away 0.4 s, after reinstall 0.2 s, locked under 0.1 s (five of five) |
| B23 | Pass | Force stop: 0 alarms and nothing arrived. After reopening, 196 were back at once, the next arrived, and the app topped up to 200 |
| B12, B18, B24 | Not run | Need sign-out, a newer build and a night |

Also seen: the plan stayed at its 200 limit with more doses available, and deleting a medication removed its reminders (200 to 151). No app crash was logged. The last line of the welcome screen sits partly behind the navigation buttons, and the Settings page scrolls under the status bar. Today, Schedule, History, the sign-in pages and the timezone setup page had the same fault. All are fixed in the code, through one shared layout (`components/ui/ScrollScreen.tsx`) except the welcome screen, and need a look on the next build.

## 7. iOS

### Android first, or both together?

**Android first.** Both phones run the same planning code, so a fault found on Android is fixed once before iOS uses any builds. An iPhone also can't be controlled from this Windows PC, so you would do each tap yourself.

Two things can overlap:

- **Apple Developer account:** if you want an installed iOS build, apply now. It costs US$99 a year, and approval can take days.
- **Early check in Expo Go:** this should cover several tests for free. It is worth an hour after Android passes, but it isn't proof that our own app works. Expo Go's iOS support for local notifications is documented only in general terms, so confirm it with test C3.

### What each test needs

| Level | Needs |
| --- | --- |
| **Phone** | An iPhone with Expo Go, on the same Wi-Fi as this PC. No Apple account fee |
| **Paid** | An iPhone **and** a paid Apple Developer account, for an installed build |

Every test needs a physical iPhone; a simulator isn't available on Windows.

### Build steps (paid account; not run)

1. `eas device:create`, then open its link on the iPhone to register it. This must be done **before** building.
2. `eas build --platform ios --profile preview`, then sign in with the Apple account when asked. Answer **No** to setting up push notifications.
3. Install from the link, then turn on Developer Mode under Settings → Privacy & Security.

### iOS checklist

| # | Do | Expect | Level |
| --- | --- | --- | --- |
| **Permission** | | | |
| C1 | Open the app for the first time | No prompt until you choose "Turn on reminders" | Paid (Expo Go: prompt timing only) |
| C2 | Refuse the prompt | Reminders off, with a button to settings. iOS asks only once | Paid |
| C3 | Allow it | Reminders on; no "exact times" message, which is Android only | Phone, then Paid |
| C4 | Switch off in Settings, reopen; switch on, reopen | The screen follows; reminders return | Phone, then Paid |
| **Delivery** | | | |
| C5 | App open, in the background, swiped away | Arrives in all three | Phone, then Paid |
| C6 | Phone locked, names hidden, then shown | Matches the setting and the phone's preview choice | Paid |
| C7 | Focus mode on | May be held back. Record it | Phone |
| **Cancellation** | | | |
| C8 | Edit, pause, archive and delete before the dose | Only current reminders arrive | Phone, then Paid |
| C9 | Sign out | Nothing more arrives | Phone, then Paid |
| **Taps** | | | |
| C10 | Tap with the app open, in the background, swiped away | Opens that medication once | Paid (Expo Go may behave differently) |
| C11 | Delete the medication, then tap its old reminder | "Medication not found" | Paid |
| **Pending limit** | | | |
| C12 | Three medications with 24 times each, one minute apart, so 72 doses. Open the app once, then leave it closed | 49 doses arrive, then "Keep your reminders going" one minute after the last. No more after that | Phone, then Paid |
| C13 | Reopen the app part-way through | The later ones arrive too | Phone |
| **Lifecycle** | | | |
| C14 | Restart the phone; don't open the app | Record whether it arrives before and after unlocking | Paid |
| C15 | Phone off when a dose is due | Record what happens | Phone |
| C16 | Install a newer build | Reminders still arrive | Paid |
| C17 | Change the phone's timezone, reopen | "Local time" doses move; "home time" doses don't | Phone |

For C12, "keep going" is due in the same minute as the 50th dose, which is deliberately not set.

## 8. Remaining release blockers

| Blocker | For closing Phase 5 | For store release |
| --- | --- | --- |
| F1–F4 fixed and tested | Done | Done |
| `expo-doctor` passing | Done | Done |
| F11 build settings | **Yes**, for the Android build | Yes |
| Android B1–B24 in an installed build | **Yes** | Yes |
| iOS C1–C17 in an installed build | Owner's decision | **Yes**, for iOS |
| Final app icon: `icon.png` and the Android icons are still Expo's placeholders | No | Yes |
| Unused Android permissions (draw over other apps, storage) reviewed | No | Yes |
| Medication names in Android backups, when names are shown | No | Privacy review |

## 9. Recommended acceptance criteria

Accept Phase 5 when:

1. F1–F4 are fixed, each with a test that failed before the fix. **Met; needs committing.**
2. All automated checks pass, including `expo-doctor`. **Met.**
3. A preview build made from that exact commit passes B1–B14, B16–B20 and B22–B24. B15 and B21 are recorded.
4. No reminder arrives twice, for a deleted or paused medication, or with a name shown when names are hidden.
5. iOS either passes C1–C17, or the owner accepts Phase 5 as **"Android verified, iOS not verified"** and iOS stays a store-release blocker.
6. The Phase 5 report is updated with the results.

**Suggested order:** commit the fixes → approve the Android build → run section 6 → iPhone → acceptance.

## 10. Sources

- [eas.json reference](https://docs.expo.dev/eas/json/), [environment variables](https://docs.expo.dev/eas/environment-variables/usage/), [internal distribution](https://docs.expo.dev/build/internal-distribution/)
- [Expo pricing](https://expo.dev/pricing), [plans](https://docs.expo.dev/billing/plans/)
- [Expo notifications, SDK 58](https://docs.expo.dev/versions/v58.0.0/sdk/notifications/)

Phase 6 has not been started. Nothing was pushed.
