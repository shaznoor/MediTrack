/**
 * The sync engine's side of doses and plan history: what to send, what an
 * answer means, and storing downloads. Every function is one transaction.
 * Design: docs/PHASE_7_DESIGN.md §4 and §5.
 */
import type { DoseAnswer, DoseStatus, DoseStatusHistory, ISODateTime, UUID } from '@meditrack/types';

import { decideDose, judgeDose, sameAnswer, type Answered } from '../../domain/doses';
import { retryDelay } from '../../domain/sync/status';
import type { LocalDatabase, Reader, Writer } from './database';
import { rewindDue, rewindForPlans } from './unsent-plans';
import { upsert, type Context } from './store';

/** The server takes this many at once. */
export const DOSES_PER_REQUEST = 50;
const MAX_TRIES = 8;
/** For an answer the server can't take yet, because this phone's clock is ahead. */
const LATER = 10 * 60_000;

const iso = (t: string): ISODateTime => new Date(t).toISOString();

// ---- Formats --------------------------------------------------------------------

type NotKept = NonNullable<DoseStatusHistory['notKept']>;
interface ServerHistory {
  version: number;
  answer_id: UUID;
  from_status: DoseStatus | null;
  to_status: DoseStatus;
  from_taken_at: string | null;
  to_taken_at: string | null;
  reason: DoseStatusHistory['reason'];
  not_kept: { by: 'server' | 'device'; status: DoseStatus; taken_at: string | null; answered_at: string }[] | null;
  answered_at: string;
}
/** A dose as `sync_doses` and `pull_dose_changes` return it. */
export interface ServerDoseRow {
  user_id: UUID;
  occurrence_id: UUID;
  medication_id: UUID;
  schedule_slot_id: UUID;
  scheduled_local_date: string;
  scheduled_local_time: string;
  timezone: string;
  scheduled_at: string;
  medication_name: string;
  dosage_amount: number | null;
  dosage_unit: string | null;
  form: string | null;
  slot_label: string | null;
  status: DoseStatus;
  taken_at: string | null;
  answered_at: string;
  note: string | null;
  version: number;
  history: ServerHistory[];
}
interface ServerPlanRow {
  user_id: UUID;
  entity: 'medication' | 'schedule';
  entity_id: UUID;
  medication_id: UUID;
  version: number;
  part: number;
  valid_from: string;
  zone: string;
  content: object;
}
export interface DoseChanges {
  user_id: UUID;
  last: number;
  next: number;
  more: boolean;
  tracking_from: string | null;
  tracking_zone: string | null;
  items: ({ kind: 'plan'; item: ServerPlanRow } | { kind: 'dose'; item: ServerDoseRow })[];
}

/** One dose of a request to `sync_doses`. */
export interface DoseRequest {
  occurrence_id: UUID;
  expected_version: number | null;
  answers: { id: UUID; status: DoseStatus; taken_at: string | null; answered_at: string; note: string | null }[];
  keep?: 'mine' | 'theirs';
  not_kept?: { status: DoseStatus; taken_at: string | null; answered_at: string }[];
  [planned: string]: unknown;
}
export interface DoseResult {
  occurrence_id: UUID;
  result: 'saved' | 'conflict' | 'refused';
  why: 'invalid' | 'later' | 'no_medication' | null;
  dose: ServerDoseRow | null;
}

// ---- What waits ---------------------------------------------------------------------

interface WaitingRow {
  answer_id: UUID;
  to_status: DoseStatus;
  to_taken_at: string | null;
  answered_at: string;
  note: string | null;
  /** Set for a decision about a conflict, which is sent by itself. */
  keep: 'mine' | 'theirs' | null;
  not_kept: string | null;
}
const waitingRows = (r: Reader, id: UUID) =>
  r.all<WaitingRow>(
    `SELECT answer_id, to_status, to_taken_at, answered_at, note, keep, not_kept
     FROM dose_status_history WHERE occurrence_id = ? AND version IS NULL ORDER BY row_id`,
    id,
  );
const answerOf = (w: WaitingRow): DoseAnswer => ({
  id: w.answer_id,
  status: w.to_status,
  takenAt: w.to_taken_at,
  answeredAt: w.answered_at,
  note: w.note,
});
const lostHere = (w: WaitingRow): NotKept =>
  w.not_kept === null ? [] : (JSON.parse(w.not_kept) as NotKept).filter((n) => n.by === 'device');

