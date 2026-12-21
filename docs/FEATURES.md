# MediTrack — Features

Status: **Phase 0, approved.** MVP scope is fixed by this document; anything not listed under MVP is out of scope until a later phase explicitly adopts it.

## 1. Authentication and accounts (MVP)

| Feature                          | Behaviour / acceptance sketch                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Email + password sign-up/sign-in | Email confirmation required before first sign-in (Supabase default flow); password reset via emailed deep link; session persisted in SecureStore.                                                                                                                                                                                                                                         |
| Google OAuth                     | Supabase OAuth provider; returns a session for new and existing identities without duplicating accounts.                                                                                                                                                                                                                                                                                  |
| Sign in with Apple               | Required alongside Google on iOS (App Store rule); Apple provider configured in Supabase + native capability via Expo.                                                                                                                                                                                                                                                                    |
| Anonymous guest mode             | One tap enters the app as a Supabase anonymous user with full medication/schedule functionality. A clear, non-blocking warning states the limitation: **if the device/session is lost there is no account recovery** (see SECURITY.md §4), with a persistent “secure your data” prompt.                                                                                                   |
| Guest → permanent linking        | Upgrading (email/password via linking APIs, or OAuth via `auth.linkIdentity`) **preserves the anonymous UID**, so every existing medication, schedule, and dose record stays attached with no merge. Linking an identity already tied to another account surfaces a controlled error and a documented recovery path (sign in to that account instead; guest data is not silently merged). |
| Profile onboarding               | Display name (optional), **home timezone** (IANA, pre-filled from device), **timezone mode** choice (home vs device) with plain-language explanation, locale. Completable for guests identically.                                                                                                                                                                                         |
| Sign out / session expiry        | Sign-out clears local session and stops sync; on shared-device sign-in the previous user's SQLite mirror is wiped before a different UID signs in (see SECURITY.md).                                                                                                                                                                                                                      |
| Account deletion                 | In-app action → Edge Function deletes auth user + all rows (cascade) and any stored files/tokens; requires confirmation and re-authentication per SECURITY.md.                                                                                                                                                                                                                            |
| Data export                      | User-initiated export (JSON + CSV) generated server-side, delivered via short-lived signed URL; includes medications, schedules, dose logs, and status history.                                                                                                                                                                                                                           |

## 2. Medication management (MVP)

- Create/edit/deactivate/delete (soft) medications: name (required), generic name, dosage amount + unit, form (preset list), instructions/notes (free text), colour/icon, start/end dates, active flag.
- Refill fields (MVP): `quantity_remaining`, `refill_threshold`, `last_refilled_at` on the medication; a low-quantity indicator appears on the medication card and Today list when remaining ≤ threshold. No refill history, ordering, or pharmacy integration.
- Edit/delete effects: editing a schedule never rewriting historical dose snapshots; deactivation stops future occurrences and cancels their notifications; hard deletion of a medication with dose history is prevented (soft-delete only) — account deletion is the only hard purge.
- Validation: shared Zod schemas (`packages/validation`) + DB constraints; errors inline per field. No dosage/interaction advice is computed or displayed at any point.

**Phase 3 status:** implemented on mobile — list (search, active/archived filter, sort by name or recently updated), add, details, edit, archive/restore, soft delete. Only the name is required. Route of administration was added. Colour/icon have columns but no UI. Refill fields move to a later phase. Every operation currently needs an internet connection. There is no web version: the web app has no sign-in, and a web dose app is out of MVP scope (§9, §10).

- **Archive** (`is_active = false`) is for medications no longer taken: reversible, kept in the Archived filter. **Delete** (`deleted_at`) is for mistakes: hidden everywhere, not restorable in the app. Neither physically removes the row.
- **Edit conflicts:** if the medication changed elsewhere, nothing is overwritten. The user sees which fields changed and chooses to load the latest version or keep their own text and save again.

## 3. Recurring schedules (MVP)

- Per medication: frequency `daily` | `weekly` (chosen weekdays) | `interval_days` (every N days); fixed wall-clock times per day (one or more slots, each with optional label).
- Timezone behaviour per ARCHITECTURE §7, chosen per schedule: `home` mode anchors wall-clock times to `home_timezone`; `device` mode anchors them to the device's current zone. Switching modes re-anchors _future_ occurrences only.
- Occurrence materialization is deterministic (`occurrence_id`, ARCHITECTURE §5.1) and rolling (§8); the calendar shows upcoming occurrences generated from the same `domain/` expansion used for notifications, so UI and reminders can never disagree.
- DST gap/overlap policy per ARCHITECTURE §7.4 (shift-after-gap / first-occurrence), unit-tested in Phase 2.

**Phase 4 status:** implemented on mobile — one schedule per medication, with up to 24 times: every day, chosen weekdays, every 1–90 days, or once. Create, edit, pause, resume and delete from the medication details, which also list the next three calculated times. Archiving a medication pauses its schedule, and restoring leaves it paused. There are no reminders, dose tracking or calendar yet, and the Today and Schedule tabs still show sample data.

