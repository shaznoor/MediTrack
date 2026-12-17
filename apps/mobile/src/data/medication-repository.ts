import type { SupabaseClient } from '@supabase/supabase-js';

import type { Medication, UUID } from '@meditrack/types';
import type { MedicationInput } from '@meditrack/validation';

export type MedicationErrorKind =
  | 'network'
  | 'auth'
  | 'permission'
  | 'invalid'
  | 'not-found'
  | 'conflict'
  | 'unavailable'
  /** Nothing has been downloaded to this phone yet. Not the same as having no medicines. */
  | 'not-ready'
  | 'unknown';

/** User-safe copy only: database messages can contain row contents, so they are never surfaced. */
const MESSAGES: Record<MedicationErrorKind, string> = {
  network: 'This needs an internet connection. Check your connection and try again.',
  auth: 'Your session has expired. Please sign in again.',
  permission: 'You don’t have access to this medication.',
  invalid: 'Some details couldn’t be saved. Check the form and try again.',
  'not-found': 'This medication no longer exists.',
  conflict: 'This medication was changed somewhere else since you opened it.',
  'not-ready': 'Your medicines haven’t been loaded on this phone yet. Connect to the internet once to load them.',
  unavailable: 'Medications aren’t available right now. Please try again later.',
  unknown: 'Something went wrong. Please try again.',
};

export class MedicationError extends Error {
  readonly kind: MedicationErrorKind;
  /** For 'conflict': the version currently on the server. */
  readonly current: Medication | null;
  constructor(kind: MedicationErrorKind, current: Medication | null = null) {
    super(MESSAGES[kind]);
    this.name = 'MedicationError';
    this.kind = kind;
    this.current = current;
  }
}

/**
 * Storage-agnostic contract. Screens and hooks depend on this, so the later
 * offline phase can supply a local implementation without touching them.
 */
export interface MedicationRepository {
  list(): Promise<Medication[]>;
  get(id: UUID): Promise<Medication>;
  /**
   * `id` is chosen by the caller so that retrying a lost request cannot create a
   * duplicate. Fails with 'conflict' if it was saved earlier and changed since.
   */
  create(id: UUID, input: MedicationInput): Promise<Medication>;
  update(id: UUID, expectedVersion: number, input: MedicationInput): Promise<Medication>;
  /** Archive (false) or restore (true). */
  setActive(id: UUID, expectedVersion: number, active: boolean): Promise<Medication>;
  /** Soft delete. */
  remove(id: UUID, expectedVersion: number): Promise<void>;
}

export const MEDICATION_COLUMNS =
  'id, user_id, name, generic_name, dosage_amount, dosage_unit, form, route, instructions, color, icon, notes, start_date, end_date, is_active, version, deleted_at, created_at, updated_at';

