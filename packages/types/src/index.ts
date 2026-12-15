/**
 * @meditrack/types — shared domain types.
 *
 * Mirrors docs/DATABASE_SCHEMA.md (Phase 0, approved). These are contract
 * types only: no database access, no generated Supabase types yet (schema
 * lands in a later phase). Keep in sync with DATABASE_SCHEMA.md on change.
 */

export type UUID = string;
export type ISODate = string; // YYYY-MM-DD
export type ISODateTime = string; // ISO 8601 instant
export type LocalTime = string; // HH:mm or HH:mm:ss, wall-clock

export type TimezoneMode = 'home' | 'device';
export type AppRole = 'user' | 'admin';
export type MedicationForm =
  | 'tablet'
  | 'capsule'
  | 'liquid'
  | 'inhaler'
  | 'injection'
  | 'patch'
  | 'drops'
  | 'cream'
  | 'other';
export type MedicationRoute =
  | 'oral'
  | 'sublingual'
  | 'topical'
  | 'transdermal'
  | 'inhalation'
  | 'injection'
  | 'ophthalmic'
  | 'otic'
  | 'nasal'
  | 'rectal'
  | 'vaginal'
  | 'other';

/** "Once" is a daily schedule that starts and ends on the same date. */
export type FrequencyType = 'daily' | 'weekly' | 'interval_days';
export type DoseStatus = 'pending' | 'taken' | 'skipped' | 'snoozed' | 'missed';
export type OccurrenceKind = 'scheduled' | 'adhoc';
export type DevicePlatform = 'ios' | 'android' | 'web';

export interface SyncableFields {
  version: number;
  deletedAt: string | null;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

/** profiles — docs/DATABASE_SCHEMA.md §2.1 */
export interface UserProfile extends SyncableFields {
  id: UUID;
  displayName: string | null;
  avatarUrl: string | null;
  homeTimezone: string; // IANA, e.g. "Asia/Karachi"
  timezoneMode: TimezoneMode;
  locale: string;
  showMedNameOnNotifications: boolean;
  graceWindowMinutes: number;
  appRole: AppRole;
  /** Phase 2 addition: null until onboarding preferences are saved (route gate). */
  onboardingCompletedAt: ISODateTime | null;
}

/** medications — §2.2. Null always means "not specified". Refill fields arrive with inventory. */
export interface Medication extends SyncableFields {
  id: UUID;
  userId: UUID;
  name: string;
  genericName: string | null;
  dosageAmount: number | null;
  dosageUnit: string | null;
  form: MedicationForm | null;
  route: MedicationRoute | null;
  instructions: string | null;
  color: string | null; // #RRGGBB
  icon: string | null;
  notes: string | null;
  startDate: ISODate | null;
  endDate: ISODate | null;
  /** false = archived (reversible). Deletion is `deletedAt`. */
  isActive: boolean;
}

/** medication_schedules — §2.3. One plan; its version covers its slots too. */
export interface MedicationSchedule extends SyncableFields {
  id: UUID;
  medicationId: UUID;
  userId: UUID;
  frequencyType: FrequencyType;
  intervalDays: number | null; // interval_days only
  daysOfWeek: number[] | null; // 0=Sunday..6, weekly only
  timezoneMode: TimezoneMode;
  /** Zone in effect at creation. Provenance only: never used to calculate. */
  timezone: string;
  startDate: ISODate;
  endDate: ISODate | null;
  /** false = paused. */
  isActive: boolean;
  /** Set by the database when timing changes or the schedule resumes; nothing is scheduled before it. */
  effectiveFrom: ISODateTime;
}

/** schedule_slots — §2.4. `localTime` is wall-clock "HH:mm", never a UTC instant. */
export interface ScheduleSlot extends SyncableFields {
  id: UUID;
  scheduleId: UUID;
  userId: UUID;
  localTime: LocalTime;
  label: string | null;
  sortOrder: number;
  isActive: boolean;
  effectiveFrom: ISODateTime;
}

/** A schedule with its current (not deleted) slots in time order. */
export interface ScheduleWithSlots extends MedicationSchedule {
  slots: ScheduleSlot[];
}

/**
 * dose_logs — §2.5.
 * Identity is `occurrenceId` (+ userId); `scheduledAt` is a derived instant
 * for ordering only and is NEVER identity (ARCHITECTURE §5.1).
 */
export interface DoseLog extends SyncableFields {
  id: UUID;
  userId: UUID;
  medicationId: UUID;
  scheduleSlotId: UUID | null;
  occurrenceId: UUID;
  occurrenceKind: OccurrenceKind;
  scheduledAt: ISODateTime;
  scheduledLocalDate: ISODate;
  scheduledLocalTime: LocalTime;
  timezone: string; // originating-zone snapshot, preserved forever
  status: DoseStatus;
  takenAt: ISODateTime | null;
  notes: string | null;
}

/** dose_status_history — §2.6. Immutable, append-only audit (no version/deletedAt). */
export interface DoseStatusHistory {
  id: UUID;
  userId: UUID;
  doseLogId: UUID;
  occurrenceId: UUID;
  fromStatus: DoseStatus | null;
  toStatus: DoseStatus;
  versionBefore: number | null;
  versionAfter: number;
  reason: string | null;
  clientMutationId: UUID;
  changedAt: ISODateTime; // client-reported
  createdAt: ISODateTime; // server receipt
  deviceId: string | null;
}

/** device_tokens — §2.7. Reserved for post-MVP server push. */
export interface DeviceToken extends SyncableFields {
  id: UUID;
  userId: UUID;
  expoPushToken: string;
  platform: DevicePlatform;
  deviceName: string | null;
  lastSeenAt: ISODateTime | null;
  isActive: boolean;
}

/** Theme preference (client state only — ARCHITECTURE §4). */
export type ThemePreference = 'system' | 'light' | 'dark';
