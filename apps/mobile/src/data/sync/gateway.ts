/**
 * The server as the sync engine sees it: one request per step, with every
 * failure sorted into what the engine should do about it.
 * Design: docs/PHASE_6_GATE2_DESIGN.md §6.4 and §6.7.
 */
import { createClient } from '@supabase/supabase-js';

import type { Medication, ScheduleWithSlots, UUID } from '@meditrack/types';

import type { Step } from '../../domain/sync/plan';
import { currentSlots } from '../../domain/sync/records';
import {
  MEDICATION_COLUMNS,
  medicationFromRow,
  toMedicationColumns,
  type MedicationRow,
} from '../medication-repository';
import { SCHEDULE_COLUMNS, scheduleFromRow, type ScheduleRow } from '../schedule-repository';

export type SendStep = Exclude<Step, { do: 'settle' }>;

export type ServerErrorKind =
  /** No answer. It may or may not have arrived. */
  | 'offline'
  /** The server is in trouble, or not updated yet. Worth trying again later. */
  | 'server'
  | 'auth'
  /** Someone else changed the record first. */
  | 'version'
  /** The medication was archived or deleted elsewhere: download before deciding. */
  | 'inactive'
  /** Will never be accepted as it is. */
  | 'invalid'
  | 'permission'
  | 'unknown';

/** Carries no server text, which can contain what was being saved. */
export class ServerError extends Error {
  constructor(readonly kind: ServerErrorKind) {
    super(`server: ${kind}`);
    this.name = 'ServerError';
  }
}

export interface ServerGateway {
  /** Does one step and returns the record as the server now has it. */
  send(step: SendStep): Promise<Medication | ScheduleWithSlots>;
  /** Deleted records included; null if the server never had it. */
  readMedication(id: UUID): Promise<Medication | null>;
  readSchedule(id: UUID): Promise<ScheduleWithSlots | null>;
  /** The raw answer of `pull_changes`; checked where it is stored. */
  pull(since: string | null): Promise<unknown>;
}

export function classifyServerError(
  error: { code?: string; message?: string },
  status: number,
): ServerErrorKind {
  const code = error.code ?? '';
  if (status === 401 || /^PGRST30/.test(code)) return 'auth';
  if (status === 0) return 'offline';
  if (code === 'PT409' || code === '23505' || status === 409) return 'version';
  // Deadlock, lock or statement timeout: the database's way of saying "again, please".
  if (['40001', '40P01', '55P03', '57014'].includes(code)) return 'server';
  // PGRST202: the sync functions aren't there (yet, or after a rollback).
  if (code === 'PGRST202' || status >= 500 || status === 408 || status === 429) return 'server';
  if (code === '23514' && /^medication (is not active|does not exist)$/.test(error.message ?? '')) {
    return 'inactive';
  }
  if (code === '42501' || status === 403) return 'permission';
  if (/^2[23]/.test(code)) return 'invalid';
  return 'unknown';
}

const REQUEST_TIMEOUT = 15_000;

/** Whom a token signs in. Not a security check, which is the server's job; it catches our own mix-ups. */
function userOf(token: string): UUID | null {
  try {
    const part = token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/');
    return (JSON.parse(atob(part)) as { sub?: UUID }).sub ?? null;
  } catch {
    return null;
  }
}

/**
 * Talks to the server as one account only. The token is fixed here, not looked
 * up for each request: otherwise a request leaving just after an account switch
 * would save the first person's medicine under the second person's name. For
 * the same reason a token that isn't `userId`'s is refused before any request.
 */
