import type { SupabaseClient } from '@supabase/supabase-js';

import type { ScheduleSlot, ScheduleWithSlots, UUID } from '@meditrack/types';
import type { ScheduleInput } from '@meditrack/validation';

import { canonicalLocalTime } from '../domain/occurrence-id';
import { matchesInput, type SlotInput } from '../domain/schedule';
import type { ReminderSource } from '../domain/reminder-plan';
import { classifyError, type MedicationErrorKind } from './medication-repository';

/** User-safe copy only: database messages are never surfaced. */
const MESSAGES: Record<MedicationErrorKind, string> = {
  network: 'This needs an internet connection. Check your connection and try again.',
  auth: 'Your session has expired. Please sign in again.',
  permission: 'You don’t have access to this schedule.',
  invalid: 'This schedule couldn’t be saved. Check that the medication isn’t archived, then check the form.',
  'not-found': 'This schedule no longer exists. Go back to add a new one.',
  conflict: 'This schedule was changed somewhere else since you opened it.',
  'not-ready': 'Your medicines haven’t been loaded on this phone yet. Connect to the internet once to load them.',
  unavailable: 'Schedules aren’t available right now. Please try again later.',
  unknown: 'Something went wrong. Please try again.',
};

export class ScheduleError extends Error {
  readonly kind: MedicationErrorKind;
  /** For 'conflict': what is stored now. */
  readonly current: ScheduleWithSlots | null;
  constructor(kind: MedicationErrorKind, current: ScheduleWithSlots | null = null) {
    super(MESSAGES[kind]);
    this.name = 'ScheduleError';
    this.kind = kind;
    this.current = current;
  }
}

export interface SaveSchedule {
  /** Chosen by the caller, so a retried create can't add a second schedule. */
  id: UUID;
  medicationId: UUID;
  /** null = create; otherwise the version the user was editing. */
  expectedVersion: number | null;
  input: ScheduleInput;
  /** Every time the schedule should have afterwards, from `assignSlots`. */
  slots: SlotInput[];
  /** Zone in effect now; stored once, at creation. */
  timezone: string;
}

/**
 * Storage-agnostic contract: the offline phase can supply a local version.
 * Occurrences are calculated in `domain/schedule.ts`, never fetched.
 */
export interface ScheduleRepository {
  /** The medication's current schedule (active or paused), or null. */
  getForMedication(medicationId: UUID): Promise<ScheduleWithSlots | null>;
  /** Every active schedule with the parts of its medication that reminders need. Complete, or an error. */
  listActive(): Promise<ReminderSource[]>;
  /** Saves the schedule and adds, changes and removes its times in one step. */
  save(request: SaveSchedule): Promise<ScheduleWithSlots>;
  /** Pause (false) or resume (true). */
  setActive(schedule: ScheduleWithSlots, active: boolean): Promise<ScheduleWithSlots>;
  /** Soft delete. */
  remove(schedule: ScheduleWithSlots): Promise<void>;
}

const SYNC = 'version, deleted_at, created_at, updated_at';
export const SCHEDULE_COLUMNS =
  'id, medication_id, user_id, frequency_type, interval_days, days_of_week, timezone_mode, timezone, start_date, end_date, is_active, effective_from, ' +
  `${SYNC}, slots:schedule_slots(id, schedule_id, user_id, local_time, label, sort_order, is_active, effective_from, ${SYNC})`;

interface SyncRow {
  id: string;
  user_id: string;
  is_active: boolean;
  effective_from: string;
  version: number;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}
export interface SlotRow extends SyncRow {
  schedule_id: string;
  local_time: string;
  label: string | null;
  sort_order: number;
}
/** A schedule with its slots, as the API returns it. */
export interface ScheduleRow extends SyncRow {
  medication_id: string;
  frequency_type: ScheduleWithSlots['frequencyType'];
  interval_days: number | null;
  days_of_week: number[] | null;
  timezone_mode: ScheduleWithSlots['timezoneMode'];
  timezone: string;
  start_date: string;
  end_date: string | null;
  slots: SlotRow[];
}

interface ActiveRow extends ScheduleRow {
  medication: {
    id: string;
    name: string;
    start_date: string | null;
    end_date: string | null;
    is_active: boolean;
    deleted_at: string | null;
  };
}

