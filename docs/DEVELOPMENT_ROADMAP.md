# MediTrack — Development Roadmap

Status: **Phase 0, approved.** Phases are sequential approval gates: each phase ends with a review and explicit approval before the next begins. This roadmap matches ARCHITECTURE.md, DATABASE_SCHEMA.md, FEATURES.md, SECURITY.md, and DEPLOYMENT.md; if a phase discovers a conflict, the architecture documents are amended first, then the phase continues.

## Phase 0 — Architecture and planning ✅ (this phase)

Deliverables: `README.md`, `docs/ARCHITECTURE.md`, `docs/DATABASE_SCHEMA.md`, `docs/FEATURES.md`, this roadmap, `docs/SECURITY.md`, `docs/DEPLOYMENT.md`. No application code. Exit criterion: user approval of the Phase 0 design (obtained; amendments on occurrence identity, status audit/optimistic concurrency, dual timezone modes, auth linking, and local-first notifications are incorporated throughout).

## Phase 1 — Monorepo, design system, spikes ✅ (complete, narrowed scope)

**Status:** complete per the Phase 1 instruction, which narrowed this phase to monorepo initialization, the mobile design system, placeholder screens, and technical spikes — explicitly **without** real authentication, Supabase schema, or medication CRUD. Those roadmap items (auth foundation, migrations/RLS, medication CRUD) are **carried into Phase 2** below. Details: PHASE_1_REPORT.md.

- **Monorepo:** Turborepo + pnpm workspaces; `apps/mobile`, `apps/web`, `packages/{types,validation,config}`; TypeScript strict, ESLint, Prettier; CI skeleton (typecheck/lint/test/audit).
- **Spikes (time-boxed, decision recorded in ARCHITECTURE):** NativeWind v4 on the pinned Expo SDK (fallback: token `StyleSheet`); `expo-sqlite` repository + outbox skeleton; Expo Updates channel wiring. Spike failure triggers the documented fallback, not a redesign.
- **Supabase:** local stack + staging project; migrations for `profiles`, `medications` (incl. refill fields), `medication_schedules`, `schedule_slots`; RLS policies + two-user isolation tests (incl. anonymous user); generated types committed.
- **Auth:** email/password, Google, Apple, anonymous guest; SecureStore session adapter; guest→permanent linking preserving UID (`linkIdentity` / email linking) with the in-product recovery-limitation interstitial; profile-creation trigger; onboarding (home timezone + timezone-mode choice).
- **Mobile shell:** Expo Router groups per ARCHITECTURE §9 `(auth)`, `onboarding`, `(tabs)` skeletons; session gate; design-system primitives (Button/Input/Card/…); medication list/create/edit/deactivate with shared Zod forms and TanStack Query + SQLite-backed repository (online path first, outbox writes queued).
- **Web shell:** Next.js app with `(marketing)` placeholder route and env validation; Vercel project linked (preview deploys), no admin yet.
- **Exit criteria:** sign up/sign in (all four methods) on a physical device; guest data survives linking under the same UID (test-verified); medication CRUD persists to Supabase under RLS; CI green incl. secret scan.

## Phase 2 — Authentication and user accounts ✅ (implementation complete; hosted settings + device E2E pending owner)

**Status (2026-12-10):** Authentication implementation is complete and verified as far as this environment allows: profiles migration applied to `meditrack-dev` (3 migrations, advisors clean), mobile auth (email/Google/Apple/guest + UID-preserving linking, recovery, OTP verification, protected navigation, profile/timezone settings) implemented and unit-tested (`scripts/tests/verify-auth-utils.mjs`). **Outstanding owner actions:** hosted-project Auth settings (anonymous sign-ins, manual linking, redirect URLs, Google/Apple providers) and physical-device E2E (registration with a real mailbox, OAuth, linking) — see PHASE_2_REPORT.md. Medication CRUD, schedules, occurrence engine, and offline sync move to Phase 3.

