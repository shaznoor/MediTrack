# MediTrack — Phase 2 Report (Authentication and User Accounts)

Status: **Phase 2 implementation complete; hosted Auth settings + physical-device E2E remain owner actions (see §5).** No Phase 3 features (medication CRUD, schedules, reminders, dose tracking) were implemented.

## 1. Files created and changed

**Created**

- `apps/mobile/src/features/auth/auth-service.ts` — Supabase Auth service layer (email sign-up/in, guest, Google/Apple OAuth + native Apple, linking, recovery, OTP verify/resend, sign-out, PKCE redirect completion) with user-safe error mapping (no emails/tokens in logs).
- `apps/mobile/src/features/auth/profile-service.ts` — `profiles` fetch/ensure (trigger fallback) + version-checked updates.
- `apps/mobile/src/features/auth/auth-utils.ts` — pure, unit-tested helpers: protected-route resolution, error mapping, OAuth callback parsing.
- `apps/mobile/src/features/auth/GuestConfirmModal.tsx` — guest no-recovery interstitial (SECURITY.md §4).
- `apps/mobile/src/stores/auth-store.ts` — Zustand auth store: session restore via SecureStore-backed client, `onAuthStateChange`, cold/warm deep-link handling, password-recovery flag.
- `apps/mobile/app/(auth)/verify-email.tsx`, `apps/mobile/app/(auth)/reset-password.tsx` — new screens.
- `apps/mobile/scripts/tests/verify-auth-utils.mjs` — 24-check Node test suite (wired into mobile `test` script with the Phase 1 spike scripts).
- `supabase/migrations/20261210120000_profiles_auth.sql` — `profiles` table (DATABASE_SCHEMA §2.1 + `onboarding_completed_at` gate column), `touch_updated_at` trigger, `handle_new_user` SECURITY DEFINER signup trigger, RLS owner-only policies, column-level grants (clients cannot write `app_role`).
- `supabase/migrations/20261210130000_fix_profile_function_advisors.sql` — pin `search_path` on `touch_updated_at`; revoke direct EXECUTE on trigger functions from API roles.
- `supabase/migrations/20261210140000_harden_profiles_grants.sql` — revoke Supabase default table-level ALL grant to `authenticated` (would have bypassed column restrictions); re-grant minimum (SELECT + column INSERT/UPDATE, no DELETE).
- `supabase/config.jsonc` — CLI v3 config (auth: anonymous + manual linking enabled, email confirmations on, min password 12 `letters_digits`, redirect allow-list incl. `meditrack://` deep links).
- `docs/SUPABASE_MCP.md` (Phase 1.5/2 interlude) — MCP setup/verification/workflow; `docs/PHASE_2_REPORT.md` (this file).

**Changed**

- Screens: `welcome` (real guest flow), `(auth)/login|register|forgot-password` (real calls, busy/error/success states, Google/Apple/guest actions), `onboarding` (persists home timezone + mode to `profiles`), `index` (splash = session restore), `_layout` (protected-navigation `AuthGate` + new routes), `(tabs)/settings` (now Profile & Account settings: avatar placeholder, display-name edit, email/identity display, guest upgrade/linkage incl. conflict modal, timezone mode, sign-out; theme/spikes retained).
- `src/lib/supabase.ts` (PKCE flow), `src/providers/AppProviders.tsx` (dropped GestureHandlerRootView — no gesture UI yet; v3 types rejected the wrapper).
- `packages/validation` — password policy 12+ chars; added `resetPasswordSchema`, `linkEmailSchema`, `emailOtpSchema`, `profileUpdateSchema`.
- `packages/types` — `UserProfile.onboardingCompletedAt`.
- `apps/mobile/package.json` / `pnpm-lock.yaml` — `expo-auth-session`, `expo-crypto`, `expo-web-browser`, `expo-apple-authentication` (SDK-58-pinned via `expo install`); `test` script.
- `apps/mobile/app.json` — `expo-web-browser` + `expo-apple-authentication` config plugins.
- `README.md`, `docs/DEVELOPMENT_ROADMAP.md`, `docs/DEPLOYMENT.md`, `AGENTS.md` — Phase 2/MCP status and rules.

