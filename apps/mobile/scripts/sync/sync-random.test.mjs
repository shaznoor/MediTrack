/**
 * One or two phones used at random, with the real storage, engine, requests
 * and database: lost requests, lost answers, crashes, and edits while an upload
 * is running. Needs Docker. Fictional data only. From apps/mobile: pnpm test:sync
 *
 * SEED=123 repeats the choices of one run (timing can still differ); RUNS=500 does more.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { startLocalServer } from '../../../../supabase/tests/local-server.mjs';
import { createPhone, createUser, online } from './phone.mjs';

const RUNS = Number(process.env.RUNS ?? 40);
let server;
before(async () => {
  server = await startLocalServer();
  await server.startApi();
  assert.ok(server.url.startsWith('http://127.0.0.1:')); // Never a real project.
});
after(() => server?.stop());

/** Repeatable random numbers (mulberry32). */
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** What a user can do. A form overtaken by a download is refused, as on a real phone. */
async function act(p, rnd) {
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const time = () => `${String(Math.floor(rnd() * 24)).padStart(2, '0')}:00`;
  try {
    const list = await p.medications.list();
    if (list.length === 0 || (list.length < 3 && rnd() < 0.15)) return void (await p.add());
    const m = pick(list);
    const r = rnd();
    if (r < 0.3) return void (await p.edit(m.id, { notes: `note ${Math.floor(rnd() * 1e9)}` }));
    if (r < 0.45) return void (await p.archive(m.id, m.isActive));
    if (r < 0.52) return void (await p.remove(m.id));
    const s = await p.schedule(m.id);
    if (!s) {
      if (m.isActive) await p.plan(m.id, [time()]);
    } else if (r < 0.6) await p.schedules.remove(s);
    else if (r < 0.75) await p.schedules.setActive(s, !s.isActive);
    else {
      const rows = s.slots.map((x) => ({ slotId: x.id, localTime: x.localTime }));
      if (rnd() < 0.5) rows.push({ slotId: null, localTime: time() });
      else pick(rows).localTime = time();
      if (rows.length > 2 && rnd() < 0.4) rows.shift();
      if (new Set(rows.map((x) => x.localTime)).size === rows.length) {
        await p.plan(m.id, rows.sort((x, y) => x.localTime.localeCompare(y.localTime)));
      }
    }
  } catch (e) {
    if (!['conflict', 'not-found', 'invalid'].includes(e.kind)) throw e;
  }
}

/** Rules that must hold at every moment on every phone. */
async function check(p) {
  const bad = async (what, sql) => assert.deepEqual(await p.all(sql), [], what);
  await bad('an active schedule under an archived medicine', `SELECT s.id FROM medication_schedules s JOIN medications m ON m.id = s.medication_id WHERE s.deleted_at IS NULL AND s.is_active = 1 AND m.is_active = 0`);
  await bad('a schedule without its medicine', `SELECT s.id FROM medication_schedules s JOIN medications m ON m.id = s.medication_id WHERE s.deleted_at IS NULL AND m.deleted_at IS NOT NULL`);
  await bad('a schedule without times', `SELECT s.id FROM medication_schedules s WHERE s.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM schedule_slots t WHERE t.schedule_id = s.id AND t.deleted_at IS NULL AND t.is_active = 1)`);
  await bad('a question without its entry', `SELECT entity_id FROM conflicts EXCEPT SELECT entity_id FROM outbox WHERE state = 'conflict'`);
  await bad('an entry without its question', `SELECT entity_id FROM outbox WHERE state = 'conflict' EXCEPT SELECT entity_id FROM conflicts`);
  await bad('something refused', `SELECT entity_id, last_error FROM outbox WHERE state = 'failed'`);
  await bad('broken references', 'PRAGMA foreign_key_check');
  assert.deepEqual(p.reports, []);
}

const medicine = (m) => [m.id, m.notes, m.isActive];
const plan = (s) => s && [s.id, s.isActive, s.slots.map((x) => [x.id, x.localTime])];
/** Everything the user can see, in a form that can be compared. */
async function seen(p) {
  const list = (await p.medications.list()).sort((x, y) => x.id.localeCompare(y.id));
  return Promise.all(list.map(async (m) => [...medicine(m), plan(await p.schedule(m.id))]));
}
const onServer = (user) =>
  JSON.parse(
    server.sql(`select coalesce(json_agg(json_build_array(m.id, m.notes, m.is_active, (
        select json_build_array(s.id, s.is_active, (select json_agg(json_build_array(t.id, to_char(t.local_time, 'HH24:MI')) order by t.local_time)
          from public.schedule_slots t where t.schedule_id = s.id and t.deleted_at is null))
        from public.medication_schedules s where s.medication_id = m.id and s.deleted_at is null)) order by m.id), '[]')
      from public.medications m where m.user_id = '${user}' and m.deleted_at is null`),
  );