## 4. Local notifications (MVP, local-first)

- Scheduled on-device reminders per occurrence; fire offline; deterministic identifiers; bounded rolling horizon (iOS ≤64 pending-request platform cap respected — scheduling typically ≤50 — Android similarly bounded), reconciled on launch/foreground/edit/timezone change.
- Actions where the platform supports them: **Taken**, **Skipped**, **Snooze**; tapping opens the dose detail. Snooze reschedules the local notification and records a `pending → snoozed` history entry through the outbox; it is not a terminal status.
- Android channel + exact-alarm handling with graceful inexact fallback (ARCHITECTURE §8.2); contextual permission request with rationale; denied-permission banner; medication name hidden from lock-screen text unless the user enables it.
- Explicit non-promise (in-product copy where relevant): notifications are best-effort within OS limits; the Today screen is the source of truth.

**Phase 5 status:** reminders are implemented on mobile and pass automated tests; the Android tests possible in Expo Go pass; taps, reboot, app update and iOS are not yet tested on a device. They are planned 30 days ahead (at most 50 on iOS, 200 on Android), hide medication names unless the user chooses otherwise, and open the medication when tapped. There are no Taken, Skipped or Snooze actions yet.

## 5. Dose tracking (taken/skipped) (MVP)

- From Today list, notification actions, dose detail, or calendar: mark **taken** (with actual time, defaulting to now, editable), **skipped**, or correct a previous status.
- Every transition (including creation and system-derived `missed` after `grace_window_minutes`) appends an immutable `dose_status_history` row; corrections are new transitions, never edits to history.
- Ad-hoc dose logging (no schedule slot) supported.
- Offline: transitions apply locally, queue in the outbox, and sync idempotently (`client_mutation_id`, `occurrence_id`); version conflicts on dose status require explicit user resolution — never silent overwrite (ARCHITECTURE §5.2/§6.3).

## 6. Offline support (MVP)

- Full core loop without connectivity: view Today/upcoming, receive reminders, log doses, create/edit medications and schedules.
- SQLite mirror + outbox sync (ARCHITECTURE §6); visible sync state (pending/offline/conflict) without blocking the UI; conflicts surfaced for resolution.
- Reinstall/new device: server data restores the mirror after sign-in; unsynced outbox operations from a lost device are unrecoverable by design (documented in-app when a guest/offline-heavy session is detected).

## 7. History, calendar, adherence (MVP)

**Status (2026-12-21):** History (records, corrections, a month view with taken/skipped/missed counts, a medication filter) shipped in Phase 7. The extended **calendar** (planned future days) and **reports** are deferred to Phase 8, a future release; per the owner's proposed defaults they show **counts only, without an adherence percentage**. See PHASE_8_DESIGN.md. The bullets below are the original Phase 0 intent.

- **History:** chronological dose records per medication and overall, filterable by medication/status/date; shows snapshotted local date/time + timezone.
- **Calendar:** month/agenda view of scheduled and logged doses (from materialized occurrences), following the active timezone mode for future dates and snapshots for past dates.
- **Adherence reporting:** per-medication and overall taken / (taken+skipped+missed) percentages over selectable ranges (week/month/custom), computed by `domain/` (and/or SQL view) from `dose_logs`; includes counts alongside percentages so small denominators are visible. No streaks/gamification in MVP (candidate post-MVP).

## 8. Settings (MVP)

Profile (display name), home timezone, timezone mode (with explanation), locale, notification preferences (medication name on lock screen, grace window), sync status, export data, delete account, sign out, sign-in security status (including anonymous-account warning + upgrade CTA), app version/legal links.

## 9. Web (MVP / later)

- **MVP (Phase 3):** Next.js landing page on Vercel — product overview, screenshots, store links, privacy policy, contact. No sign-in required to view; no clinical data.
- **Later (Phase 4, optional):** role-gated admin dashboard (aggregate counts, account support lookups) per ARCHITECTURE §12 / SECURITY.md. It is not a user-facing dose manager; a responsive web dose app is out of scope unless separately approved.

## 10. Explicitly out of MVP

Caregiver/dependent sharing or multi-profile accounts · server push notifications · AI features (including photo/scan recognition and chat) · pharmacy integrations/refill ordering · drug-interaction or dosage checking · barcode scanning · Realtime collaboration · streaks/gamification · web dose-management app · HIPAA/BAA-claimed deployment (not claimed; see SECURITY.md).

## 11. Feature traceability

Each MVP capability above maps to roadmap phases in DEVELOPMENT_ROADMAP.md (auth+medication CRUD → Phase 1; schedules/notifications/offline → Phase 2; history/calendar/adherence + landing → Phase 3; admin/hardening/release → Phase 4). Acceptance criteria are refined per phase during implementation, against this document.