## 2. Features implemented

- **Email/password:** registration (with display name + metadata for profile trigger), login, email verification (deep-link PKCE + 6-digit OTP fallback + resend), forgot/reset password (deep-link recovery session → forced reset screen → password update).
- **Google:** browser OAuth via `expo-auth-session`/`expo-web-browser` with PKCE (`signInWithOAuth`/`exchangeCodeForSession`).
- **Apple:** native Sign in with Apple (`expo-apple-authentication`, SHA-256 nonce → `signInWithIdToken`) on iOS when available; browser OAuth fallback otherwise.
- **Guest:** anonymous sign-in with pre-data no-recovery interstitial; persistent SecureStore session; upgrade CTAs.
- **Linking (UID-preserving):** email/password via `updateUser`, Google via `linkIdentity` (OAuth), Apple via `linkIdentity` (ID token). Conflicts (identity belongs to another account) stop linking and show a guidance modal — never silently creates/merges accounts; guest data stays attached to the same UID on success.
- **Profile:** display name edit (profiles table + auth metadata), email + verified state, avatar placeholder (initials), linked-identity chips, home timezone + `home`/`device` mode persisted to `profiles` (version-checked), onboarding gate (`onboarding_completed_at`).
- **Navigation/security:** protected-route gate (unauthenticated→welcome, unconfirmed→verify, recovery→reset, incomplete→onboarding, onboarded→tabs); loading/error/success states on all auth screens; SecureStore-backed Supabase session (web falls back to default storage); service-role key nowhere in client code; redacting logger unchanged.
- **Supabase (dev project `meditrack-dev`, ref `ryxxuydauolswmwineoz`):** 3 migrations applied via CLI (`db push --remote`); verified live — `profiles` columns/defaults exact, RLS enabled, 3 owner policies, triggers `on_auth_user_created` + `profiles_touch_updated_at`, functions present, grants hardened (`authenticated=r` table-level + column INSERT/UPDATE only, `app_role` unwritable by clients, no DELETE), security + performance advisors **clean** after the fix migrations.

## 3. Supabase configuration still required (owner, hosted project)

Local `config.jsonc` does **not** change hosted settings by itself. In Dashboard → Authentication for `meditrack-dev` (or CLI config push once you approve it):

1. **Providers:** Email enabled with **Confirm email ON**; **Anonymous sign-ins ON**; **Manual linking ON** (Authentication → Providers / Identity settings).
2. **Redirect URLs allow-list:** `meditrack://verify-email`, `meditrack://reset-password`, `meditrack://auth-callback` (plus `exp://127.0.0.1:8081/**` for Expo Go dev).
3. **Google provider:** OAuth client ID/secret (console.cloud.google.com authorized redirect = Supabase callback), enable in Dashboard.
4. **Apple provider:** Services ID + key (developer.apple.com), enable in Dashboard; iOS entitlement comes from the `expo-apple-authentication` plugin (needs a development build).
5. **Passwords:** minimum length 12, require letters+numbers (matches `packages/validation`).
6. **App env:** create `apps/mobile/.env` from `.env.example` with the dev project URL + publishable key (`sb_publishable_…` from Dashboard → Settings → API; do not commit).

Until 1–2 are done, guest sign-in returns "Anonymous sign-ins are disabled" (verified live) and email linking/OAuth redirects will fail — by design, app-side.

## 4. Tests executed and results