/** A dose can go once the server knows its medication. One with a question or refused waits for the user. */
const CAN_GO = `o.entity_type = 'dose' AND o.state = 'pending'
  AND NOT EXISTS (SELECT 1 FROM medications m WHERE m.id = l.medication_id AND m.base_version IS NULL)`;

export const dosesWaiting = (db: LocalDatabase, at: string): Promise<number> =>
  db.read(
    async (r) =>
      (await r.get<{ n: number }>(
        `SELECT count(*) AS n FROM outbox o JOIN dose_logs l ON l.occurrence_id = o.entity_id
         WHERE ${CAN_GO} AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= ?)`,
        at,
      ))!.n,
  );

/** The next doses to send, longest waiting first. `at` null = don't wait for retry times. */
export function takeDoses(db: LocalDatabase, at: string | null, skip: ReadonlySet<UUID>): Promise<DoseRequest[]> {
  return db.write(async (w) => {
    const rows = await w.all<Record<string, unknown> & { occurrence_id: UUID; expected: number | null }>(
      `SELECT l.*, o.expected_version AS expected FROM outbox o JOIN dose_logs l ON l.occurrence_id = o.entity_id
       WHERE ${CAN_GO} AND (? IS NULL OR o.next_attempt_at IS NULL OR o.next_attempt_at <= ?)
         AND l.occurrence_id NOT IN (SELECT value FROM json_each(?))
       ORDER BY o.created_at, o.entity_id LIMIT ?`,
      at,
      at,
      JSON.stringify([...skip]),
      DOSES_PER_REQUEST,
    );
    const requests: DoseRequest[] = [];
    for (const row of rows) {
      const waiting = await waitingRows(w, row.occurrence_id);
      const [first] = waiting;
      if (!first) continue;
      const send = (a: DoseAnswer) => ({
        id: a.id, status: a.status, taken_at: a.takenAt, answered_at: a.answeredAt, note: a.note,
      });
      const { expected, status: _s, taken_at: _t, answered_at: _a, note: _n, version: _v, user_id: _u, ...planned } = row;
      requests.push({
        ...planned,
        occurrence_id: row.occurrence_id,
        expected_version: expected,
        ...(first.keep
          ? {
              keep: first.keep,
              answers: [send(answerOf(first))],
              not_kept: lostHere(first).map((n) => ({ status: n.status, taken_at: n.takenAt, answered_at: n.answeredAt })),
            }
          : { answers: waiting.slice(0, DOSES_PER_REQUEST).map((x) => send(answerOf(x))) }),
      });
      await w.run("UPDATE outbox SET ever_sent = 1 WHERE entity_type = 'dose' AND entity_id = ?", row.occurrence_id);
    }
    return requests;
  });
}

// ---- What the server says ---------------------------------------------------------------

/** The server's history replaces what is confirmed here. Waiting answers it contains are confirmed by it. */
async function storeHistory(w: Writer, d: ServerDoseRow): Promise<void> {
  await w.run(
    `DELETE FROM dose_status_history WHERE occurrence_id = ? AND version IS NOT NULL
       AND answer_id NOT IN (SELECT value FROM json_each(?))`,
    d.occurrence_id,
    JSON.stringify(d.history.map((h) => h.answer_id)),
  );
  for (const h of d.history) {
    const known = await w.get<{ version: number | null }>(
      'SELECT version FROM dose_status_history WHERE answer_id = ?',
      h.answer_id,
    );
    if (known && known.version === h.version) continue;
    await upsert(w, 'dose_status_history', 'answer_id', {
      answer_id: h.answer_id,
      occurrence_id: d.occurrence_id,
      version: h.version,
      from_status: h.from_status,
      to_status: h.to_status,
      from_taken_at: h.from_taken_at && iso(h.from_taken_at),
      to_taken_at: h.to_taken_at && iso(h.to_taken_at),
      reason: h.reason,
      not_kept:
        h.not_kept &&
        JSON.stringify(
          h.not_kept.map((n) => ({
            by: n.by,
            status: n.status,
            takenAt: n.taken_at && iso(n.taken_at),
            answeredAt: iso(n.answered_at),
          })),
        ),
      keep: null,
      note: null,
      answered_at: iso(h.answered_at),
      made_here: known ? 1 : 0,
    });
  }
}

const saidBy = (d: ServerDoseRow) => ({
  status: d.status,
  taken_at: d.taken_at && iso(d.taken_at),
  answered_at: iso(d.answered_at),
  note: d.note,
});
const asAnswered = (d: ServerDoseRow): Answered => ({ status: d.status, takenAt: d.taken_at, note: d.note });