- **Domain engine:** schedule expansion (daily/weekly/interval), effective-timezone resolution (`home` vs `device`), DST gap/overlap policy, deterministic `occurrence_id` (UUIDv5) generation, next-dose and overdue computation. Exhaustive unit tests with fixed clocks/zones (`America/New_York` DST 2026 transitions, `Asia/Karachi`, `Pacific/Auckland` date-line cases).
- **Dose materialization:** `dose_logs` (scheduled + ad-hoc) upserted idempotently on `(user_id, occurrence_id)`; status lifecycle `pending→taken/skipped/snoozed→missed` with `grace_window_minutes`; `dose_status_history` append on every transition (incl. creation and system `missed`); optimistic-concurrency updates with conflict surfacing/resolution UI (no silent overwrite).
- **Offline sync completion:** SQLite mirror for all syncable tables, outbox push/pull with tombstones, per-entity `last_pulled_at`, conflict states, multi-user-device wipe on UID change, reinstall restore.
- **Notifications:** platform-aware reconciliation (deterministic iOS identifiers from `occurrence_id`, Android hashed IDs + channel), bounded rolling horizon (never assuming unlimited pending), contextual permission flow, Android exact-alarm settings deep link with inexact fallback, Taken/Skipped/Snooze actions writing through the outbox, medication-name privacy toggle honoured.
- **Today screen** fully wired: timeline of today's doses (both timezone modes), quick status actions, empty/permission-denied states, sync/conflict indicators.
- **Exit criteria:** offline creation of schedule + doses syncs without duplicates (retries, two-device materialization test); killing/relaunching the app and changing device timezone in `device` mode re-anchors correctly; notifications verified on physical Android + iOS (incl. denied-permission and inexact-alarm paths).

## Phase 3 — Medicine management ✅ (implemented on mobile; accepted by the owner 2026-12-15)

**Status (2026-12-15):** the owner narrowed Phase 3 to medicine management only. Mobile list/add/details/edit/archive/restore/soft delete, shared validation, repository and tests are in place. Migration `20261215120000_medications.sql` was applied to `meditrack-dev` on 2026-12-15 with owner approval. Details: PHASE_3_REPORT.md.

**Renumbering (owner brief, 2026-12-15):** medication scheduling is Phase 4, and offline storage/sync is Phase 6. The remaining items below (notifications, dose tracking, history/calendar/adherence, web landing) and the former Phase 4 release work have not been given new numbers; confirm them before the next phase starts. Phase numbers elsewhere in the Phase 0 documents follow the original plan.

## Phase 4 — Medication scheduling engine ✅ (implemented on mobile; accepted by the owner 2026-12-15)

**Status (2026-12-15):** recurrence, timezone and clock-change handling, deterministic occurrences, schedule tables with RLS and database-enforced versions, and the scheduling screens are in place and tested locally. Migration `20261216120000_medication_schedules.sql` was applied to `meditrack-dev` on 2026-12-15 with owner approval. Details: PHASE_4_REPORT.md.

## Phase 5 — Local reminders (code complete; device testing unfinished)

**Status (2026-12-16):** planning, reconciling, permissions, tap handling and automated tests are in place, with no database change. Android delivery, exact alarms and all changes pass on a phone in Expo Go; taps, reboot and app update need an installed build, and iOS is untested. Details: PHASE_5_REPORT.md. Offline sync is Phase 6 and dose records are Phase 7 (owner briefs).

## Interface redesign (2026-12-17, between phases, approved by the owner)

Rose and soft-grey look with Poppins, after the owner's Dribbble reference, for every mobile screen. Tabs are Today, Medications and History with a central add button; Settings opens from the gear, and the Schedule tab became the day strip on Today. Today lists real scheduled times (`src/domain/day-plan.ts`, read-only, from the Phase 4 engine). History is still sample data, and recording doses stays in Phase 7. No database or reminder-planning change. Seen on Android in Expo Go, light and dark; the signed-out screens, iOS and large system text are not checked yet.

## Phase 6 — Offline database and synchronization ✅ (accepted by the owner)

Local SQLite per account, outbox, conflict handling and plan sync. Details: PHASE_6_DESIGN.md, PHASE_6_GATE2_DESIGN.md, PHASE_6_REPORT.md.