| Test                                                                                                                                            | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `turbo run typecheck lint test --force` (all workspaces)                                                                                        | ✅ 14/14 tasks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `verify-auth-utils.mjs` (24 checks: route gate ×12, error mapping ×5, callback parsing ×5, email-confirmation ×3 — incl. no-PII-leak assertion) | ✅ all pass (`pnpm --filter @meditrack/mobile test`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Phase 1 spike scripts (occurrence UUIDv5, SQLite)                                                                                               | ✅ still pass                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `npx expo-doctor`                                                                                                                               | ✅ 20/20                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `npx expo export --platform ios` (NativeWind/Metro bundle with all auth code)                                                                   | ✅ exported                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `pnpm --filter @meditrack/web build`                                                                                                            | ✅ static landing                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Migration dry-run + apply (`db push --remote`) ×3                                                                                               | ✅ applied cleanly, history verified via CLI + MCP `list_migrations`                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Schema/RLS/grants/triggers inspection (MCP `execute_sql`, read-only)                                                                            | ✅ columns/policies/triggers/functions exact; grants hardened after audit caught Supabase default table-level ALL (fixed in `…140000`)                                                                                                                                                                                                                                                                                                                                                                                           |
| Advisors (security + performance)                                                                                                               | ✅ clean after fix migration `…130000`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Live E2E vs dev project (disposable-inbox API probe, 2026-12-11)                                                                                | ✅ Mostly pass: signup → email verify (token_hash) → profile trigger row + metadata → onboarding gate/version-checked update → wrong-password rejection → RLS isolation (read/update both ways) → guest anonymous (hosted setting enabled by owner) + trigger row → sign-out. ⏳ Password-recovery + guest-email-linking blocked only by built-in mailer rate limit (`email rate limit exceeded`) across three attempts. Disposable test users remain in the **dev** project only (cleanup: Dashboard → Authentication → Users). |
| Android dev build on Pixel_7 emulator (`expo run:android`)                                                                                      | ❌ Blocked by local toolchain, not app code: Gradle distribution download fails via Java SSL (worked around with a local zip), then `react-native-worklets` native CMake build loops (`ninja: manifest still dirty`) deterministically on this Windows setup, even after cleaning build caches. JS bundle/export succeeds. Reliable path: EAS cloud build (owner Expo login).                                                                                                                                                    |
| Physical device (Android/iOS): OAuth browser flows, Apple native, deep links, SecureStore persistence across restart                            | ❌ Not executed — needs the dev build above (Android) / macOS+Xcode (iOS) and the owner's Google/Apple accounts. Manual checklist in MANUAL_VERIFICATION.md.                                                                                                                                                                                                                                                                                                                                                                     |

## 5. Known limitations

1. Hosted Auth settings (§3) are owner-pending; until then guest/OAuth/linking live flows cannot succeed.
2. Email confirmation deep links require the redirect allow-list (§3.2); OTP entry is the fallback path.
3. Apple sign-in needs a development build + Apple developer config; browser OAuth fallback covers other platforms.
4. Web build uses Supabase default browser storage (landing page only; no web auth UI in Phase 2 — mobile is the auth surface).
5. `profiles.version` is client-writable by design (own-row optimistic concurrency); server timestamps are trigger-maintained.
6. Account deletion/export remain Phase 4 (Settings notes this); avatar is a placeholder (no upload yet).

## 6. Manual verification instructions

After §3 is configured and `.env` is set, with a **development build** (`eas build --profile development` or `expo run:ios/android`; SecureStore/SQLite/notifications don't run in Expo Go):

1. **Register** with a real mailbox → verify-email screen → tap link (or enter OTP) → onboarding → tabs. Kill/relaunch app → session restored straight to tabs.
2. **Wrong password** → friendly error, no crash. **Forgot password** → email link opens app → reset screen → new password → tabs.
3. **Guest:** Welcome → Continue as guest → interstitial → onboarding → tabs; banner/profile shows Guest. Then **link email** (Settings) → confirm via email → badge flips to Account, same data/UID. Repeat with **Link Google** (and Apple on iOS) on a second guest.
4. **Conflict:** try linking a Google identity that already has its own account → conflict modal; guest data untouched.
5. **Sign out** (guest warning appears; permanent account returns via login) → relaunch lands on Welcome.
6. **Timezone:** switch Home/Device in Settings and onboarding — saved to profile (check via MCP `execute_sql` selecting own row… as owner via Dashboard Table Editor).

**Phase 3 (medications/schedules/notifications/offline sync) not started, per instructions.**