async function setSaid(w: Writer, id: UUID, said: { status: DoseStatus; taken_at: string | null; answered_at: string; note: string | null }) {
  await w.run(
    'UPDATE dose_logs SET status = ?, taken_at = ?, answered_at = ?, note = ? WHERE occurrence_id = ?',
    said.status,
    said.taken_at,
    said.answered_at,
    said.note,
    id,
  );
}

const closeQuestion = (w: Writer, id: UUID) =>
  w.run("DELETE FROM conflicts WHERE entity_type = 'dose' AND entity_id = ?", id);

/** Waits again, based on the server's version. */
async function waitOn(w: Writer, ctx: Context, d: ServerDoseRow, version: number | null): Promise<void> {
  await closeQuestion(w, d.occurrence_id);
  await w.run(
    `UPDATE outbox SET state = 'pending', operation = ?, expected_version = ?, attempts = 0, next_attempt_at = NULL,
       last_error = NULL, updated_at = ? WHERE entity_type = 'dose' AND entity_id = ?`,
    version === null ? 'CREATE' : 'UPDATE',
    version,
    ctx.at,
    d.occurrence_id,
  );
}

/** Replaces every waiting answer by one decision, and shows what it says. */
async function storeDecision(
  w: Writer,
  ctx: Context,
  d: ServerDoseRow,
  keep: 'mine' | 'theirs',
  given: readonly DoseAnswer[],
  lost: NotKept,
): Promise<void> {
  const server = { ...asAnswered(d), version: d.version, history: [] };
  const { answer, expectedVersion } = decideDose(keep, given, server, ctx.newId(), ctx.at);
  const theirs: NotKept =
    keep === 'mine'
      ? [{ by: 'server', status: d.status, takenAt: d.taken_at && iso(d.taken_at), answeredAt: iso(d.answered_at) }]
      : [];
  await w.run('DELETE FROM dose_status_history WHERE occurrence_id = ? AND version IS NULL', d.occurrence_id);
  await w.run(
    `INSERT INTO dose_status_history (answer_id, occurrence_id, version, from_status, to_status, from_taken_at, to_taken_at,
       reason, not_kept, keep, note, answered_at, made_here)
     VALUES (?, ?, NULL, ?, ?, ?, ?, 'conflict', ?, ?, ?, ?, 1)`,
    answer.id,
    d.occurrence_id,
    d.status,
    answer.status,
    d.taken_at && iso(d.taken_at),
    answer.takenAt && iso(answer.takenAt),
    JSON.stringify([...theirs, ...lost]),
    keep,
    answer.note,
    ctx.at,
  );
  await setSaid(
    w,
    d.occurrence_id,
    keep === 'theirs'
      ? saidBy(d)
      : { status: answer.status, taken_at: answer.takenAt, answered_at: ctx.at, note: answer.note },
  );
  await waitOn(w, ctx, d, expectedVersion);
}

const asLost = (answers: readonly DoseAnswer[]): NotKept =>
  answers.map(({ status, takenAt, answeredAt }) => ({ by: 'device', status, takenAt, answeredAt }));
/** Everything given here that isn't in the server's history, decisions taken apart into what they stood for. */
const allGiven = (rows: readonly WaitingRow[]) => ({
  lost: rows.flatMap((x) => (x.keep ? lostHere(x) : [])),
  answers: rows.filter((x) => x.keep !== 'theirs').map(answerOf),
});

