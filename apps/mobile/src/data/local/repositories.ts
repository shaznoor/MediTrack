/**
 * The medication and schedule repositories on the phone's own database. Same
 * contracts as the Supabase ones, so screens don't change. Nothing here uses
 * the network: each change is saved with a note that it still has to be sent.
 * Design: docs/PHASE_6_GATE2_DESIGN.md §2, §4.4 and §10.
 */
import type { Medication, ScheduleSlot, ScheduleWithSlots, UUID } from '@meditrack/types';
import { MAX_SLOTS, type ScheduleInput } from '@meditrack/validation';

import { formFields } from '../../domain/medication';
import { canonicalLocalTime } from '../../domain/occurrence-id';
import { matchesInput, type SlotInput } from '../../domain/schedule';
import { currentSlots, medicationRules } from '../../domain/sync/records';
import {
  MedicationError,
  type MedicationErrorKind,
  type MedicationRepository,
} from '../medication-repository';
import { ScheduleError, type ScheduleRepository } from '../schedule-repository';
import { DoseError, type DoseRepository } from '../dose-repository';
import type { LocalDatabase, Reader, Writer } from './database';
import { createDoseRepository } from './doses';
import { notePlans } from './plans';
import {
  change,
  clearEntry,
  currentSchedule,
  deletedSchedule,
  findMedications,
  findSchedules,
  fitSchedules,
  getMedication,
  getSchedule,
  pauseSchedule,
  save,
  type Context,
  type KeptMedication,
  type KeptSchedule,
} from './store';

export interface LocalRepositories {
  medications: MedicationRepository;
  schedules: ScheduleRepository;
  doses: DoseRepository;
}

/** For screens: only the slots in use, in time order, as the contract says. */
const forScreen = (s: KeptSchedule): ScheduleWithSlots => ({
  ...s.local,
  slots: currentSlots(s.local).sort((a, b) => a.localTime.localeCompare(b.localTime)),
});

