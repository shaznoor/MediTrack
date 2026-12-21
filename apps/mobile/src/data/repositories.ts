/**
 * Where screens and reminders get medicines from: the phone's own database. The
 * web preview has none and asks Supabase directly.
 */
import type { UUID } from '@meditrack/types';

import { logger } from '../lib/logger';
import { getSupabaseClient } from '../lib/supabase';
import { accounts, openData } from './account';
import { DoseError, noDoses, type DoseRepository } from './dose-repository';
import type { LocalRepositories } from './local/repositories';
import {
  createSupabaseMedicationRepository,
  MedicationError,
  type MedicationRepository,
} from './medication-repository';
import {
  createSupabaseScheduleRepository,
  ScheduleError,
  type ScheduleRepository,
} from './schedule-repository';

const remote: LocalRepositories = {
  medications: createSupabaseMedicationRepository(getSupabaseClient, (kind, op) =>
    logger.warn('medication_error', { op, kind }),
  ),
  schedules: createSupabaseScheduleRepository(getSupabaseClient, (kind, op) =>
    logger.warn('schedule_error', { op, kind }),
  ),
  doses: noDoses,
};

/** False in the web preview, which keeps no doses. */
export const recordsDoses = accounts !== null;

type Failure = typeof MedicationError | typeof ScheduleError | typeof DoseError;

async function run<T>(
  userId: UUID | undefined,
  E: Failure,
  job: (r: LocalRepositories) => Promise<T>,
): Promise<T> {
  if (!accounts) return job(remote);
  // A start or an account switch may still be opening the file.
  await accounts.settled();
  const data = openData();
  // Never another account's data, even if a screen is slow to notice the switch.
  if (!data || data.userId !== userId) throw new E('unavailable');
  try {
    return await job(data);
  } catch (e) {
    if (!(e instanceof E) || e.kind !== 'not-ready') throw e;
    // First use on this phone: the download that is running, or a new one, decides.
    await data.engine.request();
    return job(data);
  }
}

export function medicationsOf(userId: UUID | undefined): MedicationRepository {
  const ask = <T>(job: (r: MedicationRepository) => Promise<T>) =>
    run(userId, MedicationError, (r) => job(r.medications));
  return {
    list: () => ask((r) => r.list()),
    get: (id) => ask((r) => r.get(id)),
    create: (id, input) => ask((r) => r.create(id, input)),
    update: (id, version, input) => ask((r) => r.update(id, version, input)),
    setActive: (id, version, active) => ask((r) => r.setActive(id, version, active)),
    remove: (id, version) => ask((r) => r.remove(id, version)),
  };
}

export function schedulesOf(userId: UUID | undefined): ScheduleRepository {
  const ask = <T>(job: (r: ScheduleRepository) => Promise<T>) =>
    run(userId, ScheduleError, (r) => job(r.schedules));
  return {
    getForMedication: (id) => ask((r) => r.getForMedication(id)),
    listActive: () => ask((r) => r.listActive()),
    save: (request) => ask((r) => r.save(request)),
    setActive: (schedule, active) => ask((r) => r.setActive(schedule, active)),
    remove: (schedule) => ask((r) => r.remove(schedule)),
  };
}

export function dosesOf(userId: UUID | undefined): DoseRepository {
  const ask = <T>(job: (r: DoseRepository) => Promise<T>) => run(userId, DoseError, (r) => job(r.doses));
  return {
    today: () => ask((r) => r.today()),
    answered: () => ask((r) => r.answered()),
    day: (date, medicationId) => ask((r) => r.day(date, medicationId)),
    counts: (from, to, medicationId) => ask((r) => r.counts(from, to, medicationId)),
    medications: () => ask((r) => r.medications()),
    get: (id) => ask((r) => r.get(id)),
    answer: (id, seen, answer) => ask((r) => r.answer(id, seen, answer)),
    questions: () => ask((r) => r.questions()),
    question: (id) => ask((r) => r.question(id)),
    decide: (id, keep, serverVersion) => ask((r) => r.decide(id, keep, serverVersion)),
  };
}

const LONGEST_REFRESH = 10_000;

/** For pulling down a list. Ends after a while even if the network doesn't: the sync goes on by itself. */
export const syncNow = (): Promise<unknown> =>
  Promise.race([
    openData()?.engine.request({ now: true }),
    new Promise((done) => setTimeout(done, LONGEST_REFRESH)),
  ]);