/** Stores the server's copy of a dose next to what waits here. Nothing of the user's is overwritten unasked. */
async function storeDose(w: Writer, ctx: Context, d: ServerDoseRow): Promise<void> {
  const id = d.occurrence_id;
  const entry = await w.get<{ expected_version: number | null; state: string }>(
    "SELECT expected_version, state FROM outbox WHERE entity_type = 'dose' AND entity_id = ?",
    id,
  );
  const here = await w.get<{ version: number | null }>('SELECT version FROM dose_logs WHERE occurrence_id = ?', id);
  if (!here) {
    const { history: _, ...row } = d;
    await upsert(w, 'dose_logs', 'occurrence_id', {
      occurrence_id: id,
      user_id: row.user_id,
      medication_id: row.medication_id,
      schedule_slot_id: row.schedule_slot_id,
      scheduled_local_date: row.scheduled_local_date,
      scheduled_local_time: row.scheduled_local_time.slice(0, 5),
      timezone: row.timezone,
      scheduled_at: iso(row.scheduled_at),
      medication_name: row.medication_name,
      dosage_amount: row.dosage_amount,
      dosage_unit: row.dosage_unit,
      form: row.form,
      slot_label: row.slot_label,
      ...saidBy(d),
      version: d.version,
    });
  }
  // An older copy, from an answer that was overtaken.
  else if (!entry && (here.version ?? 0) >= d.version) return;

  const before = entry ? await waitingRows(w, id) : [];
  await storeHistory(w, d);
  await w.run('UPDATE dose_logs SET version = ? WHERE occurrence_id = ?', d.version, id);
  if (!entry) {
    if (here) await setSaid(w, id, saidBy(d));
    return;
  }

  const verdict = judgeDose(
    { basedOn: entry.expected_version, answers: before.map(answerOf) },
    {
      ...asAnswered(d),
      version: d.version,
      history: d.history.map((h) => ({ answerId: h.answer_id, version: h.version })),
    },
  );
  const rows = await waitingRows(w, id); // What is still waiting now.
  switch (verdict.is) {
    case 'confirmed':
      await w.run('DELETE FROM dose_status_history WHERE occurrence_id = ? AND version IS NULL', id);
      await closeQuestion(w, id);
      await w.run("DELETE FROM outbox WHERE entity_type = 'dose' AND entity_id = ?", id);
      await setSaid(w, id, saidBy(d));
      return;
    case 'send':
      if (entry.state !== 'failed') await waitOn(w, ctx, d, verdict.expectedVersion);
      return;
    default: {
      const { lost, answers } = allGiven(rows);
      // Already given up here: whatever stands there now is fine.
      if (answers.length === 0) return storeDecision(w, ctx, d, 'theirs', rows.map(answerOf), lost);
      if (sameAnswer(answers[answers.length - 1]!, asAnswered(d))) {
        return storeDecision(w, ctx, d, 'theirs', answers, [...lost, ...asLost(answers.slice(0, -1))]);
      }
      return ask(w, ctx, d);
    }
  }
}

/** Keeps both until the user decides. The phone goes on showing its own. */
async function ask(w: Writer, ctx: Context, d: ServerDoseRow): Promise<void> {
  const mine = await w.get('SELECT status, taken_at, answered_at, note FROM dose_logs WHERE occurrence_id = ?', d.occurrence_id);
  await w.run(
    `INSERT INTO conflicts (entity_type, entity_id, owner_id, medication_id, kind, local_json, server_json, server_version, detected_at, updated_at)
     VALUES ('dose', ?, ?, NULL, 'both_edited', ?, ?, ?, ?, ?)
     ON CONFLICT (entity_type, entity_id) DO UPDATE SET
       server_json = excluded.server_json, server_version = excluded.server_version, updated_at = excluded.updated_at`,
    d.occurrence_id,
    d.user_id,
    JSON.stringify(mine),
    JSON.stringify(d),
    d.version,
    ctx.at,
    ctx.at,
  );
  await w.run(
    "UPDATE outbox SET state = 'conflict', last_error = 'conflict', updated_at = ? WHERE entity_type = 'dose' AND entity_id = ?",
    ctx.at,
    d.occurrence_id,
  );
}

/**
 * Stores the answers to a request. The whole request is one transaction:
 * stopping before it only means that it is asked again, which adds nothing.
 */
export function takeDoseResults(
  db: LocalDatabase,
  results: readonly DoseResult[],
  ctx: Context,
  random: number,
): Promise<{ refused: number }> {
  return db.write(async (w) => {
    let refused = 0;
    for (const r of results) {
      if (r.result !== 'refused') {
        if (r.dose) await storeDose(w, ctx, checkDose(r.dose, db.ownerId));
        // It had a version for the server to compare, but the server has no such dose (any more): send it as new.
        else await w.run("UPDATE outbox SET expected_version = NULL WHERE entity_type = 'dose' AND entity_id = ?", r.occurrence_id);
        continue;
      }
      const tries =
        ((await w.get<{ attempts: number }>(
          "SELECT attempts FROM outbox WHERE entity_type = 'dose' AND entity_id = ?",
          r.occurrence_id,
        ))?.attempts ?? 0) + 1;
      const final = r.why === 'invalid' || (r.why !== 'later' && tries >= MAX_TRIES);
      if (final) refused++;
      const delay = r.why === 'later' ? LATER : retryDelay(tries, random);
      await w.run(
        `UPDATE outbox SET state = ?, last_error = ?, attempts = attempts + ?, next_attempt_at = ?, updated_at = ?
         WHERE entity_type = 'dose' AND entity_id = ? AND state = 'pending'`,
        final ? 'failed' : 'pending',
        final ? 'invalid' : 'unavailable',
        r.why === 'later' ? 0 : 1,
        final ? null : new Date(Date.parse(ctx.at) + delay).toISOString(),
        ctx.at,
        r.occurrence_id,
      );
    }
    return { refused };
  });
}