## Phase 7 — Dose tracking and history ✅ (accepted by the owner 2026-12-21)

Taken/skipped records with status history, corrections, notes, two-answer decisions, dose sync, real Today groups and a History month calendar with counts. Migration `20261219120000_dose_tracking.sql` applied to `meditrack-dev`. Pushed at `7af313f`; EAS preview build installed on the Android test phone. Not yet verified on a phone: missed doses, the two-device question; iOS untested. Details: PHASE_7_DESIGN.md.

## Phase 8 — Dashboard, Calendar and Reports ⏸ DEFERRED — FUTURE RELEASE (owner decision 2026-12-21)

Not completed and not cancelled: a planned future enhancement, outside the initial MVP. The full design, decisions, 18-scenario test plan, steps and start conditions are in **PHASE_8_DESIGN.md**; it must be revalidated against the accepted Phase 7 code before work resumes.

Reason: the core app already has substantial functionality; the essential experience should be validated first; Today should first be made reliable on the actual Phase 7 data; calendar and advanced reports are not needed for the initial release.

Deferred features: enhanced Today dashboard (daily summary), monthly calendar with planned future days, daily/weekly/monthly reports, medication-wise breakdown, historical analytics. These are not moved into any other phase without owner approval.

## Phase 9 — Settings, Preferences and UX Polish ✅ (accepted by the owner 2026-12-22)

One Settings page in `src/features/settings`; name and home time zone edited on their own screens; the theme remembered on the phone; clearer reminder and sync wording; labels, keyboard room and shaped History marks. No migration or new dependency. Code up to `66fbf8d`.

- Seen on the Android phone in the installed build (`3c17833`): Settings, refusing and cancelling a home time zone change, the remembered theme, reminders set again after a restart, a missed dose on Today and in History.
- Seen on the phone in Expo Go only (`66fbf8d`): forms making room for the keyboard.
- Not seen on a phone: the mark colour on the selected day (automated test only), saving a new name or home time zone, the "changed on another device" message, large system text, screen readers. iOS untested.
- Left out by decision or waiting on the owner: grace window and language, legal and support links, app icon artwork, deletion and export.

Details: PHASE_9_DESIGN.md.

## Current MVP work (after Phase 9)

The remaining MVP work, as already listed in this roadmap (not renumbered here):

- Phase 7 follow-ups: the phone check still open (the two-device question) and improving the existing Today experience where necessary.
- What Phase 9 left open (above), and account management (FEATURES §8; deletion/export under "Account lifecycle" below).
- Security and privacy review (hardening below; SECURITY.md).
- Offline synchronization and reliability verification, including Phase 5 reboot/update checks on an installed build.
- Android and iOS installed-build testing.
- Web landing page and deployment (below).
- Final production-readiness checks and release preparation (DEPLOYMENT §8/§9).

## Remaining scope of the original Phase 3 — schedules, notifications, offline sync; history/calendar/adherence; web landing

**Note (2026-12-21):** schedules, notifications, offline sync and dose history are done (Phases 4–7). The **Calendar** and **Adherence** items below are deferred with Phase 8 (counts only, no percentage, per PHASE_8_DESIGN.md §5). Settings was completed in Phase 9 apart from the items listed there; the web landing remains MVP work.

Goal: the core reminder loop (carried from the original Phase 2 scope: medication CRUD + migrations/RLS for clinical tables, schedule/occurrence `domain/` engine with DST tests, dose materialization with immutable status history, SQLite mirror + outbox sync, local-notification reconciliation, fully-wired Today screen), then review/reporting surfaces and public web presence.

