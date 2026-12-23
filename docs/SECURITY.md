# MediTrack — Security

Status: **Phase 0, approved.** Normative security requirements for all phases. Medication data is sensitive health-related information even when self-entered; the design treats it accordingly. MediTrack makes **no HIPAA/BAA compliance claim** (see §9).

## 1. Principles

1. **Owner-private by construction:** every user-owned table has RLS forcing `user_id = auth.uid()` (DATABASE_SCHEMA §4). Privacy does not depend on application code behaving.
2. **Least privilege:** anon (publishable) keys only in clients; `service_role` exists only in server-side secrets (Edge Functions / Vercel serverless) and is never shipped, logged, or committed.
3. **Defense in depth:** RLS + DB constraints + Zod validation + repository checks; any single layer failing must not expose or corrupt data.
4. **No secrets in the repo:** environment variables only; `.env.example` contains placeholders; CI fails on committed `.env` files / detected service-role keys.
5. **Data minimization in logs and notifications:** clinical content never appears in logs, analytics, crash reports, or lock-screen text by default (§6).

## 2. Authentication

- Email/password with Supabase email confirmation, password reset via deep link, and Supabase/Auth rate limiting. Minimum password policy per Supabase project settings (length ≥ 12 recommended; evaluated Phase 1).
- Google OAuth and Sign in with Apple via Supabase providers. Client IDs/secrets live only in Supabase/EAS/Vercel secret stores. Apple requires the native capability and a Services/App ID configuration; verified in Phase 1.
- **Anonymous (guest) users** are real `auth.users` (`is_anonymous`, role `authenticated`) with their own `profiles` row and identical RLS rights over their own data.
- Sessions: Supabase access token + refresh token stored on mobile exclusively via the `expo-secure-store` adapter. On web, Supabase browser client session handling (httpOnly-cookie SSR pattern via server components where applicable) — never `localStorage` for tokens in the admin app.
- No custom JWT issuance in MVP; Edge Functions verify the caller's JWT (`Authorization` header) and rely on RLS / explicit `auth.uid()` checks.

### 2.1 Links that complete a sign-in (Phase 10, SEC-01 and SEC-02)

Any app or web page can open a `meditrack://` link, and another Android app can register the same scheme to receive ours. So nothing in a link is trusted.

- **PKCE with SHA-256.** A link brings back a one-time code, never tokens. The code only works with a secret that this phone made and keeps in SecureStore. React Native has no WebCrypto, so `src/lib/web-crypto.ts` supplies secure random numbers and SHA-256 from `expo-crypto`. If they are missing, the app refuses to start instead of using the weaker `plain` method.
- **What is refused:** any link with a token in it, a code at any address but the three we ask for (`auth-callback`, `verify-email`, `reset-password`), a missing, malformed or repeated code, and a code for an action this phone didn't start in the last 24 hours. None of these are sent to the server.
- **Whose account it is comes first.** The code is exchanged in a separate client that lives in memory (`auth-callback.ts`), so the current session stays as it is. The auth store then compares accounts:
  - nobody signed in, or the same account: the new session is used;
  - adding a sign-in method, and another account comes back: refused;
  - another account, guest or registered: the user is asked. Until they choose to switch, nothing changes. Any other answer, or closing the app, keeps the current account.
- **Switching** first checks that the new sign-in still works, then signs out the usual way. Unsent changes of a registered account are kept in its own file. A guest is told that everything in the guest account is lost.
- **Same account:** when a link replaces the session of the account in use (a guest adding an email, for example), the old session is then ended on the server. Without a connection it stays open there, but its tokens are no longer on the phone.
- Every sign-in request gives up after 15 seconds (`limited-fetch.ts`), as sync requests do.
- Signing out forgets the actions that were started.
- Logs contain fixed reason words, never the link, code, tokens, email address or the server's text.
- A link must be opened on the phone, and in the app, that asked for it. Elsewhere an email address is still confirmed, and the user signs in with their password. A password reset has to be opened on the phone.

## 3. Authorization

- Owner access: `auth.uid() = user_id` on every user-owned table (§1, DATABASE_SCHEMA §4), `id = auth.uid()` on `profiles`.
- `dose_status_history`: INSERT/SELECT own only; UPDATE/DELETE grants and policies are absent for all client roles — history is tamper-evident against client compromise of the app layer (server-side compromise is out of scope for this model; see §9).
- Admin: `profiles.app_role = 'admin'` is settable only server-side (direct table edit via secured dashboard or a server-only function). Any admin read path (Phase 4) re-checks the role in SQL/server code; there is no client-side “is admin” trust.
- Account deletion/export Edge Functions: verify JWT, operate only on `auth.uid()`, and use `service_role` internally within the function boundary.

## 4. Anonymous accounts and guest→permanent linking

