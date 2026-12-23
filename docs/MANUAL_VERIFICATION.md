# MediTrack — Phase 2 Manual Verification Guide

Purpose: owner-executed verification of the Phase 2 authentication flows against the **Supabase development project** (`meditrack-dev`, ref `ryxxuydauolswmwineoz`). Fill in the _Actual_ / _Pass?_ columns as you go. Companion record template: §10.

---

## ⚠️ Safety rules (read first)

- **Development project only.** Every URL/key in this guide is for `ryxxuydauolswmwineoz`. Never enter production/project credentials, production URLs, or production API keys here — there is no production project yet, and there must not be until the Phase 4 release gate.
- **No real patient or medication data.** Use fictional test identities (e.g. `Alex Tester`, `test+1@your-mailbox`) and no real medication names, doses, conditions, or clinician details anywhere (profile name, notes, emails). Phase 2 has no medication screens yet — nothing clinical needs to exist.
- **Mailboxes you control only.** Verification/reset emails go to addresses you can read. Deliverability/rate limits: the built-in mailer is heavily rate-limited (a handful of emails/hour) — pace tests and expect possible spam-folder delivery.
- **Never paste** the service-role key, access tokens, or OAuth client secrets into this repo, chat, or the app. Dashboard provider secrets go only into Supabase Dashboard fields / EAS secret env vars.
- Test accounts created here live in the **dev** project only. Cleaning them up later is a dashboard action (Authentication → Users → delete) — do not delete anything else.

---

## 1. Supabase Dashboard configuration (one-time)

Project: `meditrack-dev` → **Authentication** section. Menu labels may vary slightly by Dashboard version; the setting names below are the canonical ones.

### 1.1 Email provider + confirmations

- **Providers → Email:** enabled; **Allow new users to sign up** ON; **Confirm email** ON.
- **Password policy** (Authentication settings): minimum length **12**; lowercase, uppercase, digits and symbols (as `passwordSchema` checks in the app).
- (Recommended) **Secure password change** ON.
- **Email OTP length:** **6**.
- **Before launch: a code instead of a link.** A link opened on another device confirms the address but shows a blank page, and mail filters can use it up. On the free plan, the email text can only be changed after connecting our own sender (Authentication → Emails → SMTP Settings). Then set **Confirm sign up** to the subject `Your MediTrack code` and the body from `supabase/templates/confirmation.html`, and put the code field back on the _Verify your email_ screen (it is in `0962b27`; `verifyEmailOtp` is still there). Password reset and adding an email to a guest account need the same.

### 1.2 Anonymous sign-ins

- **Providers → Anonymous:** enabled. (Phase 2 code depends on this; the hosted check during development returned _"Anonymous sign-ins are disabled"_ — this step removes that failure.)

### 1.3 Manual identity linking

- **Identity linking / Manual linking: ON.** Required for guest→permanent `linkIdentity` / email linking. Without it, linking calls fail by design.

### 1.4 Redirect URLs (URL Configuration)

- **Site URL:** your eventual web URL; for now `http://127.0.0.1:3000` is fine.
- **Redirect URLs allow-list** — add exactly:
  - `meditrack://verify-email`
  - `meditrack://reset-password`
  - `meditrack://auth-callback`
  - `meditrack://**` (covers all app deep links; keep the three explicit entries too)
  - `exp://127.0.0.1:8081/**` (Expo Go, only if you preview that way)

### 1.5 Google provider

1. Google Cloud Console → APIs & Services → Credentials → OAuth 2.0 Client (Web application).
2. Authorized redirect URI: `https://ryxxuydauolswmwineoz.supabase.co/auth/v1/callback`
3. Copy client ID + secret into Supabase Dashboard → Providers → Google → enable.

**Status, 2026-12-23:** on for `meditrack-dev`, with manual linking on. Google shows its sign-in page for our client. **Still to test on a phone:**

- [ ] A guest links a Google account that is new to MediTrack: same account, medicines kept, no longer a guest.
- [ ] Sign out, then sign in with that Google account: the same medicines are there.
- [ ] A guest links a Google account that already has a MediTrack account: refused with a clear message, guest data kept.
- [ ] Closing the Google page: back in the app, nothing changed.

### 1.6 Apple provider

1. developer.apple.com → Certificates, Identifiers & Profiles: an **App ID** for `com.meditrack.app` with **Sign In with Apple** capability, plus a **Services ID** (for web OAuth fallback) bound to that App ID; a **Sign in with Apple key** (`.p8`, download once).
2. Supabase Dashboard → Providers → Apple: enable; enter Client ID (Services ID), Secret Key ID, Team ID, and the private key. Redirect URI is the same Supabase callback as Google.
3. In the app, native Apple sign-in is used on iOS when available; the browser flow is the fallback.