export function createLocalRepositories({
  db,
  now = () => new Date(),
  newId,
  zone,
  onSaved = () => undefined,
  onError = () => undefined,
}: {
  db: LocalDatabase;
  now?: () => Date;
  newId: () => UUID;
  /** The timezone this phone is in; asked of the phone if left out. */
  zone?: () => string;
  /** After a change is safely stored: the moment to ask for a sync. */
  onSaved?: () => void;
  onError?: (kind: MedicationErrorKind, op: string) => void;
}): LocalRepositories {
  type Failure = typeof MedicationError | typeof ScheduleError | typeof DoseError;

  /** Nothing is read or changed before the first download: an empty list would look like "no medicines". */
  const ready = async (r: Reader, E: Failure) => {
    const meta = await r.get<{ initial_sync_at: string | null }>('SELECT initial_sync_at FROM meta');
    if (!meta?.initial_sync_at) throw new E('not-ready');
  };
  const guard = async <T>(op: string, E: Failure, work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (e) {
      if (e instanceof E) throw e;
      // Database messages can contain what was being saved, so only the kind goes further.
      onError('unavailable', op);
      throw new E('unavailable');
    }
  };
  const read = <T>(op: string, E: Failure, job: (r: Reader) => Promise<T>) =>
    guard(op, E, () =>
      db.read(async (r) => {
        await ready(r, E);
        return job(r);
      }),
    );
  const write = async <T>(
    op: string,
    E: Failure,
    job: (w: Writer, ctx: Context) => Promise<T>,
    { changes = true } = {},
  ) => {
    const result = await guard(op, E, () =>
      db.write(async (w) => {
        await ready(w, E);
        const ctx: Context = { at: now().toISOString(), newId, zone: zone?.() };
        const value = await job(w, ctx);
        // Whatever was changed, its plan is saved with it, or neither is.
        if (changes) await notePlans(w, ctx);
        return value;
      }),
    );
    if (changes) onSaved();
    return result;
  };

  // ---- Medications --------------------------------------------------------------
  const M = MedicationError;
  const existing = async (r: Reader, id: UUID): Promise<KeptMedication> => {
    const m = await getMedication(r, id);
    if (!m || m.local.deletedAt) throw new M('not-found');
    return m;
  };
  /** The record with the number the screen must send back. */
  const current = async (r: Reader, id: UUID) => (await existing(r, id)).local;
  const sync = (at: string) => ({ version: 1, deletedAt: null, createdAt: at, updatedAt: at });

  const medications: MedicationRepository = {
    list: () =>
      read('list', M, async (r) =>
        (await findMedications(r, 'r.deleted_at IS NULL ORDER BY r.name')).map((m) => m.local),
      ),
    get: (id) => read('get', M, (r) => current(r, id)),
    create: (id, input) =>
      write('create', M, async (w, ctx) => {
        const local: Medication = {
          ...formFields(input),
          id,
          userId: db.ownerId,
          color: null,
          icon: null,
          isActive: true,
          ...sync(ctx.at),
        };
        const old = await getMedication(w, id);
        if (old) {
          // Save pressed twice. Anything else is for the user to look at.
          if (old.local.deletedAt) throw new M('not-found');
          if (medicationRules.same(old.local, local)) return old.local;
          throw new M('conflict', old.local);
        }
        await save(w, ctx, { entity: 'medication', local, base: null, entry: null, revision: 1 });
        return current(w, id);
      }),
    update: (id, expected, input) =>
      write('update', M, async (w, ctx) => {
        const m = await existing(w, id);
        const local = { ...m.local, ...formFields(input) };
        if (medicationRules.sameDetails(m.local, local)) return m.local;
        if (m.revision !== expected) throw new M('conflict', m.local);
        await change(w, ctx, m, local);
        return current(w, id);
      }),
    setActive: (id, expected, active) =>
      write(active ? 'restore' : 'archive', M, async (w, ctx) => {
        const m = await existing(w, id);
        if (m.local.isActive === active) return m.local;
        if (m.revision !== expected) throw new M('conflict', m.local);
        if (!active) await pauseSchedule(w, ctx, id);
        await change(w, ctx, m, { isActive: active });
        return current(w, id);
      }),
    remove: (id, expected) =>
      write('delete', M, async (w, ctx) => {
        const m = await getMedication(w, id);
        if (!m || m.local.deletedAt) return;
        if (m.revision !== expected) throw new M('conflict', m.local);
        const local = { ...m.local, deletedAt: ctx.at };
        await fitSchedules(w, ctx, local);
        if (m.entry?.state === 'conflict') {
          // The question was about an edit that is gone now. If the server has moved on, it is asked anew.
          const { everSent } = m.entry;
          await clearEntry(w, m);
          m.entry = { state: 'pending', sent: null, everSent };
        }
        await change(w, ctx, m, local);
      }),
  };

  // ---- Schedules ----------------------------------------------------------------
  const S = ScheduleError;
  const found = async (r: Reader, id: UUID): Promise<KeptSchedule> => {
    const s = await getSchedule(r, id);
    if (!s || s.local.deletedAt) throw new S('not-found');
    return s;
  };
  const result = async (r: Reader, id: UUID) => forScreen(await found(r, id));

  const schedules: ScheduleRepository = {
    getForMedication: (medicationId) =>
      read('get', S, async (r) => {
        const s = await currentSchedule(r, medicationId);
        return s && forScreen(s);
      }),
    listActive: () =>
      read('list_active', S, async (r) => {
        const where = 'r.is_active = 1 AND r.deleted_at IS NULL';
        const list = await findSchedules(r, where);
        const byId = new Map(
          (await findMedications(r, where)).map(({ local: m }) => [m.id, m] as const),
        );
        return list.flatMap((s) => {
          const m = byId.get(s.local.medicationId);
          return m ? [{ schedule: forScreen(s), medication: m }] : [];
        });
      }),
    save: ({ id, medicationId, expectedVersion, input, slots, timezone }) =>
      write('save', S, async (w, ctx) => {
        const m = await getMedication(w, medicationId);
        if (!m || m.local.deletedAt || !areValid(slots)) throw new S('invalid');
        const s = await currentSchedule(w, medicationId);
        if (expectedVersion === null ? s : s?.revision !== expectedVersion || s.local.id !== id) {
          if (!s) throw new S('not-found');
          if (matchesInput(forScreen(s), input)) return forScreen(s);
          throw new S('conflict', forScreen(s));
        }
        if (!s) {
          if (!m.local.isActive) throw new S('invalid');
          const local: ScheduleWithSlots = {
            ...pattern(input),
            id,
            medicationId,
            userId: db.ownerId,
            timezone,
            isActive: true,
            effectiveFrom: ctx.at,
            ...sync(ctx.at),
            slots: slots.map((x, i) => newSlot(x, i, id, db.ownerId, ctx.at)),
          };
          await save(w, ctx, { entity: 'schedule', local, base: null, entry: null, revision: 1 });
          return result(w, id);
        }
        const edited = edit(s.local, input, slots, ctx.at);
        if (!edited) throw new S('invalid');
        if (edited !== s.local) await change(w, ctx, s, edited);
        return result(w, id);
      }),
    setActive: ({ id, version }, active) =>
      write(active ? 'resume' : 'pause', S, async (w, ctx) => {
        const s = await found(w, id);
        if (s.local.isActive === active) return forScreen(s);
        if (s.revision !== version) throw new S('conflict', forScreen(s));
        if (active && !(await getMedication(w, s.local.medicationId))?.local.isActive) {
          throw new S('invalid');
        }
        // The paused time is not filled in afterwards.
        await change(w, ctx, s, active ? { isActive: true, effectiveFrom: ctx.at } : { isActive: false });
        return result(w, id);
      }),
    remove: ({ id, version }) =>
      write('delete', S, async (w, ctx) => {
        const s = await getSchedule(w, id);
        if (!s || s.local.deletedAt) return;
        if (s.revision !== version) throw new S('conflict', forScreen(s));
        await change(w, ctx, s, deletedSchedule(s.local, ctx.at));
      }),
  };

  const doses = createDoseRepository((op, job, o) => write(`dose_${op}`, DoseError, job, o), db.ownerId);
  return { medications, schedules, doses };
}

