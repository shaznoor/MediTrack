import type {
  DoseAnswer,
  DoseLog,
  DoseStatusHistory,
  ISODate,
  ISODateTime,
  PlannedOccurrence,
  UUID,
} from '@meditrack/types';

import type { AnswerProblem, OpenState } from '../domain/doses';

export type DoseErrorKind =
  | 'not-ready'
  | 'unavailable'
  /** Neither recorded nor planned (any more). */
  | 'not-found'
  /** Another answer is stored than the one the user was looking at. */
  | 'conflict'
  /** The web preview keeps no doses. */
  | 'unsupported'
  | AnswerProblem;

/** User-safe copy only. Says what can't be recorded, never what to do about a dose. */
const MESSAGES: Record<DoseErrorKind, string> = {
  'not-ready': 'Your medicines haven’t been loaded on this phone yet. Connect to the internet once to load them.',
  unavailable: 'Doses aren’t available right now. Please try again later.',
  'not-found': 'This dose is no longer planned.',
  conflict: 'This dose was recorded somewhere else since you opened it.',
  unsupported: 'Doses are recorded in the phone app.',
  'not-today': 'A dose can be recorded on the day it is planned for.',
  future: 'The time taken can’t be in the future.',
  'too-early': 'The time taken can’t be more than a day before the planned time.',
  'nothing-to-take-back': 'Nothing is recorded for this dose.',
  same: 'This is already recorded.',
  invalid: 'This couldn’t be recorded. Check the time and the note.',
};

export class DoseError extends Error {
  readonly kind: DoseErrorKind;
  constructor(kind: DoseErrorKind) {
    super(MESSAGES[kind]);
    this.name = 'DoseError';
    this.kind = kind;
  }
}

/** A planned dose with what was recorded, or what the time says if nothing was. */
export interface DoseEntry extends PlannedOccurrence {
  state: 'taken' | 'skipped' | OpenState;
  /** Null if nobody ever answered. Its status is 'pending' if the answer was taken back. */
  record: DoseLog | null;
  /** Not sent yet. */
  waiting: boolean;
  /** Recorded differently on another device: the user has to decide. */
  question: boolean;
  corrected: boolean;
}

export interface DayOfDoses {
  /** Soonest first. */
  doses: DoseEntry[];
  /** Medications whose schedule can't be worked out; the others are unaffected. */
  failed: number;
}

export interface DayCounts {
  date: ISODate;
  taken: number;
  skipped: number;
  missed: number;
}

/** An answered dose, as far as reminders need it. */
export type AnsweredDose = Pick<
  PlannedOccurrence,
  'occurrenceId' | 'medicationId' | 'scheduledLocalDate' | 'scheduledLocalTime'
>;

/** One answer of a question, as the user is shown it. */
export interface ShownAnswer {
  status: DoseLog['status'];
  takenAt: ISODateTime | null;
  note: string | null;
  answeredAt: ISODateTime;
}

/** A dose recorded differently on this phone and on another device. */
export interface DoseQuestion {
  dose: DoseEntry;
  mine: ShownAnswer;
  theirs: ShownAnswer;
  /** What the decision is about: if the other device's answer changes, it is asked again. */
  serverVersion: number;
}

/** What the user says about a dose. The id and the moment are added where it is stored. */
export type NewAnswer = Pick<DoseAnswer, 'status' | 'takenAt' | 'note'>;

/** Days are planned dates, except `today`, which is the day on this phone's clock. */
export interface DoseRepository {
  /** Today's doses, and any of yesterday's that are still due. */
  today(): Promise<DayOfDoses & { trackedSince: ISODateTime }>;
  /** Taken or skipped, planned for around now. */
  answered(): Promise<AnsweredDose[]>;
  /** One planned date of the past or today, for History. */
  day(date: ISODate, medicationId?: UUID): Promise<DayOfDoses>;
  /** Only dates with something to count. Both dates included. */
  counts(from: ISODate, to: ISODate, medicationId?: UUID): Promise<DayCounts[]>;
  /** Every medication with doses, deleted ones included, under its last known name. */
  medications(): Promise<{ id: UUID; name: string }[]>;
  /** One dose with everything ever recorded for it, oldest first. */
  get(occurrenceId: UUID): Promise<{ dose: DoseEntry; history: DoseStatusHistory[] }>;
  /**
   * Records, corrects or takes back ('pending') an answer. `seen` is what the
   * user was looking at, null for no answer: if something else is stored by now,
   * nothing is changed and the error is 'conflict'.
   */
  answer(occurrenceId: UUID, seen: NewAnswer | null, answer: NewAnswer): Promise<DoseEntry>;
  /** Doses recorded differently on another device, soonest first. */
  questions(): Promise<DoseEntry[]>;
  /** Null if there is no question (any more). */
  question(occurrenceId: UUID): Promise<DoseQuestion | null>;
  /**
   * Keeps one of the two answers. 'changed' if the other device's answer isn't
   * the one shown any more: nothing is changed then.
   */
  decide(occurrenceId: UUID, keep: 'mine' | 'theirs', serverVersion: number): Promise<'done' | 'changed'>;
}

const unsupported = () => Promise.reject(new DoseError('unsupported'));
/** For the web preview, which has no database of its own to work doses out with. */
export const noDoses: DoseRepository = {
  today: unsupported,
  answered: unsupported,
  day: unsupported,
  counts: unsupported,
  medications: unsupported,
  get: unsupported,
  answer: unsupported,
  questions: unsupported,
  question: unsupported,
  decide: unsupported,
};
