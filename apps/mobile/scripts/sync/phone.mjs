/**
 * A pretend phone: the real repositories, engine and server connection on this
 * computer's SQLite, with a network that can be told to fail. For the sync
 * tests, which run against a disposable server (supabase/tests/local-server.mjs).
 */
import { randomUUID } from 'node:crypto';

import { loadTs } from '../tests/load-ts.mjs';
import { createNodeSqlite } from '../tests/node-sqlite.mjs';

const { openLocalDatabase } = loadTs('src/data/local/database.ts');
const { createLocalRepositories } = loadTs('src/data/local/repositories.ts');
const { resolveConflict } = loadTs('src/data/local/apply.ts');
const { createSyncEngine } = loadTs('src/data/sync/engine.ts');
const { createServerGateway } = loadTs('src/data/sync/gateway.ts');
const { assignSlots } = loadTs('src/domain/schedule.ts');

export const INPUT = {
  name: 'Testalin', genericName: null, dosageAmount: 2.5, dosageUnit: 'mg', form: 'tablet', route: null,
  instructions: null, notes: null, startDate: null, endDate: null,
};
const DAILY = { frequencyType: 'daily', intervalDays: null, daysOfWeek: null, timezoneMode: 'home', startDate: '2026-01-01', endDate: null };

/** All changes of medicines and schedules go through one function; the tests name them by what they do. */
function nameOf(method, path, body) {
  if (path !== 'sync_plan_step') return `${method} ${path}`;
  const { p_entity: entity, p_do: action, p_expected_version: version } = JSON.parse(body);
  if (entity === 'medication') return `${version === null ? 'POST' : 'PATCH'} medications`;
  return action === 'save' ? 'POST sync_medication_schedule' : 'PATCH medication_schedules';
}

/**
 * `network(call)` runs around every request. `call` has `what` (for example
 * "POST medications") and `go()`, which really sends it. Throwing before or
 * after `go()` loses the request or its answer.
 */
export async function createPhone(server, userId, { random = Math.random } = {}) {
  const sqlite = createNodeSqlite();
  const phone = {
    userId,
    network: (call) => call.go(),
    /** What `connect` answers; replace it to be offline or signed out. */
    session: () => ({ userId, token: server.token(userId) }),
    skew: 0,
    calls: [],
    reports: [],
    changes: 0,
    timers: [],
  };
  const now = () => new Date(Date.now() + phone.skew);
  let abort;

  phone.open = async () => {
    phone.db = await openLocalDatabase({ userId, open: sqlite.open, now });
    // The app reports only the kind of an error; a failing test needs all of it.
    const { write } = phone.db;
    phone.db.write = (job) =>
      write(job).catch((e) => {
        if (!e.kind && e.name !== 'DownloadError') console.error(e);
        throw e;
      });
    abort = new AbortController();
    const { signal } = abort;
    Object.assign(phone, createLocalRepositories({ db: phone.db, now, newId: randomUUID, zone: () => phone.zone }));
    phone.engine = createSyncEngine({
      db: phone.db,
      newId: randomUUID,
      now,
      random,
      setTimer: (work, ms) => {
        phone.timers.push(ms);
        return () => undefined;
      },
      onChanged: () => phone.changes++,
      report: (event, details) => phone.reports.push({ event, ...details }),
      connect: async (renew) => {
        const s = phone.session(renew);
        if (typeof s === 'string') return s;
        return {
          userId: s.userId,
          gateway: createServerGateway({
            url: server.url,
            key: 'test-key',
            userId: s.userId,
            token: s.token,
            signal,
            timeout: phone.timeout,
            fetch: async (input, init) => {
              const url = String(input).replace('/rest/v1', '');
              const what = nameOf(init.method, new URL(url).pathname.replace(/^\/(rpc\/)?/, ''), init.body);
              phone.calls.push(what);
              return phone.network({ what, body: init.body, signal: init.signal, go: () => fetch(url, init) });
            },
          }),
        };
      },
    });
  };
  /** Ends the app without any goodbye, then starts it again. */
  phone.kill = async () => {
    abort.abort();
    await phone.engine.stop();
    await phone.db.close();
    await phone.open();
  };
  phone.stop = async () => {
    abort.abort();
    await phone.engine.stop();
    await phone.db.close();
  };
  phone.dispose = async () => {
    await phone.stop().catch(() => undefined);
    sqlite.cleanUp();
  };
  phone.sync = async () => {
    await phone.engine.request({ now: true });
    return phone.engine.status();
  };

  phone.all = (sql, ...values) => phone.db.read((r) => r.all(sql, ...values)).then((rows) => rows.map((r) => ({ ...r })));
  phone.waiting = () => phone.all('SELECT entity_type AS t, operation AS op, state, last_error AS error FROM outbox ORDER BY created_at, entity_type');
  phone.conflicts = () => phone.all('SELECT entity_type AS entity, entity_id AS id, kind, server_version AS serverVersion FROM conflicts');
  phone.decide = async (choice) => {
    for (const c of await phone.conflicts()) {
      await resolveConflict(
        phone.db,
        { ...c, choice: typeof choice === 'function' ? choice() : choice },
        { at: now().toISOString(), newId: randomUUID },
      );
    }
  };
  phone.add = (x = {}, id = randomUUID()) => phone.medications.create(id, { ...INPUT, ...x });
  phone.edit = async (id, x) => {
    const m = await phone.medications.get(id);
    const input = Object.fromEntries(Object.keys(INPUT).map((k) => [k, m[k]]));
    return phone.medications.update(id, m.version, { ...input, ...x });
  };
  phone.archive = async (id, archive = true) => phone.medications.setActive(id, (await phone.medications.get(id)).version, !archive);
  phone.remove = async (id) => phone.medications.remove(id, (await phone.medications.get(id)).version);
  phone.schedule = (id) => phone.schedules.getForMedication(id);
  /** Adds or edits the schedule through the same slot rules as the form. `rows`: times, or {slotId, localTime}. */
  phone.plan = async (medicationId, rows, x = {}) => {
    const s = await phone.schedule(medicationId);
    const slots = rows.map((r) => (typeof r === 'string' ? { slotId: null, localTime: r, label: null } : { label: null, ...r }));
    return phone.schedules.save({
      id: s?.id ?? randomUUID(),
      medicationId,
      expectedVersion: s?.version ?? null,
      input: { ...DAILY, ...x, slots },
      slots: assignSlots(s?.slots ?? [], slots, randomUUID),
      timezone: 'UTC',
    });
  };
  phone.times = async (id) => (await phone.schedule(id))?.slots.map((s) => s.localTime) ?? null;

  await phone.open();
  return phone;
}

export function createUser(server) {
  const id = randomUUID();
  server.sql(`insert into auth.users (id) values ('${id}');`);
  return id;
}

/** Loses the answer of matching requests; the server still carries them out. */
export const loseAnswer = (phone, pattern, count = 1) => {
  phone.network = async ({ what, go }) => {
    const response = await go();
    if (count > 0 && pattern.test(what)) {
      count--;
      await response.text();
      throw new TypeError('Network request failed');
    }
    return response;
  };
};
export const offline = async () => {
  throw new TypeError('Network request failed');
};
export const online = (call) => call.go();