- **Linking preserves UID:** email/password linking and OAuth `auth.linkIdentity` attach new credentials to the _same_ anonymous `auth.users` row. All medications, schedules, dose logs, and history remain valid under unchanged RLS ownership. There is no merge/migration step to corrupt or duplicate clinical records.
- **Linking failure mode:** if the identity already belongs to a different account, Supabase rejects the link. UX must offer “sign in to that account instead” and must never silently merge two histories (a merge feature is out of scope; silently discarding either history would be a safety defect).
- **Recovery limitation (must be communicated in-product before guests create data):** an anonymous account has no email/phone to recover with. Uninstalling the app, clearing app data, losing the device/session, or SecureStore loss ⇒ the account and its unsynced/local data are **unrecoverable**; synced server data exists but is inaccessible without the session. Copy: persistent non-blocking banner + upgrade CTA; a stronger interstitial before first medication creation for guests.
- Anonymous users may still export and delete their account (§7) while signed in.
- Multi-user device hygiene (changed in Phase 6): each account has its own database file. Another account's file is never opened, read or uploaded; cached Query data is cleared and reminders are reconciled when the user changes. Signing out deletes the file if everything was sent. Otherwise the user decides: sync first, keep the changes hidden until the same account signs in again, or (guests) delete them. Signing out ends the session on this phone only and works offline; the server session then runs out by itself.
- SecureStore also holds notes without names or medical content: that the server ended a session (with the guest's account id), which database file an account uses, and whose unsent changes are kept.

## 5. Secrets and configuration

| Secret                                                      | Where it lives                                                                        | Never                                                        |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `EXPO_PUBLIC_SUPABASE_URL`, `EXPO_PUBLIC_SUPABASE_ANON_KEY` | EAS env vars (build), `.env` locally (git-ignored)                                    | committed with real values                                   |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Vercel env                                                                            | — (anon key is publishable _because_ of RLS)                 |
| `SUPABASE_SERVICE_ROLE_KEY`                                 | Supabase Edge Function secrets; Vercel server-only env (admin/deletion/export routes) | mobile bundle, web client bundle, git, logs, Expo public env |
| OAuth client secrets (Google/Apple)                         | Supabase Auth provider config / EAS secrets                                           | source code                                                  |
| EAS/Vercel/Supabase tokens                                  | CI secret stores                                                                      | repo, developer machines beyond need                         |

Env validation at startup: mobile/web fail fast with a clear error if required public env vars are missing (no fallback URLs/keys in code).

## 6. Sensitive-data handling and logging restrictions

**Never log** (app logs, crash reporting, analytics, support tooling): medication names or generic names, dosage amounts/units, instructions/notes, dose statuses/times, occurrence IDs tied to a user, email addresses, tokens (access/refresh/push), or full record payloads. Permitted log content: opaque internal IDs (hashed where feasible), operation types, counts, timings, error codes.

- A single redacting logger (`src/lib/logger`) is the only logging entry point; `console.*` is lint-banned in `src/` outside it. Repository layer logs request metadata (entity, op, status code) — not bodies.
- Analytics/crash SDKs (if adopted post-MVP): clinical screens/titles stripped, user IDs hashed or omitted; any such adoption requires amending this document.
- Notifications: default body contains no medication name/dose (ARCHITECTURE §8.1); push payloads (post-MVP) contain only opaque IDs.
- Exports: generated server-side, delivered via short-lived signed URL to the authenticated owner only; no export content in URLs/email bodies.

## 7. Account deletion and data export

> **Changed, 2026-12-23.** `ACCOUNT_DELETION_EXPORT_PLAN.md` is the approved design and wins where this section differs: the database removes the rows itself, and the download is made on the phone, with no file on a server. The function exists but isn't deployed.

**Deletion** (in-app Settings → Delete account): re-authentication/fresh-login requirement + explicit typed confirmation; Edge Function (JWT-verified, `service_role` internal) deletes, in order: storage objects (avatars/exports) → `device_tokens` → `dose_status_history` → `dose_logs` → `schedule_slots` → `medication_schedules` → `medications` → `profiles` → `auth.users`, then revokes sessions. Client wipes local mirror/outbox/notifications on success. Deletion is irreversible; product copy says so. Soft-deleted rows (`deleted_at`) are hard-purged by this cascade and by a scheduled purge job (Phase 4) after a documented retention window (default 30 days) — tombstones needed for sync are retained only within that window.

**Export:** Edge Function (or serverless route) producing JSON (full fidelity incl. history) and CSV (medications, dose logs) for `auth.uid()` only, written to a private bucket object with a ≤15-minute signed URL, auto-expired. Export generation is rate-limited per user.

## 8. Input validation and abuse controls

- Zod schemas in `packages/validation` validate all client input; DB `CHECK`/FK/unique constraints independently enforce integrity (DATABASE_SCHEMA §2). Timezone strings validated against the platform IANA list client-side, stored as text server-side.
- Supabase Auth rate limits (sign-in attempts, password reset, anonymous creation) left enabled; anonymous-sign-in abuse (scripted account creation) is monitored via Auth settings/CAPTCHA options evaluated in Phase 1 if abuse is observed.
- File uploads (if avatars enabled): private bucket, type/size validation, owner-scoped policies (`user_id` folder prefix), no public listing.
- Dependencies: pinned versions, lockfile committed, `pnpm audit` in CI, Dependabot/Renovate for updates; new dependencies require justification against ARCHITECTURE §2's “fewest libraries” rule.

## 9. Compliance posture and residual risks

- Data is encrypted in transit (TLS) and at rest by Supabase defaults. MediTrack does **not** claim HIPAA eligibility/BAA, GDPR certification, or medical-device status in MVP; store listings and the privacy policy must describe data collection accurately (account-tied health-related entries) — Phase 4 legal/store review item.
- Residual risks accepted/documented: (a) a compromised unlocked device can access the signed-in app (mitigated by OS lock expectations; no in-app PIN in MVP); (b) notification timing itself reveals a regimen exists (mitigated by generic text default); (c) self-entered data accuracy is the user's responsibility (disclaimers in README/product copy); (d) multi-device same-slot materialization relies on deterministic `occurrence_id` — tested explicitly in Phase 2.
- Incident basics: Supabase/Vercel/EAS account MFA for maintainers, scoped CI tokens, prompt rotation procedure if a secret is suspected leaked (rotate service role / re-issue keys, purge sessions).

## 10. Security verification plan (per phase)

Phase 1: RLS policy tests (two-user isolation incl. anonymous), SecureStore session check, env/secret scan in CI. Phase 2: offline-conflict + history immutability tests, notification permission matrix. Phase 4: deletion/export end-to-end test, admin role negative tests, dependency audit, store privacy-declaration review.