export function createServerGateway({
  url,
  key,
  userId,
  token,
  signal,
  fetch: send = fetch,
  timeout = REQUEST_TIMEOUT,
}: {
  url: string;
  key: string;
  userId: UUID;
  token: string;
  /** Aborted when the account is closed. */
  signal: AbortSignal;
  fetch?: typeof fetch;
  timeout?: number;
}): ServerGateway {
  if (userOf(token) !== userId) throw new ServerError('auth');
  const client = createClient(url, key, {
    accessToken: async () => token,
    // The engine decides when to try again.
    db: { retry: false },
    global: {
      fetch: async (input, init) => {
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (signal.aborted) abort();
        signal.addEventListener('abort', abort);
        const timer = setTimeout(abort, timeout);
        try {
          const response = await send(input, { ...init, signal: controller.signal });
          // Read here, so that the time limit covers the whole answer.
          const body = await response.text();
          return new Response(response.status === 204 ? null : body, {
            status: response.status,
            headers: response.headers,
          });
        } finally {
          clearTimeout(timer);
          signal.removeEventListener('abort', abort);
        }
      },
    },
  });

  type Answer<T> = {
    data: T | null;
    error: { code?: string; message?: string } | null;
    status: number;
  };
  const read = <T>({ data, error, status }: Answer<T>): T | null => {
    if (error) throw new ServerError(classifyServerError(error, status));
    return data;
  };
  /** An update that matched nothing: the expected version is no longer the current one. */
  const changed = <T>(answer: Answer<T>): T => {
    const data = read(answer);
    if (!data) throw new ServerError('version');
    return data;
  };

  const updateMedication = async (id: UUID, version: number, patch: object) =>
    medicationFromRow(
      changed(
        await client
          .from('medications')
          .update({ ...patch, version: version + 1 })
          .eq('id', id)
          .eq('version', version)
          .is('deleted_at', null)
          .select(MEDICATION_COLUMNS)
          .maybeSingle<MedicationRow>(),
      ),
    );

  const sendMedication = async (step: SendStep & { entity: 'medication' }): Promise<Medication> => {
    const { record: m, expectedVersion } = step;
    const columns = { ...toMedicationColumns(m), color: m.color, icon: m.icon };
    if (expectedVersion === null) {
      const answer = await client
        .from('medications')
        .insert({ id: m.id, ...columns })
        .select(MEDICATION_COLUMNS)
        .single<MedicationRow>();
      return medicationFromRow(changed(answer));
    }
    switch (step.do) {
      case 'save':
        return updateMedication(m.id, expectedVersion, { ...columns, is_active: m.isActive });
      case 'archive':
        return updateMedication(m.id, expectedVersion, { is_active: false });
      case 'delete':
        // The server puts its own time here.
        return updateMedication(m.id, expectedVersion, { deleted_at: m.deletedAt });
    }
  };

  const sendSchedule = async (
    step: SendStep & { entity: 'schedule' },
  ): Promise<ScheduleWithSlots> => {
    const { record: s } = step;
    if (step.do === 'delete') {
      const answer = await client
        .from('medication_schedules')
        .update({ deleted_at: s.deletedAt, version: step.expectedVersion + 1 })
        .eq('id', s.id)
        .eq('version', step.expectedVersion)
        .is('deleted_at', null)
        .select(SCHEDULE_COLUMNS)
        .maybeSingle<ScheduleRow>();
      return scheduleFromRow(changed(answer));
    }
    const answer = await client.rpc('sync_medication_schedule', {
      p_id: s.id,
      p_medication_id: s.medicationId,
      p_expected_version: step.expectedVersion,
      p_frequency_type: s.frequencyType,
      p_interval_days: s.intervalDays,
      p_days_of_week: s.daysOfWeek,
      p_timezone_mode: s.timezoneMode,
      p_timezone: s.timezone,
      p_start_date: s.startDate,
      p_end_date: s.endDate,
      p_is_active: s.isActive,
      p_effective_from: step.changed.schedule,
      p_slots: currentSlots(s).map((x) => ({
        id: x.id,
        local_time: x.localTime,
        label: x.label,
        effective_from: step.changed.slots[x.id] ?? null,
      })),
    });
    return scheduleFromRow(changed(answer) as ScheduleRow);
  };

  return {
    send: (step) => (step.entity === 'medication' ? sendMedication(step) : sendSchedule(step)),
    async readMedication(id) {
      const row = read(
        await client
          .from('medications')
          .select(MEDICATION_COLUMNS)
          .eq('id', id)
          .maybeSingle<MedicationRow>(),
      );
      return row && medicationFromRow(row);
    },
    async readSchedule(id) {
      const row = read(
        await client
          .from('medication_schedules')
          .select(SCHEDULE_COLUMNS)
          .eq('id', id)
          .maybeSingle<ScheduleRow>(),
      );
      return row && scheduleFromRow(row);
    },
    pull: async (since) => read(await client.rpc('pull_changes', since ? { p_since: since } : {})),
  };
}
