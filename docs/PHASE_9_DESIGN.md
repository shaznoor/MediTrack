# Phase 9 — Settings, Preferences and UX Polish: audit and design

Status: **all steps done; phase accepted by the owner 2026-12-22.** Design approved 2026-12-21 with the recommended decisions. What was and wasn't checked on a phone is in DEVELOPMENT_ROADMAP.md. Phase 8 is deferred and not part of this phase.

## 1. Audit of what exists (codebase at `4c9f8b1`)

Settings is one screen, `apps/mobile/app/settings.tsx` (464 lines), opened from the gear on every tab.

| Area | Exists |
|---|---|
| Profile and account | Profile card: name, email or guest warning, Guest/Account badge. Display name edit + save (`profileService.updateProfile`, version-checked). Email with verified / not verified. Linked providers as badges (Email, Google, Apple, Guest). |
| Guest upgrade | "Secure your account": link email + password, Google, Apple (iOS only), keeping the same UID; identity-in-use dialog. Hidden once a guest session has ended. |
| Sync | `SyncSection`: status (Synced, Syncing, Offline, Not reachable, Needs your decision, Some changes refused, Stopped), last sync, waiting changes, Sync now, items needing a decision with Open / Try again / Discard (confirmed). |
| Timezone | Home timezone **shown only**. Home / This device choice for **new schedules**. |
| Reminders | `ReminderStatus`: permission state, "Turn on reminders" (asks only after the user chooses), "Open phone settings" when refused, "Allow exact times" (Android). `ReminderNames`: Hide/Show medication names (server profile). Reconciler already handles profile changes (`reminders.test.tsx`: home timezone change, device timezone change, renaming). |
| Appearance | System / Light / Dark. |
| Account | Sign out via `SignOutDialog` (names unsent changes; guest warning; offers linking). "Deletion and export aren't available yet." |
| About | One line: "MediTrack 0.1.0 · Medication reminders are not medical advice." |
| Developer | Database check and design-system previews, `__DEV__` only. |

Elsewhere (sampled for Step 7):
- `Button` disables itself while `loading`; `IconButton` requires a spoken `label`.
- Medication, schedule and dose forms use `FormScreen` (keyboard avoidance, `keyboardShouldPersistTaps`, `saving` blocks double submit and leaving); adding a medication keeps one id per visit so a retry can't duplicate.
- Confirmations exist for medication delete, schedule actions, discarding sync changes and sign-out.
- Loading, empty and error states exist on the medication list and detail (`MedicationLoadState`), schedule, dose, history and conflict screens.
- Touch targets: chips and list rows 48, header and segmented control 44, icon buttons with `hitSlop`.
- The tab bar limits font scaling to 1.2×; nothing else limits it.

Tests touching settings: `sign-out.test.tsx` (dialog), `reminders.test.tsx` (status, names, permission, timezone changes), `gateway.test.tsx`. **No test renders the Settings screen itself** (name save, linking, theme, timezone mode).

## 2. Gaps

Defects:
1. **Theme not persisted** — `src/stores/theme-store.ts` is memory only; every restart returns to System.
2. **Wrong dialog on profile version conflict** — `AuthServiceError('conflict')` is used both for "identity already in use" (`auth-utils.ts:121`) and "profile changed elsewhere" (`profile-service.ts:92`); Settings opens the identity dialog and offers sign-out for the latter.
3. **Name save can report failure after succeeding** — profile saved, then `auth.updateUser`; if the second fails, an error toast is shown.
4. **Version hardcoded**, no build number.

Incomplete:
- Home timezone can't be changed; the device's current zone isn't shown.
- No in-app reminders switch (OS permission is the switch).
- Grace window and locale exist in `profiles` without UI.
- No privacy policy, terms or support contact exists anywhere.
- Layering: settings logic lives in the route file, and the screen calls `getSupabaseClient().auth.updateUser` directly.
- Sign-out dialog's "link" path for guests shows a toast "Scroll up…" instead of going there.
- Settings uses `ScrollScreen` (no keyboard avoidance) for its text fields.
- Never checked: large system text, iOS, signed-out screens.

## 3. Decisions (approved 2026-12-21)

| # | Decision |
|---|---|
| P1 | One Settings page; sections Account (+ Secure your account) → Reminders → Time zone → Appearance → Sync → About → Sign out → Developer (dev only); code moves to `src/features/settings/` with hooks; the route only renders it. |
| P2 | No in-app reminders switch; the phone permission stays the switch, with clear guidance. |
| P3 | Home timezone can be changed, with a confirmation naming the reminders that move, then the existing reconciliation. No Phase 4 rule changes; historical doses never move. |
| P4 | Grace window and language stay hidden. |
| P5 | Theme stored on this phone only, `expo-sqlite/kv-store` key `meditrack.theme` (synchronous read at start-up, no new dependency). |
| P6 | About shows version and update channel/runtime from installed packages; no build number, no new dependency. |
| P7 | Legal and support rows left out until the owner provides URLs/contact. |

## 4. Persistence (source of truth per setting)

| Setting | Source of truth | Behaviour |
|---|---|---|
| Display name, home timezone, timezone mode, names in reminders | Supabase `profiles` via `profileService` (RLS own row, version-checked) | Online only. Offline: clear error, never false success. Only changed fields sent. |
| Email, verification, providers, guest/registered | Supabase Auth user | Read-only; session in SecureStore. |
| Theme | This phone, `expo-sqlite/kv-store` | Device-level, not per account, never synced; nothing sensitive. |
| Notification permission, exact alarms | OS | Read; app explains how to change. |
| Sync status, waiting changes, decisions | Account's SQLite file (Phase 6) | Unchanged. |
| Version, update channel | App config / `expo-constants` / `expo-updates` | Read at runtime. |

No new table, column or migration.

## 5. Security and privacy
SecureStore for sessions unchanged; theme store holds nothing sensitive; no new Supabase access paths beyond existing RLS; no new logging of names, emails or medicines; account switch reloads the profile, only the device theme carries over; deletion and export out of scope.

## 6. Tests to add
Jest: Settings for guest and registered accounts; name save, invalid name, offline save error; version conflict message; account switch shows the new profile; theme persists across restart and System/Light/Dark render; permission refused guidance; names toggle reconciles; home timezone change with confirmation reconciles; sync section unchanged; large text in Settings. Node: Phase 4 schedule tests; timezone change moves no recorded dose. All Phase 2–7 suites unchanged. Android phone checks; iOS untested unless a device and approval exist.

## 7. Steps (each stops for approval)
1. Audit — **done** (this document).
2. Move Settings into `src/features/settings` with the new order and hooks; no behaviour change.
3. Profile fixes: conflict error kind, name-save result, Edit name form, guest link shortcut.
4. Reminders wording and guidance (no switch).
5. Time zone (current zone, home timezone change P3) and persisted theme (P5).
6. Sync wording only.
7. App-wide polish: large text, labels, keyboard, colour-only status, loading/empty/error gaps.
8. All checks, Android phone tests, completion report.

## 8. Risks and owner dependencies
- Privacy policy URL, terms URL, support contact (P7).
- Home timezone change moves future reminders of Home schedules; covered by confirmation and the existing reconciler, tested.
- iOS cannot be verified without a device; never claimed.
