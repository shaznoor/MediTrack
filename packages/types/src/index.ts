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
/** What a person recorded. 'pending' = taken back. Due and missed are calculated, never stored. */
export type DoseStatus = 'taken' | 'skipped' | 'pending';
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
 * plan_revisions — §2.5. What was planned from a moment on. The contents have the
 * server's names, because they are stored and sent as they are.
 */
export interface MedicationPlan {
  name: string;
  dosage_amount: number | null;
  dosage_unit: string | null;
  form: MedicationForm | null;
  start_date: ISODate | null;
  end_date: ISODate | null;
  is_active: boolean;
  deleted: boolean;
}
export interface SchedulePlan {
  frequency_type: FrequencyType;
  interval_days: number | null;
  days_of_week: number[] | null;
  timezone_mode: TimezoneMode;
  start_date: ISODate;
  end_date: ISODate | null;
  is_active: boolean;
  deleted: boolean;
  slots: { id: UUID; time: LocalTime; label: string | null }[];
}
interface PlanRevisionFields {
  entityId: UUID;
  medicationId: UUID;
  /** The server's version of the record; null = made on this phone and not sent yet. */
  version: number | null;
  /** 1, 2, … = in force offline before the change that was sent, which is 0. */
  part: number;
  validFrom: ISODateTime;
  /** The clock it was read from: turns `validFrom` into a date and time. */
  zone: string;
}
export type PlanRevision = PlanRevisionFields &
  (
    | { entity: 'medication'; content: MedicationPlan }
    | { entity: 'schedule'; content: SchedulePlan }
  );

/** A dose as it was planned, with the medication as it was then. Never changes once recorded. */
export interface PlannedOccurrence {
  /** Identity, together with the user (ARCHITECTURE §5.1). `scheduledAt` never is. */
  occurrenceId: UUID;
  medicationId: UUID;
  scheduleSlotId: UUID;
  scheduledLocalDate: ISODate;
  scheduledLocalTime: LocalTime;
  timezone: string;
  scheduledAt: ISODateTime;
  medicationName: string;
  dosageAmount: number | null;
  dosageUnit: string | null;
  form: MedicationForm | null;
  slotLabel: string | null;
}

/** One answer of a person. The id is made with it, so sending it twice stores it once. */
export interface DoseAnswer {
  id: UUID;
  status: DoseStatus;
  /** Only for 'taken'. */
  takenAt: ISODateTime | null;
  answeredAt: ISODateTime;
  note: string | null;
}

/** dose_logs — §2.5. */
export interface DoseLog extends PlannedOccurrence {
  userId: UUID;
  status: DoseStatus;
  takenAt: ISODateTime | null;
  answeredAt: ISODateTime;
  note: string | null;
  /** The server's; null = it hasn't confirmed any answer yet. */
  version: number | null;
}

/** dose_status_history — §2.5. One row for every version of a record. Never changes. */
export interface DoseStatusHistory {
  occurrenceId: UUID;
  /** Null = given on this phone and not sent yet. */
  version: number | null;
  answerId: UUID;
  fromStatus: DoseStatus | null;
  toStatus: DoseStatus;
  fromTakenAt: ISODateTime | null;
  toTakenAt: ISODateTime | null;
  reason: 'answer' | 'correction' | 'note' | 'conflict';
  /** For a conflict: the answers that don't stand, and whose they were. */
  notKept:
    | { by: 'server' | 'device'; status: DoseStatus; takenAt: ISODateTime | null; answeredAt: ISODateTime }[]
    | null;
  answeredAt: ISODateTime;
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