### 1.7 Save + sanity check

Save all changes. Optional cross-check: Dashboard → Authentication → Users should show **0 users** before testing starts.

---

## 2. App environment (`apps/mobile/.env`)

```bash
cp apps/mobile/.env.example apps/mobile/.env
```

Set (Dashboard → Project Settings → API → Project URL / publishable key):

```
EXPO_PUBLIC_SUPABASE_URL=https://ryxxuydauolswmwineoz.supabase.co
EXPO_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_…        # publishable key ONLY — never service_role
```

`.env` is git-ignored. Restart Metro after editing (env is inlined at bundle time). Cloud EAS builds do **not** upload `.env` — for EAS path (§3B) set the same two values as EAS environment variables for the `development` environment (expo.dev project Settings → Environment variables, or `eas env:create`).

---

## 3. Development build (required — Expo Go is not sufficient)

SecureStore, SQLite, notifications, Apple sign-in, and browser OAuth need a dev build. Two paths:

### 3A. Local native build (simplest if toolchains exist)

```bash
pnpm install
# Android (needs JDK + Android SDK):
pnpm --filter @meditrack/mobile exec expo run:android
# iOS (macOS + Xcode only):
pnpm --filter @meditrack/mobile exec expo run:ios
```

Uses your local `.env`. Then start Metro: `pnpm --filter @meditrack/mobile dev` and open the app via the dev launcher (it connects to Metro automatically on the same network/USB).

### 3B. EAS cloud build (no local toolchains)

```bash
npx eas-cli@latest login
npx eas-cli@latest init          # one-time: creates the EAS project, writes projectId into app.json (expected change)
# Set EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY as EAS env vars (development environment) — see §2
npx eas-cli@latest build --profile development --platform android   # and/or --platform ios
```