const pattern = (i: Omit<ScheduleInput, 'slots'>) => ({
  frequencyType: i.frequencyType,
  intervalDays: i.intervalDays,
  daysOfWeek: i.daysOfWeek,
  timezoneMode: i.timezoneMode,
  startDate: i.startDate,
  endDate: i.endDate,
});

/** The server refuses anything else, long after the user has left the form. */
function areValid(slots: SlotInput[]): boolean {
  const unique = (values: string[]) => new Set(values).size === slots.length;
  return (
    slots.length >= 1 &&
    slots.length <= MAX_SLOTS &&
    unique(slots.map((x) => x.id)) &&
    unique(slots.map((x) => canonicalLocalTime(x.localTime)))
  );
}

const newSlot = (
  x: SlotInput,
  sortOrder: number,
  scheduleId: UUID,
  userId: UUID,
  at: string,
): ScheduleSlot => ({
  id: x.id,
  scheduleId,
  userId,
  localTime: canonicalLocalTime(x.localTime),
  label: x.label,
  sortOrder,
  isActive: true,
  effectiveFrom: at,
  version: 1,
  deletedAt: null,
  createdAt: at,
  updatedAt: at,
});

/**
 * The schedule after an edit, following the database's own rules for when a
 * change counts from (Phase 4): the whole schedule if its pattern changed, or
 * one time if that moved. Returns the same object if nothing changed, and null
 * if a slot id was used before and can't come back.
 */
function edit(
  s: ScheduleWithSlots,
  input: ScheduleInput,
  slots: SlotInput[],
  at: string,
): ScheduleWithSlots | null {
  const old = new Map(s.slots.map((x) => [x.id, x]));
  const kept: ScheduleSlot[] = [];
  let changed = false;
  for (const [i, x] of slots.entries()) {
    const before = old.get(x.id);
    if (before?.deletedAt) return null;
    if (!before) {
      kept.push(newSlot(x, i, s.id, s.userId, at));
      changed = true;
      continue;
    }
    old.delete(x.id);
    const localTime = canonicalLocalTime(x.localTime);
    const moved = localTime !== before.localTime;
    const same = !moved && x.label === before.label && i === before.sortOrder;
    changed ||= !same;
    kept.push(
      same
        ? before
        : { ...before, localTime, label: x.label, sortOrder: i, updatedAt: at, effectiveFrom: moved ? at : before.effectiveFrom },
    );
  }
  const removed = [...old.values()].map((x) => (x.deletedAt ? x : { ...x, deletedAt: at }));
  changed ||= removed.some((x) => x.deletedAt === at);

  const next = pattern(input);
  const retimed = JSON.stringify(pattern(s)) !== JSON.stringify(next);
  if (!changed && !retimed) return s;
  return {
    ...s,
    ...next,
    effectiveFrom: retimed ? at : s.effectiveFrom,
    slots: [...kept, ...removed],
  };
}
