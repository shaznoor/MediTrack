# MediTrack — Phase 6 Report (Offline Database and Sync)

Date: 2026-12-18 · Status: **code complete. Automated tests pass. Main flows checked on the Android phone in Expo Go.** Checks of the installed app (update, reboot, backup, killing it during an upload) need the third Android build. Anything on iOS needs an iPhone. Closing Phase 6 without them is the owner's decision.

Designs: [Gate 1](PHASE_6_DESIGN.md) and [Gate 2](PHASE_6_GATE2_DESIGN.md), both approved. Commits `ec2dff8` … `827bbf7` (11), all pushed. Per-step notes are at the top of the Gate 2 design.

## 1. Status at a glance

| Group | Items |
| --- | --- |
| Verified on the Android phone (POCO C71, Expo Go, `meditrack-dev`, fictional data) | Offline start stays signed in, with stored profile and reminders · first download · offline add, pause, resume and delete, kept across app restarts · upload on reconnecting, within seconds, dated from when the change was made · a real two-device conflict noticed, shown and combined · "Offline" and "N changes waiting" messages · the saved-on-this-phone message · Settings Sync section |
| Verified by automated tests only | Upgrades of the local file · a damaged file rescued · sign-out choices and account switching · refused changes (retry, discard) · every conflict kind · deleted-elsewhere conflicts · ordering of uploads · lost answers from the server · 500-row pulls · random sequences of changes on two devices |
| Not verified anywhere | Updating an installed app · phone reboot offline · killing the app during an upload on a phone · Android backup on a real build · anything on iOS · 500 medications on a phone |
| Out of scope, not built | Dose tracking and history (Phase 7) · background sync · push · caregiver sharing · server reminders |

## 2. How it works

- **One database file per account on the phone** (`meditrack-<user id>.db`). Screens and reminders read only from this file, so the app works the same online and offline. The web preview still reads Supabase directly.
- **Every change is saved locally first**, with an entry in an outbox. One entry per record, holding the last version the server confirmed.
- **Sync** runs while the app is open: when an account opens, after each save, on reopening the app, on reconnecting, when a list is pulled down, and by "Sync now". It sends waiting changes, then fetches what changed elsewhere. Failures back off and retry. Background sync is not claimed.
- **Conflicts are never settled silently.** If both sides changed a record, both versions are kept. The phone goes on using its own version, and the user chooses, or combines medicine fields by hand. Schedule times are never merged automatically.
- **Server rules** (migration `20261217120000_sync.sql`, applied to `meditrack-dev` with approval):
  - versions must go up by one;
  - a deletion is final;
  - a schedule is saved together with its times in one call;
  - `pull_changes` reads one consistent snapshot.
- **Accounts:**
  - Signing out affects only this phone and works offline.
  - It warns about changes that haven't synced, and asks whether to keep or delete this phone's copy.
  - A guest whose session the server ended keeps using the data on the phone.
  - A failed network request never deletes local data.

## 3. Found and fixed during the phase

- **Step 0, offline start:** an offline start signed the user out and cleared reminders. Now the saved session is used.
- **Sync rules (steps 3–5):**
  - Confirming an upload could overwrite an archive that was still waiting to be sent.
  - A schedule wasn't re-read after a lost server answer.
  - "Keep mine" re-sent a time the server had deleted, so it was refused forever.
  - A change that kept being refused without a reason now stops after 8 attempts and asks the user.
- **Migration:** a paused schedule could be saved under a deleted medicine. Fixed before the migration was applied.
- **On the phone, step 7:** after an offline start, the first reconnection was missed, so sync waited about 30 s. Fixed and rechecked on the phone in step 8.
- **Tests:** two reminder tests depended on the time of day; they now use a fixed clock.

## 4. Automated tests

Run on 2026-12-18 after the last commit.