- **History:** filterable chronological dose record (snapshotted local times/zones), per-medication views, status-correction flow with history preserved.
- **Calendar:** month/agenda over materialized occurrences (future: active timezone mode; past: snapshots).
- **Adherence:** per-medication/overall percentages with counts over selectable ranges (domain-computed, optionally backed by the candidate SQL view in DATABASE_SCHEMA §6 after RLS review).
- **Settings completion:** profile, timezone mode/home zone (with re-anchoring confirmation), notification prefs, grace window, locale, sync status.
- **Web:** `(marketing)` landing page on Vercel (product, screenshots, store links, privacy policy page, contact), CSP/security headers, SEO basics, analytics-free or privacy-audited analytics per SECURITY §6.
- **Exit criteria:** adherence numbers reconcile against raw `dose_logs` in tests; landing live on production domain with previews per PR.

## Original Phase 4 — Account lifecycle hardening, admin (optional), release

Goal: production release readiness.

- **Account lifecycle:** deletion + export Edge Functions wired to Settings (reauth + confirmation, signed-URL export, rate limits), end-to-end tested incl. cascade and local wipe; tombstone purge job (30-day window); backup/PITR restore drill on staging.
- **Admin dashboard (optional, separately approved):** `(admin)` route group, server-side `app_role` checks, aggregate/support views only; negative tests for non-admin access. Skipped entirely if not approved — landing page ships regardless.
- **Hardening:** dependency audit clean, secret-scan gate, RLS regression suite expanded, logging-redaction audit (SECURITY §6), crash-free-rate instrumentation decision (privacy-audited or none).
- **Store release:** EAS production builds, OTA channels, store listings with accurate privacy/data-safety declarations, permission justifications, disclaimer surfaces, staged rollout and rollback runbook (DEPLOYMENT §8/§9).
- **Exit criteria:** DEPLOYMENT §9 release-gate checklist fully green; explicit go/no-go approval.

## Post-MVP (not committed)

Planned: **Phase 8 — Dashboard, Calendar and Reports** (deferred, designed; PHASE_8_DESIGN.md).

Server push (`device_tokens` already reserved) · caregiver/dependent sharing · refill history table · barcode scan · localization rollout · streaks · web dose app. Each requires its own mini-Phase-0 (architecture amendment) before implementation.

## Cross-phase risks and mitigations

| Risk                                                                            | Impact                                    | Mitigation (phase)                                                                                                                                       |
| ------------------------------------------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| NativeWind/Expo SDK incompatibility                                             | Styling rework                            | Time-boxed Phase 1 spike; pre-planned token-`StyleSheet` fallback (ARCHITECTURE §2)                                                                      |
| Expo SQLite/outbox edge cases (long offline periods, huge queues)               | Sync stalls/duplicates                    | Idempotency keys + unique constraints make retries safe; Phase 2 chaos tests (kill mid-sync, duplicate pushes)                                           |
| Transactional coupling of `dose_logs` update + history insert via PostgREST     | Partial transition without audit row      | Phase 2 evaluates a Postgres RPC/trigger for atomic transition+history; documented in DATABASE_SCHEMA §2.6                                               |
| Apple/Google provider config (consent screens, Apple capability, review quirks) | Auth delays, store rejection              | Phase 1 account/setup checklist; test linking failure paths explicitly                                                                                   |
| iOS 64-notification cap / Android exact-alarm denial                            | Missed/late reminders for dense schedules | Bounded horizon + frequent reconciliation; inexact fallback + settings deep-link copy; Today screen as source of truth (never promise unlimited pending) |
| Timezone/DST defects                                                            | Wrong-time reminders — safety-relevant    | Pure `domain/` expansion + fixed-clock DST test corpus before UI depends on it (Phase 2 gate)                                                            |
| Anonymous-user data loss complaints                                             | Support/trust harm                        | Interstitial + persistent upgrade CTA; identical export/deletion rights (SECURITY §4)                                                                    |
| Store privacy declaration mismatch                                              | Review rejection                          | Phase 4 legal/store review against actual data flows (DEPLOYMENT §5)                                                                                     |

## Dependency order

Auth foundation & schema (P1) → occurrence/sync engine (P2) is the critical path; history/calendar/adherence (P3) consume P2's materialized `dose_logs`; web landing (P3) is parallelizable with P2 once the Next.js shell exists (P1); admin/release (P4) depends on all prior phases' hardening.