// ---- Downloads -----------------------------------------------------------------------------

/** The answer can't be used; nothing of it was stored. */
export class DoseDownloadError extends Error {
  constructor(readonly reason: 'shape' | 'owner') {
    super(`dose download refused: ${reason}`);
    this.name = 'DownloadError';
  }
}
function checkDose(d: ServerDoseRow, ownerId: UUID): ServerDoseRow {
  if (d.user_id !== ownerId) throw new DoseDownloadError('owner');
  if (!Array.isArray(d.history) || typeof d.version !== 'number') throw new DoseDownloadError('shape');
  return d;
}
function check(data: unknown, ownerId: UUID): DoseChanges {
  const d = data as Partial<DoseChanges> | null;
  if (typeof d?.next !== 'number' || typeof d.last !== 'number' || typeof d.more !== 'boolean' || !Array.isArray(d.items)) {
    throw new DoseDownloadError('shape');
  }
  if (d.user_id !== ownerId || d.items.some(({ item }) => item.user_id !== ownerId)) throw new DoseDownloadError('owner');
  return d as DoseChanges;
}

export const dosePosition = (db: LocalDatabase): Promise<number> =>
  db.read(async (r) => (await r.get<{ n: number }>('SELECT dose_position AS n FROM meta'))!.n);

/**
 * Stores one page and the position after it together. `tell` = this phone began
 * tracking earlier than the server knows.
 */
export function applyDoseChanges(
  db: LocalDatabase,
  data: unknown,
  ctx: Context,
): Promise<{ more: boolean; changed: boolean; tell: { from: string; zone: string } | null }> {
  return db.write(async (w) => {
    const page = check(data, db.ownerId);
    const meta = (await w.get<{ position: number; from: string | null; zone: string | null; loaded: string | null }>(
      'SELECT dose_position AS position, tracking_from AS "from", tracking_zone AS zone, doses_loaded_at AS loaded FROM meta',
    ))!;
    if (page.last < meta.position) {
      // The server was set back to an older backup: its numbers start again from there.
      await w.run('UPDATE meta SET dose_position = 0');
      return { more: true, changed: false, tell: null };
    }

    let earliest = Infinity;
    for (const { kind, item } of page.items) {
      if (kind === 'dose') await storeDose(w, ctx, checkDose(item, db.ownerId));
      else earliest = Math.min(earliest, await storePlan(w, item));
    }
    if (earliest < Infinity) await rewindForPlans(w, earliest);

    let tell = null;
    if (page.tracking_from && (!meta.from || Date.parse(page.tracking_from) < Date.parse(meta.from))) {
      await w.run('UPDATE meta SET tracking_from = ?, tracking_zone = ?', iso(page.tracking_from), page.tracking_zone);
      if (meta.from) await rewindDue(w, Date.parse(page.tracking_from));
    } else if (meta.from && !page.tracking_from) {
      tell = { from: meta.from, zone: meta.zone! };
    } else if (meta.from && Date.parse(page.tracking_from!) - Date.parse(meta.from) > 1000) {
      // The server goes back 30 days at most; asking for more every time would be pointless.
      const limit = Date.parse(ctx.at) - 29 * 86_400_000;
      if (Date.parse(meta.from) > limit) tell = { from: meta.from, zone: meta.zone! };
    }

    await w.run('UPDATE meta SET dose_position = ?', page.next);
    if (!page.more) {
      await w.run('UPDATE meta SET doses_loaded_at = coalesce(doses_loaded_at, ?)', ctx.at);
      await settlePlans(w);
    }
    return { more: page.more, changed: page.items.length > 0 || (!page.more && !meta.loaded), tell };
  });
}