/** Records waiting to be sent, as the user left them. */
async function waiting(p) {
  const out = new Map();
  for (const { t, id, m } of await p.all(`SELECT entity_type AS t, entity_id AS id, medication_id AS m FROM outbox WHERE operation IN ('CREATE', 'UPDATE')`)) {
    const med = (await p.medications.list()).find((x) => x.id === m);
    if (!med) continue;
    if (t === 'medication') out.set(id, JSON.stringify(medicine(med)));
    else if (med.isActive) {
      const s = await p.schedule(m);
      if (s?.id === id && s.isActive) out.set(id, JSON.stringify(plan(s)[2]));
    }
  }
  return out;
}

async function simulate(seed, count) {
  const rnd = random(seed);
  const user = createUser(server);
  const phones = await Promise.all(Array.from({ length: count }, () => createPhone(server, user, { random: rnd })));
  let conflicts = 0;
  try {
    for (const p of phones) await p.sync();
    for (let i = 0; i < 40; i++) {
      const p = phones[Math.floor(rnd() * count)];
      if (rnd() < 0.7) await act(p, rnd);
      else {
        const trouble = rnd() < 0.5;
        const busy = rnd() < 0.5;
        const before = busy ? null : await waiting(p);
        let killed = null;
        p.network = async ({ go }) => {
          if (trouble && rnd() < 0.08) throw new TypeError('Network request failed');
          const response = await go();
          if (busy && rnd() < 0.3) await act(p, rnd);
          if (trouble && rnd() < 0.08) throw new TypeError('Network request failed');
          if (trouble && !killed && rnd() < 0.05) killed = p.kill();
          return response;
        };
        await p.engine.request({ now: true });
        await killed;
        p.network = online;
        if (before) {
          const now = await waiting(p);
          const visible = JSON.stringify(await seen(p));
          for (const [id, was] of before) {
            // Either still waiting as it was, or sent as it was. Never replaced by something else.
            assert.ok(now.get(id) === was || visible.includes(was.slice(1, -1)), `a waiting change was overwritten: ${was}`);
          }
        }
        conflicts = Math.max(conflicts, (await p.conflicts()).length);
      }
      await check(p);
      if (rnd() < 0.1) await p.decide(() => (rnd() < 0.5 ? 'theirs' : 'mine'));
      await check(p);
    }

    const expected = count === 1 ? await seen(phones[0]) : null;
    for (let i = 0; ; i++) {
      assert.ok(i < 25, 'the phones never agree');
      let quiet = true;
      for (const p of phones) {
        const { changes } = p;
        const status = await p.sync();
        quiet &&= status.state === 'SUCCESS' && p.changes === changes;
        await p.decide(() => (rnd() < 0.5 ? 'theirs' : 'mine'));
        await check(p);
      }
      if (quiet) break;
    }
    const there = onServer(user);
    for (const p of phones) assert.deepEqual(await seen(p), there);
    if (expected) {
      assert.deepEqual(there, expected, 'an edit was lost');
      assert.equal(conflicts, 0, 'a conflict with itself');
    }
    return conflicts;
  } finally {
    for (const p of phones) await p.dispose();
  }
}

async function runs(count) {
  const seeds = process.env.SEED ? [Number(process.env.SEED)] : Array.from({ length: RUNS }, (_, i) => i + 1);
  let conflicts = 0;
  for (const seed of seeds) {
    try {
      conflicts += await simulate(seed, count);
    } catch (e) {
      console.error(`SEED=${seed}`);
      throw e;
    }
  }
  return conflicts;
}

test('one phone: no conflict with itself, and the server ends up with what the user saw', () => runs(1));

test('two phones: they always agree in the end, and nothing waiting is overwritten unasked', async () => {
  const conflicts = await runs(2);
  if (!process.env.SEED) assert.ok(conflicts > RUNS / 10, `too few conflicts to prove anything: ${conflicts}`);
});
