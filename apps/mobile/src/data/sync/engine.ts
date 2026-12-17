/**
 * Sends what is waiting, then downloads what changed. Works for one account's
 * database and only while the app is open; nothing here promises a sync in the
 * background. Design: docs/PHASE_6_GATE2_DESIGN.md §6.
 */
import type { Medication, ScheduleWithSlots, UUID } from '@meditrack/types';

import { retryDelay, syncState, type SyncFacts, type SyncState } from '../../domain/sync/status';
import { applyDownload, DownloadError } from '../local/apply';
import type { LocalDatabase } from '../local/database';
import {
  attemptsOf,
  giveBack,
  noteSynced,
  pullPosition,
  readFacts,
  schedulesToReread,
  takeAnswer,
  takeStep,
  waitingMedications,
  type ServerView,
  type Ticket,
} from '../local/outbox';
import type { Context } from '../local/store';
import { ServerError, type ServerGateway } from './gateway';

/** A signed-in connection, or why there is none. */
export type Connection = { userId: UUID; gateway: ServerGateway } | 'offline' | 'auth';

export interface SyncStatus {
  state: SyncState;
  waiting: number;
  conflicts: number;
  failed: number;
  stopped: SyncFacts['stopped'];
  lastSyncAt: string | null;
}

export interface SyncEngine {
  /**
   * Asks for a sync. If one is running, another follows it. `now`: don't wait
   * for retry times, because something changed or the user asked.
   * Resolves when nothing is running any more. Never rejects.
   */
  request(o?: { now?: boolean }): Promise<void>;
  status(): Promise<SyncStatus>;
  /** Before the database is closed. Anything unanswered is looked into next time. */
  stop(): Promise<void>;
}

/** Ends a run early. */
class Stop extends Error {
  constructor(readonly why: NonNullable<SyncFacts['stopped']> | 'closed') {
    super(why);
  }
}

/** A step that keeps being refused for no known reason is shown to the user after this many tries. */
const MAX_TRIES = 8;
/** Enough for any real sequence; a fault must not turn into endless requests. */
const MAX_STEPS = 40;
const MAX_ROUNDS = 4;