/** Returns from when on due doses have to be worked out again; Infinity if nothing is new. */
async function storePlan(w: Writer, p: ServerPlanRow): Promise<number> {
  const from = iso(p.valid_from);
  const content = JSON.stringify(p.content);
  const old = await w.get<{ row_id: number; valid_from: string; zone: string; content: string }>(
    'SELECT row_id, valid_from, zone, content FROM plan_revisions WHERE entity = ? AND entity_id = ? AND version = ? AND part = ?',
    p.entity,
    p.entity_id,
    p.version,
    p.part,
  );
  if (old && old.valid_from === from && old.zone === p.zone && old.content === content) return Infinity;
  if (old) await w.run('DELETE FROM plan_revisions WHERE row_id = ?', old.row_id);
  await w.run(
    `INSERT INTO plan_revisions (user_id, entity, entity_id, medication_id, version, part, valid_from, zone, content)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    p.user_id,
    p.entity,
    p.entity_id,
    p.medication_id,
    p.version,
    p.part,
    from,
    p.zone,
    content,
  );
  return Math.min(Date.parse(from), old ? Date.parse(old.valid_from) : Infinity);
}

/**
 * With the server's history complete, plans made here count only while their
 * record still has something to send. The others were sent, or came to nothing.
 */
async function settlePlans(w: Writer): Promise<void> {
  const done = `version IS NULL AND NOT EXISTS (
    SELECT 1 FROM outbox o WHERE o.entity_type = plan_revisions.entity AND o.entity_id = plan_revisions.entity_id)`;
  const first = await w.get<{ at: string | null }>(`SELECT min(valid_from) AS at FROM plan_revisions WHERE ${done}`);
  if (!first?.at) return;
  await w.run(`DELETE FROM plan_revisions WHERE ${done}`);
  await rewindForPlans(w, Date.parse(first.at));
}

// ---- The user's decision -----------------------------------------------------------------------

/**
 * Carries out a choice between two answers. `serverVersion` is what the user
 * was shown; if the server has moved on since, nothing happens and the result
 * is 'changed'.
 */
export function decideQuestion(
  db: LocalDatabase,
  question: { id: UUID; keep: 'mine' | 'theirs'; serverVersion: number },
  ctx: Context,
): Promise<'done' | 'changed'> {
  return db.write((w) => decideIn(w, question, ctx));
}

/** The same, inside a transaction that is already open. */
export async function decideIn(
  w: Writer,
  { id, keep, serverVersion }: { id: UUID; keep: 'mine' | 'theirs'; serverVersion: number },
  ctx: Context,
): Promise<'done' | 'changed'> {
  const c = await w.get<{ server_json: string; server_version: number }>(
    "SELECT server_json, server_version FROM conflicts WHERE entity_type = 'dose' AND entity_id = ?",
    id,
  );
  if (c?.server_version !== serverVersion) return 'changed';
  const d = JSON.parse(c.server_json) as ServerDoseRow;
  const { lost, answers } = allGiven(await waitingRows(w, id));
  // Changed here since to what the server says: nothing is left to choose.
  const agree = sameAnswer(answers[answers.length - 1]!, asAnswered(d));
  const chosen = agree ? 'theirs' : keep;
  const given = chosen === 'mine' || agree ? answers.slice(0, -1) : answers;
  await storeDecision(w, ctx, d, chosen, answers, [...lost, ...asLost(given)]);
  return 'done';
}

/** One answer as the user is shown it. */
export interface ShownAnswer {
  status: DoseStatus;
  takenAt: ISODateTime | null;
  note: string | null;
  answeredAt: ISODateTime;
}

/** Both sides of an open question about a dose, or null if there is none. */
export async function readQuestion(
  r: Reader,
  id: UUID,
): Promise<{ mine: ShownAnswer; theirs: ShownAnswer; serverVersion: number } | null> {
  const c = await r.get<{ server_json: string; server_version: number }>(
    "SELECT server_json, server_version FROM conflicts WHERE entity_type = 'dose' AND entity_id = ?",
    id,
  );
  if (!c) return null;
  const { answers } = allGiven(await waitingRows(r, id));
  const last = answers[answers.length - 1];
  if (!last) return null;
  const d = JSON.parse(c.server_json) as ServerDoseRow;
  return {
    mine: { status: last.status, takenAt: last.takenAt && iso(last.takenAt), note: last.note, answeredAt: iso(last.answeredAt) },
    theirs: { status: d.status, takenAt: d.taken_at && iso(d.taken_at), note: d.note, answeredAt: iso(d.answered_at) },
    serverVersion: c.server_version,
  };
}

/** Doses with an open question, soonest planned first. */
export const questionIds = (r: Reader): Promise<{ id: UUID }[]> =>
  r.all(
    `SELECT c.entity_id AS id FROM conflicts c JOIN dose_logs l ON l.occurrence_id = c.entity_id
     WHERE c.entity_type = 'dose' ORDER BY l.scheduled_at, l.medication_name`,
  );