| Check | Where it runs | Result |
| --- | --- | --- |
| `pnpm turbo typecheck lint test` | Desktop (Node SQLite and Jest) | 14/14 tasks pass. Jest has 126 tests, including 30 offline tests with real account files and the engine |
| `node supabase/tests/run-local.mjs` | Local Supabase in Docker | 184 database checks pass |
| `pnpm --filter @meditrack/mobile test:sync` | Disposable local server, real HTTP | 33 pass, including the random two-device test |
| Web build, Android and iOS exports | Desktop | Pass |
| `npx expo-doctor` | Desktop | 19/20. The one failure is 6 packages with newer Expo patch releases, unchanged since Phase 5 |
| Supabase advisors on `meditrack-dev` | Hosted | Nothing new. Remaining: anonymous sign-ins (by design), leaked password protection off, and three performance notes (one foreign key without an index, two unused indexes) |

Desktop SQLite, disposable server and phone results are reported separately and never combined.

## 5. Security review

- No service-role key or other secret in app code. The local database holds no passwords or sign-in tokens; the session is in SecureStore.
- Logs contain event names and error kinds only, never medication names, doses, emails or tokens.
- The server checks every write against the signed-in user. The app refuses to use a session whose user differs from the open account.
- **Not production-ready storage.** The database file is not encrypted beyond the phone's own encryption. Android backup is still on: the design recommends turning it off in `app.json`, and that change still needs your approval. iOS places the file where backups will include it. See design section 12.

## 6. Device test plan

Done on the POCO C71 in Expo Go: P2 (offline start), P3 in part (add, pause, resume, delete), P4 (app restarts only), P5, P7 (one conflict, combined).

**Android, needs the third build:**

| # | Check | Expected |
| --- | --- | --- |
| P1 | Run the local database tests on the phone (development-only button) | All pass |
| P2b | Airplane mode until the sign-in token has expired, then kill and reopen | Still signed in, reminders listed |
| P3b | Offline: edit, archive, restore, edit a schedule | Saved, reminders follow, all upload once on reconnecting |
| P4b | Restart the phone while offline | Everything still there, reminders return after unlock |
| P6 | Kill the app during an upload, reopen | No duplicate, nothing lost |
| P7b | Conflicts: keep mine, keep theirs, deleted on the other device, schedule changed on both | Each works; a deletion asks again |
| P7c | A refused change (e.g. a medicine deleted on the server) | Shown in Settings; Try again and Discard work |
| P8 | Install an update over the current build | Data and reminders survive the first start, online **and** offline |
| P9 | Sign out with waiting changes, sign in as someone else, return | Warning shown; each account sees only its own data; waiting changes are kept |
| P10 | 500 fictional medications | Open, save and sync stay usable; record the times |
| P11 | Phase 5 leftovers B12, B13, B18, B24 and A3, A8–A12 | As in the Phase 5 report |
| P12 | Android backup (`adb backup` or a device transfer) | The database file is not included |
| P13 | Light and dark theme on the conflict screen and Sync section | Readable, buttons equal |

**iOS, needs an iPhone and an Apple Developer account:**

| # | Check | Expected |
| --- | --- | --- |
| I1 | P2–P9 | Same as Android |
| I2 | Offline start after the phone was locked all night | Signed in, reminders intact |
| I3 | iCloud or computer backup | Record whether the database is included. It is expected to be, until a native exclusion is added |

## 7. Known limitations

- Sync runs only while the app is open; changes from another device arrive when it is next opened online.
- Two offline edits of a schedule's timing become one change.
- Profile settings, including the home timezone, still need a connection.
- A phone with a wrong clock can date an offline change wrongly, within the server's limits.
- Deleted records are kept on the server; a future clean-up needs its own rule.
- Right after an offline start, Today can show no sync line for a moment before "Offline" appears.
- The tests were written by the same assistant as the design. An outside review of sync and sign-out is worth having.

## 8. Changes outside the code

- Migration `20261217120000_sync.sql` applied to `meditrack-dev` with owner approval. Data checksums unchanged.
- `expo-network` 58.0.6 added (approved).
- Fictional test data on `meditrack-dev`: guest "Sam" with Demozolin. Offlinol was created and deleted.
- Phone settings changed for Phase 5 testing are still to be restored (sensitive notifications, the channel, the ringer).

## 9. Decisions for the owner

1. Accept Phase 6 now, or after the installed-build checks.
2. Approve the third Android cloud build (about 20 minutes; 2 of 15 free builds used this month).
3. Approve turning Android backup off in `app.json` (recommended).
4. Turn on leaked password protection in Supabase Auth (recommended).

Phase 7 has not been started.