/** A row as the API returns it. */
export interface MedicationRow {
  id: string;
  user_id: string;
  name: string;
  generic_name: string | null;
  dosage_amount: number | null;
  dosage_unit: string | null;
  form: Medication['form'];
  route: Medication['route'];
  instructions: string | null;
  color: string | null;
  icon: string | null;
  notes: string | null;
  start_date: string | null;
  end_date: string | null;
  is_active: boolean;
  version: number;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export const medicationFromRow = (r: MedicationRow): Medication => ({
  id: r.id,
  userId: r.user_id,
  name: r.name,
  genericName: r.generic_name,
  dosageAmount: r.dosage_amount,
  dosageUnit: r.dosage_unit,
  form: r.form,
  route: r.route,
  instructions: r.instructions,
  color: r.color,
  icon: r.icon,
  notes: r.notes,
  startDate: r.start_date,
  endDate: r.end_date,
  isActive: r.is_active,
  version: r.version,
  deletedAt: r.deleted_at,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

export const toMedicationColumns = (i: MedicationInput) => ({
  name: i.name,
  generic_name: i.genericName,
  dosage_amount: i.dosageAmount,
  dosage_unit: i.dosageUnit,
  form: i.form,
  route: i.route,
  instructions: i.instructions,
  notes: i.notes,
  start_date: i.startDate,
  end_date: i.endDate,
});

const matches = (m: Medication, input: MedicationInput) =>
  (Object.keys(input) as (keyof MedicationInput)[]).every((k) => m[k] === input[k]);

export function classifyError(
  error: { code?: string; message?: string },
  status: number,
): MedicationErrorKind {
  const code = error.code ?? '';
  if (status === 401 || /^PGRST30/.test(code)) return 'auth';
  if (status === 0 || /network request failed|failed to fetch|fetch failed/i.test(error.message ?? '')) {
    return 'network';
  }
  if (code === '42501' || status === 403) return 'permission';
  if (/^2[23]/.test(code)) return 'invalid';
  if (['42P01', 'PGRST204', 'PGRST205'].includes(code) || status >= 500) return 'unavailable';
  return 'unknown';
}

export function createSupabaseMedicationRepository(
  getClient: () => SupabaseClient | null,
  onError: (kind: MedicationErrorKind, op: string) => void = () => undefined,
): MedicationRepository {
  const table = () => {
    const client = getClient();
    if (!client) throw new MedicationError('unavailable');
    return client.from('medications');
  };
  const fail = (op: string, error: { code?: string; message?: string }, status: number): never => {
    const kind = classifyError(error, status);
    onError(kind, op);
    throw new MedicationError(kind);
  };

  const find = async (id: UUID): Promise<Medication | null> => {
    const { data, error, status } = await table()
      .select(MEDICATION_COLUMNS)
      .eq('id', id)
      .is('deleted_at', null)
      .maybeSingle<MedicationRow>();
    if (error) return fail('get', error, status);
    return data ? medicationFromRow(data) : null;
  };

  /**
   * Version-checked write (ARCHITECTURE §5.2): matches only the version the
   * user was looking at. `applied` recognises our own earlier write whose
   * response was lost, so a retry is not reported as a conflict.
   */
  const write = async (
    op: string,
    id: UUID,
    expectedVersion: number,
    patch: Record<string, unknown>,
    applied: (m: Medication) => boolean,
  ): Promise<Medication> => {
    const { data, error, status } = await table()
      .update({ ...patch, version: expectedVersion + 1 })
      .eq('id', id)
      .eq('version', expectedVersion)
      .is('deleted_at', null)
      .select(MEDICATION_COLUMNS)
      .maybeSingle<MedicationRow>();
    if (error) return fail(op, error, status);
    if (data) return medicationFromRow(data);
    const current = await find(id);
    if (!current) throw new MedicationError('not-found');
    if (applied(current)) return current;
    throw new MedicationError('conflict', current);
  };

  const update: MedicationRepository['update'] = (id, version, input) =>
    write('update', id, version, toMedicationColumns(input), (m) => matches(m, input));

  return {
    async list() {
      const { data, error, status } = await table()
        .select(MEDICATION_COLUMNS)
        .is('deleted_at', null)
        .order('name')
        .returns<MedicationRow[]>();
      if (error) return fail('list', error, status);
      return (data ?? []).map(medicationFromRow);
    },
    async get(id) {
      const found = await find(id);
      if (!found) throw new MedicationError('not-found');
      return found;
    },
    async create(id, input) {
      const { data, error, status } = await table()
        .insert({ id, ...toMedicationColumns(input) })
        .select(MEDICATION_COLUMNS)
        .single<MedicationRow>();
      if (error?.code === '23505') {
        // An earlier attempt did reach the server. Only a row still at version 1
        // is certainly untouched since, so only that one may be updated; any later
        // version may hold someone else's edit and is left for the user to decide.
        const existing = await find(id);
        if (!existing) throw new MedicationError('not-found');
        if (matches(existing, input)) return existing;
        if (existing.version !== 1) throw new MedicationError('conflict', existing);
        return update(id, 1, input);
      }
      if (error) return fail('create', error, status);
      return medicationFromRow(data as MedicationRow);
    },
    update,
    setActive: (id, version, active) =>
      write(
        active ? 'restore' : 'archive',
        id,
        version,
        { is_active: active },
        (m) => m.isActive === active,
      ),
    async remove(id, version) {
      // No returned row: select policy still allows it, but nothing is needed back.
      const { error, status, count } = await table()
        .update(
          { deleted_at: new Date().toISOString(), version: version + 1 },
          { count: 'exact' },
        )
        .eq('id', id)
        .eq('version', version)
        .is('deleted_at', null);
      if (error) return fail('delete', error, status);
      if (count === 0) {
        const current = await find(id);
        if (current) throw new MedicationError('conflict', current);
      }
    },
  };
}