Install the resulting build on the device, then `pnpm --filter @meditrack/mobile dev` and connect the dev client (scan the QR code with the dev build's launcher).

**Do not use Expo Go for sign-off** — `expo-notifications` push, SecureStore-backed persistence nuances, and Apple sign-in do not behave identically there.

---

## 4. Test identities to prepare

| Alias         | Email                                                         | Use for                                                 |
| ------------- | ------------------------------------------------------------- | ------------------------------------------------------- |
| **A**         | a mailbox you control                                         | Email registration, verification, persistence, recovery |
| **B**         | a second mailbox (or `+alias` of A if your provider delivers) | Negative tests (wrong password), conflict setup         |
| **Guest G**   | — (no email)                                                  | Guest sign-in + linking                                 |
| **Google G1** | Google account #1                                             | Google sign-in/link tests                               |
| **Google G2** | Google account #2                                             | Conflict test (identity already on Account A)           |

Record the **user UID** from Dashboard → Authentication → Users after each creation — several tests assert on it (find by email).

---

## 5. Test cases — Account A: registration, profile trigger, verification, recovery, persistence

### T1 · Email registration creates auth user + profile (trigger)

1. Welcome → **Create account** → name `Alex Tester`, email A, password 12+ chars with letters+digits.
2. Submit.
   **Expected:** routed to _Verify your email_; Dashboard shows the new user; SQL Editor (dev project):

```sql
select id, display_name, home_timezone, timezone_mode, onboarding_completed_at, version
from public.profiles order by created_at desc limit 5;
```

**Expected row:** `display_name='Alex Tester'`, `home_timezone` = device timezone sent at signup, `timezone_mode='home'`, `onboarding_completed_at IS NULL`, `version=1`. This proves the `on_auth_user_created` trigger fired.

### T2 · Wrong password + unconfirmed login

1. Sign out/back to Login, enter A + wrong password.
   **Expected:** friendly "Incorrect email or password" error (no crash, no raw server text).
2. Enter A + correct password **before** verifying.
   **Expected:** routed to _Verify your email_ with the "verify first" message (email-not-confirmed path).

### T3 · Email verification — deep link

1. Open the confirmation email **on the phone** → tap link.
   **Expected:** app opens on _Verify your email_ → transitions to **Onboarding** (gate: confirmed + profile loaded + not onboarded).

### T4 · Email verification — on another device (repeat with B)

1. Register B. On _Verify your email_, tap **Resend confirmation email** (respect mail rate limits), open the newest link **on a computer**. The page stays blank.
2. In the app, tap **I’ve opened the link**.
   **Expected:** _Sign in_ opens with the address filled in; signing in → Onboarding.

### T5 · Onboarding persistence

1. In Onboarding choose home timezone (your device zone) + mode **This device** (or Home) → Save & continue.
   **Expected:** lands on **Today** tab. SQL check: `onboarding_completed_at` now set, `timezone_mode` matches your choice, `version` incremented.

### T6 · Session persistence across restarts

1. Force-stop the app; relaunch. **Expected:** splash → straight to **Today** (no login prompt) — SecureStore session restored.
2. Kill from recents + relaunch again. **Expected:** same.
3. (Optional, destructive) Clear app storage → relaunch. **Expected:** Welcome screen (session gone) — this simulates device loss; do last for this account if you need it again.

### T7 · Password recovery

1. Sign out → Login → **Forgot password?** → email A → Send.
2. Open email on phone → link → _Set a new password_ screen (forced; other navigation redirects here).
3. Enter new 12+ password twice → **Update password**.
   **Expected:** success → app (Onboarding/Tabs per gate). Sign out → old password fails, new password succeeds. Reusing the same reset link again should fail (single-use/expired).

---

## 6. Test cases — Guest sign-in and linking (UID preservation)

Record Guest G's UID from Dashboard (Authentication → Users → the anonymous user) before linking.

### T8 · Guest entry

1. Welcome → **Continue as guest** → read interstitial → _I understand — continue as guest_.
   **Expected:** Onboarding → Tabs. Settings shows **Guest** badge, "no recovery" copy, identity chip `Guest`. SQL: profile row exists with `onboarding_completed_at` set after onboarding.

### T9 · Link email/password (same UID)

1. Settings → _Secure your account_ → enter B's email + new 12+ password → **Link email & password**.
2. Confirm via email link (or OTP flow if prompted).
   **Expected:** toast "confirm… finish linking"; after confirmation Settings shows **Account** badge + verified email; **UID in Dashboard is unchanged** (same row gained the email identity — compare with your recorded UID); profile row id unchanged.

### T10 · Link Google (fresh guest G2)

1. New guest session → Settings → **Link Google account** → browser → pick Google G1.
   **Expected:** returns to app signed in as the **same UID**; identities include a `Google` chip; no second user created in Dashboard.

### T11 · Link Apple (iOS only, fresh guest G3)

1. iOS device → Settings → **Link Apple account** → native Apple sheet.
   **Expected:** same-UID linking as T10 (identities include `Apple`). On Android this button is hidden by design; browser fallback exists in code but is not shown in Settings on Android.

### T12 · Google/Apple direct sign-in (signed-out)

1. Sign out → Welcome → Sign in → **Continue with Google** (pick an unused Google account) → **Expected:** new/existing account session → Onboarding/Tabs.
2. iOS: repeat with **Continue with Apple** → **Expected:** native sheet → session.

---

## 7. Test cases — Conflicts and sign-out

### T13 · Linking conflict (identity already exists)

1. Ensure Google G1 / email B belongs to **Account A** (from T9/T10/T12).
2. Fresh guest → Settings → try to link that **same** Google account (or email+password for B).
   **Expected:** conflict modal — _"This identity already belongs to another account"_ — with **Keep this account** (default, nothing changes: still guest, same UID, Onboarding data intact) and **Sign out anyway** options. **No silent merge, no second account, no data loss.** Dashboard user count unchanged.

### T14 · Sign-out (permanent account)

1. Settings → Sign out → confirm.
   **Expected:** Welcome screen; relaunch still Welcome; signing back in with the same credentials restores the same UID/profile.

### T15 · Sign-out (guest — destructive, do on a throwaway guest)

1. Fresh guest (do not link) → Settings → Sign out.
   **Expected:** stronger warning mentioning guest data cannot be recovered → Welcome. Relaunch creates a **new** guest identity if you continue as guest (old UID orphaned in Dashboard — expected anonymous behaviour; note its UID for cleanup).

### T16 · Sign-in links can't take over the app (Phase 10; needs a build with this change; fictional accounts, Android and iOS)

Send the made-up links with `adb shell am start -a android.intent.action.VIEW -d "<link>"` (quote the link again for the phone's shell if it contains `&`), or from a note on the phone.

1. Signed in as a guest with one medicine: open `meditrack://auth-callback#access_token=x&refresh_token=y`, then `meditrack://verify-email?code=made-up-code-123`, with the app open and again with it closed.
   **Expected:** still the same guest, with the medicine. The `verify-email` link shows a message that it can't be used; `auth-callback` links are refused without one, because the sign-in screen reports those.
   In Expo Go the app still asks for `meditrack://` links, which open the installed app instead. So the steps with real emails need a build.
2. Signed out: register A, but don't open the email. Continue as a guest, add a medicine, then open A's email on the phone.
   **Expected:** "Switch to another account?" with the guest warning. **Stay in my account** keeps the guest and the medicine.
3. Repeat 2 with a registered account B that has an unsent change (airplane mode on while making it, off before opening the link). Choose **Switch accounts**.
   **Expected:** A is open, with none of B's medicines or reminders. Signing in to B again shows the unsent change.
4. Open a link that was already used. **Expected:** nothing changes.
5. Open a reset email more than an hour old, or on another phone. **Expected:** nobody is signed in.
6. Repeat T3, T7 and T9, and T10 to T12 once Google and Apple are set up. The link in the email must lead to `?code=`, not `#access_token=`.

**Results, Android (POCO C71, local release build, real emails, 2026-12-22 and 23):**

- Passed: made-up links while signed out, open and closed (1, in part; as a signed-in user only in Expo Go); keeping the guest (2, with a reset link instead of a sign-up link); switching accounts and signing back in (3, without an unsent change); a used link (4); sign-up, password reset and guest linking (6).
- To do (postponed 2026-12-23, hourly email limit reached): a guest adds an email, and afterwards the account has one session on the server, not two (`auth.sessions`).
- Not tested on a phone: switching with an unsent change (the app sends it as soon as it is online), an old link or one from another phone (5), Google and Apple, iPhone.

---

## 8. Troubleshooting quick reference

| Symptom                                                 | Likely cause → fix                                                                                                   |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| "Anonymous sign-ins are disabled"                       | §1.2 not enabled/saved                                                                                               |
| Email link opens browser but app stays on verify screen | Redirect URL missing (§1.4) or link opened on a device without the app → tap the link **on the phone**, or go back to the app and sign in |
| "Email not confirmed" loop                              | Confirmation not completed; resend from verify screen (mind rate limits)                                             |
| OAuth returns to browser with an error page             | Redirect URL not allow-listed (§1.4) or provider credentials wrong (§1.5/1.6)                                        |
| Linking fails generically                               | Manual linking OFF (§1.3)                                                                                            |
| Session lost after every restart                        | You're in Expo Go / web preview, or `.env` missing → use dev build (§3); check SUPABASE env vars (§2)                |
| Registration twice with same email                      | Expected conflict error message; use Sign in instead                                                                 |

---

## 9. Cleanup (after sign-off, dev project only)

Dashboard → Authentication → Users: delete test users created for T1–T15 (and orphaned guests from T15). Optionally truncate `public.profiles` is **not** needed — deleting the auth user cascades the profile.

---

## 10. Results record

Copy this table into your test notes (or fill _Actual_/_Pass?_ in place). One row per test; attach Dashboard screenshots for T1/T5/T9/T10/T11/T13.

| ID  | Test                              | Expected (short)                                            | Actual | Pass? | Date / initials / notes |
| --- | --------------------------------- | ----------------------------------------------------------- | ------ | ----- | ----------------------- |
| T1  | Registration + trigger profile    | Verify screen; profile row w/ metadata, onboarding null, v1 |        |       |                         |
| T2  | Wrong password; unconfirmed login | Friendly errors; routed to verify                           |        |       |                         |
| T3  | Verify via deep link              | Onboarding gate                                             |        |       |                         |
| T4  | Verify on another device + resend | Blank page there; signing in on the phone works             |        |       |                         |
| T5  | Onboarding persists               | Tabs; SQL shows completed_at/mode/version++                 |        |       |                         |
| T6  | Persistence across restarts       | Lands on Today; clear-storage → Welcome                     |        |       |                         |
| T7  | Password recovery                 | Reset flow; old pw fails, new works; link single-use        |        |       |                         |
| T8  | Guest entry                       | Onboarding→Tabs; Guest badge; profile exists                |        |       |                         |
| T9  | Link email                        | Same UID; Account badge; verified                           |        |       |                         |
| T10 | Link Google                       | Same UID; Google identity; no new user                      |        |       |                         |
| T11 | Link Apple (iOS)                  | Same UID; Apple identity                                    |        |       |                         |
| T12 | Direct Google/Apple sign-in       | Session → Onboarding/Tabs                                   |        |       |                         |
| T13 | Linking conflict                  | Conflict modal; guest untouched; user count same            |        |       |                         |
| T14 | Sign-out (permanent)              | Welcome; same UID on re-login                               |        |       |                         |
| T15 | Sign-out (guest, destructive)     | Strong warning; new guest ≠ old UID                         |        |       |                         |

**Sign-off:** ☐ All must-pass tests (T1–T14) passed · ☐ Known issues noted below · Tester / date: ______________