export function createSyncEngine({
  db,
  connect,
  newId,
  now = () => new Date(),
  random = Math.random,
  setTimer = (work, ms) => {
    const timer = setTimeout(work, ms);
    return () => clearTimeout(timer);
  },
  onChanged = () => undefined,
  onStatus = () => undefined,
  report = () => undefined,
}: {
  db: LocalDatabase;
  /** `renew`: the last token was refused, so get a new one. */
  connect: (renew: boolean) => Promise<Connection>;
  newId: () => UUID;
  now?: () => Date;
  random?: () => number;
  /** Returns how to cancel it. */
  setTimer?: (work: () => void, ms: number) => () => void;
  /** Medicines or schedules on this phone changed because of the server. */
  onChanged?: () => void;
  onStatus?: (s: SyncStatus) => void;
  /** Event names and counts only. */
  report?: (event: string, details?: Record<string, number | string>) => void;
}): SyncEngine {
  let running: Promise<void> | null = null;
  let wanted = false;
  let urgent = false;
  let closed = false;
  let stopped: SyncFacts['stopped'] = null;
  /** Runs in a row that ended early. */
  let failures = 0;
  let cancelTimer: (() => void) | null = null;

  const context = (): Context => ({ at: now().toISOString(), newId });
  const checkOpen = () => {
    if (closed) throw new Stop('closed');
  };

  // ---- One run ------------------------------------------------------------------

  async function run(ignoreWaits: boolean): Promise<void> {
    let connection = await open(false);
    let renewed = false;
    /** Repeats a request once with a new token. Sign-in trouble says nothing about the change itself. */
    const ask = async <T>(request: (g: ServerGateway) => Promise<T>): Promise<T> => {
      checkOpen();
      try {
        const answer = await request(connection.gateway);
        checkOpen();
        return answer;
      } catch (e) {
        checkOpen();
        if (!(e instanceof ServerError) || e.kind !== 'auth' || renewed) throw e;
        renewed = true;
        connection = await open(true);
        return ask(request);
      }
    };

    let changed = false;
    try {
      for (let round = 1; ; round++) {
        const at = ignoreWaits && round === 1 ? null : now().toISOString();
        changed = (await push(ask, await waitingMedications(db, at))) || changed;
        changed = (await pull(ask)) || changed;
        // An answer or a download can free more work, such as a pause after an archive.
        const more = await waitingMedications(db, now().toISOString());
        if (more.length === 0) break;
        // Something doesn't move although nothing failed: slow down instead of asking on and on.
        if (round === MAX_ROUNDS) throw new Stop('server');
      }
      await noteSynced(db, now().toISOString());
    } finally {
      if (changed && !closed) onChanged();
    }
  }

  async function open(renew: boolean) {
    const c = await connect(renew).catch((e: unknown): Connection => {
      if (e instanceof ServerError) return 'auth';
      throw e;
    });
    checkOpen();
    if (typeof c === 'string') throw new Stop(c);
    // A session of someone else must never touch this file.
    if (c.userId !== db.ownerId) throw new Stop('auth');
    return c;
  }

  type Ask = <T>(request: (g: ServerGateway) => Promise<T>) => Promise<T>;

  async function push(ask: Ask, medications: UUID[]): Promise<boolean> {
    let changed = false;
    let troubles = 0;
    for (const id of medications) {
      for (let n = 0; n < MAX_STEPS; n++) {
        checkOpen();
        const next = await takeStep(db, id, context());
        if (!next) break;
        const { step, ticket } = next;
        const result = await attempt(ask, step.do === 'settle' ? null : step, ticket);
        if (result === 'done') {
          changed = true;
          troubles = 0;
          continue;
        }
        // One medication's trouble doesn't hold back the others, but two in a row mean the server.
        if (result === 'trouble' && ++troubles >= 2) throw new Stop('server');
        break;
      }
    }
    return changed;
  }

  type SendStep = Parameters<ServerGateway['send']>[0];

  /** One request and its answer. 'wait' = nothing more for this medication before the next download. */
  async function attempt(
    ask: Ask,
    step: SendStep | null,
    t: Ticket,
  ): Promise<'done' | 'wait' | 'trouble'> {
    let refused = false;
    try {
      let view: ServerView;
      if (step) {
        try {
          view = { record: await ask((g) => g.send(step)) };
        } catch (e) {
          if (!(e instanceof ServerError) || e.kind !== 'version') throw e;
          refused = true;
          view = await look(ask, t);
        }
      } else {
        view = await look(ask, t);
      }
      if (t.entity === 'medication') {
        const [id] = await schedulesToReread(db, t, view.record as Medication | null);
        if (id) view.schedule = await ask((g) => g.readSchedule(id));
      }
      const result = await takeAnswer(db, t, view, context());
      // Refused, yet nothing changed there: a download may explain it.
      if (refused && result === 'same') return unexplained(t, 'unknown');
      return 'done';
    } catch (e) {
      if (!(e instanceof ServerError)) throw e;
      return failed(e, t);
    }
  }

  /** Another schedule in its place isn't looked for here: the download that follows brings it. */
  const look = async (ask: Ask, t: Ticket): Promise<ServerView> => ({
    record: await ask<Medication | ScheduleWithSlots | null>((g) =>
      t.entity === 'medication' ? g.readMedication(t.id) : g.readSchedule(t.id),
    ),
  });

  /** At first the next download is given a chance; then it slows down, and in the end the user is told. */
  async function unexplained(t: Ticket, failure: 'unknown' | 'invalid'): Promise<'wait'> {
    const tries = (await attemptsOf(db, t)) + 1;
    const final = tries >= MAX_TRIES;
    if (final) report('sync_refused', { kind: failure, entity: t.entity });
    const retryAt =
      tries < 3 || final
        ? null
        : new Date(now().getTime() + retryDelay(tries - 2, random())).toISOString();
    await giveBack(db, t, failure, { arrived: false, final, retryAt, counts: true }, context());
    return 'wait';
  }

  async function failed(e: ServerError, t: Ticket): Promise<'wait' | 'trouble'> {
    const back = (
      failure: Parameters<typeof giveBack>[2],
      o: { arrived?: 'unknown' | false; final?: boolean; retryAt?: string; counts?: boolean },
    ) =>
      giveBack(
        db,
        t,
        failure,
        {
          arrived: o.arrived ?? 'unknown',
          final: o.final ?? false,
          retryAt: o.retryAt ?? null,
          counts: o.counts ?? true,
        },
        context(),
      );
    switch (e.kind) {
      case 'offline':
        await back('network', { counts: false });
        throw new Stop('offline');
      case 'auth':
        await back('auth', { arrived: false, counts: false });
        throw new Stop('auth');
      case 'inactive':
        return unexplained(t, 'invalid');
      case 'invalid':
      case 'permission':
        await back(e.kind, { arrived: false, final: true });
        report('sync_refused', { kind: e.kind, entity: t.entity });
        return 'wait';
      default: {
        const attempts = (await attemptsOf(db, t)) + 1;
        const final = e.kind === 'unknown' && attempts >= MAX_TRIES;
        const retryAt = new Date(now().getTime() + retryDelay(attempts, random())).toISOString();
        await back(e.kind === 'unknown' ? 'unknown' : 'unavailable', final ? { final } : { retryAt });
        return 'trouble';
      }
    }
  }

  async function pull(ask: Ask): Promise<boolean> {
    const since = await pullPosition(db, now().toISOString());
    let data: unknown;
    try {
      data = await ask((g) => g.pull(since));
    } catch (e) {
      if (!(e instanceof ServerError)) throw e;
      throw new Stop(e.kind === 'offline' || e.kind === 'auth' ? e.kind : 'server');
    }
    return (await applyDownload(db, data, context())).changed;
  }

  // ---- Runs, one at a time --------------------------------------------------------

  async function loop(): Promise<void> {
    while (wanted && !closed) {
      wanted = false;
      const now = urgent;
      urgent = false;
      cancelTimer?.();
      cancelTimer = null;
      await tell(true);
      try {
        await run(now);
        stopped = null;
        failures = 0;
      } catch (e) {
        if (e instanceof Stop) {
          if (e.why === 'closed') return;
          stopped = e.why;
        } else {
          // Our own mistake, a refused download or a local file in trouble. Nothing is lost by waiting.
          stopped = 'server';
          report('sync_failed', { kind: e instanceof DownloadError ? e.reason : (e as Error).name });
        }
        failures++;
      }
      await tell(false);
    }
    if (!closed) await plan();
  }

  /** Sign-in trouble isn't solved by waiting; everything else is tried again. */
  async function plan(): Promise<void> {
    if (stopped === 'auth') return;
    const { retryAt } = await readFacts(db);
    const waits = [
      ...(stopped ? [retryDelay(failures, random())] : []),
      ...(retryAt ? [Math.max(1_000, Date.parse(retryAt) - now().getTime())] : []),
    ];
    if (waits.length > 0 && !closed) {
      cancelTimer = setTimer(() => void request(), Math.min(...waits));
    }
  }

  const read = async (isRunning: boolean): Promise<SyncStatus> => {
    const { everSynced, waiting, conflicts, failed: refused, lastSyncAt, retryAt } = await readFacts(db);
    const why = stopped ?? (retryAt ? 'server' : null);
    const facts = { running: isRunning, waiting, conflicts, failed: refused, stopped: why, everSynced };
    return { state: syncState(facts), waiting, conflicts, failed: refused, stopped: why, lastSyncAt };
  };
  const tell = async (isRunning: boolean) => {
    if (!closed) onStatus(await read(isRunning));
  };

  function request({ now: urgently = false }: { now?: boolean } = {}): Promise<void> {
    if (closed) return Promise.resolve();
    wanted = true;
    urgent ||= urgently;
    // Started a moment later, so that requests made together share one run.
    running ??= Promise.resolve()
      .then(loop)
      // Only the local database can fail here, for example because it was closed.
      .catch((e: Error) => report('sync_failed', { kind: e.name }))
      .finally(() => {
        running = null;
      });
    return running;
  }

  return {
    request,
    status: () => read(running !== null),
    async stop() {
      closed = true;
      cancelTimer?.();
      await running;
    },
  };
}