const syncFields = (r: SyncRow) => ({
  id: r.id,
  userId: r.user_id,
  isActive: r.is_active,
  effectiveFrom: r.effective_from,
  version: r.version,
  deletedAt: r.deleted_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export const scheduleFromRow = (r: ScheduleRow): ScheduleWithSlots => ({
  ...syncFields(r),
  medicationId: r.medication_id,
  frequencyType: r.frequency_type,
  intervalDays: r.interval_days,
  daysOfWeek: r.days_of_week,
  timezoneMode: r.timezone_mode,
  timezone: r.timezone,
  startDate: r.start_date,
  endDate: r.end_date,
  slots: r.slots
    .map(
      (s): ScheduleSlot => ({
        ...syncFields(s),
        scheduleId: s.schedule_id,
        localTime: canonicalLocalTime(s.local_time),
        label: s.label,
        sortOrder: s.sort_order,
      }),
    )
    .sort((a, b) => a.localTime.localeCompare(b.localTime)),
});

/** PT409: our own database checks (version, one schedule). 23505: lost a race to create. */
const isConflict = (code?: string) => code === 'PT409' || code === '23505';

export function createSupabaseScheduleRepository(
  getClient: () => SupabaseClient | null,
  onError: (kind: MedicationErrorKind, op: string) => void = () => undefined,
): ScheduleRepository {
  const client = () => {
    const c = getClient();
    if (!c) throw new ScheduleError('unavailable');
    return c;
  };
  const fail = (op: string, error: { code?: string; message?: string }, status: number): never => {
    const kind = classifyError(error, status);
    onError(kind, op);
    throw new ScheduleError(kind);
  };

  const find = async (medicationId: UUID): Promise<ScheduleWithSlots | null> => {
    const { data, error, status } = await client()
      .from('medication_schedules')
      .select(SCHEDULE_COLUMNS)
      .eq('medication_id', medicationId)
      .is('deleted_at', null)
      .is('slots.deleted_at', null)
      .order('is_active', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle<ScheduleRow>();
    if (error) return fail('get', error, status);
    return data ? scheduleFromRow(data) : null;
  };

  /**
   * A write that matched nothing. Our own earlier write whose reply was lost is
   * recognised by `applied`; anything else is left for the user to decide.
   */
  const explain = async (
    medicationId: UUID,
    applied: (s: ScheduleWithSlots) => boolean,
  ): Promise<ScheduleWithSlots> => {
    const current = await find(medicationId);
    if (!current) throw new ScheduleError('not-found');
    if (applied(current)) return current;
    throw new ScheduleError('conflict', current);
  };

  return {
    getForMedication: find,
    async listActive() {
      const rows: ActiveRow[] = [];
      let total = 0;
      // The server cuts long lists short without an error, so ask how many there are and read on.
      // Ids never change, so paging by them can't skip or repeat a schedule.
      do {
        const query = client()
          .from('medication_schedules')
          .select(
            `${SCHEDULE_COLUMNS}, medication:medications!inner(id, name, start_date, end_date, is_active, deleted_at)`,
            rows.length === 0 ? { count: 'exact' } : {},
          )
          .eq('is_active', true)
          .is('deleted_at', null)
          .is('slots.deleted_at', null)
          .eq('medication.is_active', true)
          .is('medication.deleted_at', null)
          .order('id');
        const last = rows[rows.length - 1];
        const { data, error, status, count } = await (
          last ? query.gt('id', last.id) : query
        ).returns<ActiveRow[]>();
        if (error) return fail('list_active', error, status);
        if (!last) total = count ?? Infinity;
        // Part of the list would cancel the other schedules' reminders, so it counts as a failure.
        if (data.length === 0 && rows.length < total) return fail('list_active', {}, status);
        rows.push(...data);
      } while (rows.length < total);
      return rows.map((r) => ({
        schedule: scheduleFromRow(r),
        medication: {
          id: r.medication.id,
          name: r.medication.name,
          startDate: r.medication.start_date,
          endDate: r.medication.end_date,
          isActive: r.medication.is_active,
          deletedAt: r.medication.deleted_at,
        },
      }));
    },
    async save({ id, medicationId, expectedVersion, input, slots, timezone }) {
      const { data, error, status } = await client().rpc('save_medication_schedule', {
        p_id: id,
        p_medication_id: medicationId,
        p_expected_version: expectedVersion,
        p_frequency_type: input.frequencyType,
        p_interval_days: input.intervalDays,
        p_days_of_week: input.daysOfWeek,
        p_timezone_mode: input.timezoneMode,
        p_timezone: timezone,
        p_start_date: input.startDate,
        p_end_date: input.endDate,
        p_slots: slots.map((s) => ({ id: s.id, local_time: s.localTime, label: s.label })),
      });
      if (isConflict(error?.code)) return explain(medicationId, (s) => matchesInput(s, input));
      if (error) return fail('save', error, status);
      return scheduleFromRow(data as ScheduleRow);
    },
    async setActive(schedule, active) {
      const { data, error, status } = await client()
        .from('medication_schedules')
        .update({ is_active: active, version: schedule.version + 1 })
        .eq('id', schedule.id)
        .eq('version', schedule.version)
        .is('deleted_at', null)
        .is('slots.deleted_at', null)
        .select(SCHEDULE_COLUMNS)
        .maybeSingle<ScheduleRow>();
      if (data) return scheduleFromRow(data);
      if (error && !isConflict(error.code)) return fail(active ? 'resume' : 'pause', error, status);
      return explain(
        schedule.medicationId,
        (s) => s.id === schedule.id && s.isActive === active && s.version === schedule.version + 1,
      );
    },
    async remove(schedule) {
      const { error, status, count } = await client()
        .from('medication_schedules')
        .update(
          { deleted_at: new Date().toISOString(), version: schedule.version + 1 },
          { count: 'exact' },
        )
        .eq('id', schedule.id)
        .eq('version', schedule.version)
        .is('deleted_at', null);
      if (error) return fail('delete', error, status);
      if (count === 0) {
        const current = await find(schedule.medicationId);
        if (current) throw new ScheduleError('conflict', current);
      }
    },
  };
}
