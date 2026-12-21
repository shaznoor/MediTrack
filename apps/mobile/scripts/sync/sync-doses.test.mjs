/**
 * Doses and plan history between phones, with real requests against a
 * disposable server. Needs Docker. Fictional data only. From apps/mobile:
 * pnpm test:sync
 *
 * The phones' clocks are set back by up to 20 days, so that there is a past to
 * look at; the server's clock is the real one. SEED and RUNS as in sync-random.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';

import { startLocalServer } from '../../../../supabase/tests/local-server.mjs';
import { loadTs } from '../tests/load-ts.mjs';
import { createPhone, createUser, loseAnswer, offline, online } from './phone.mjs';

const { decideQuestion } = loadTs('src/data/local/dose-sync.ts');
const { resolveConflict } = loadTs('src/data/local/apply.ts');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const RUNS = Number(process.env.RUNS ?? 25);

let server;
before(async () => {
  server = await startLocalServer();
  await server.startApi();
  assert.ok(server.url.startsWith('http://127.0.0.1:')); // Never a real project.
});
after(() => server?.stop());

/** Day 0 is 20 days ago, in UTC. */
const start = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`) - 20 * DAY;
const date = (day) => new Date(start + day * DAY).toISOString().slice(0, 10);
const moment = (day, time) => Date.parse(`${date(day)}T${time}:00Z`);
/** Sets a phone's clock. */
const setClock = (p, day, time) => (p.skew = moment(day, time) - Date.now());
const back = (p) => (p.skew = 0);

let user, a, b;
beforeEach(async () => {
  user = createUser(server);
  server.sql(`update public.profiles set home_timezone = 'UTC' where id = '${user}'`);
  [a, b] = [await createPhone(server, user), await createPhone(server, user)];
  for (const p of [a, b]) p.zone = 'UTC';
});
afterEach(async () => {
  await a.dispose();
  await b.dispose();
});

const query = (sql) => JSON.parse(server.sql(`select coalesce(json_agg(x), '[]') from (${sql}) x;`));
const records = () => query(`select * from public.dose_logs where user_id = '${user}' order by scheduled_at`);
const historyThere = () =>
  query(`select * from public.dose_status_history where user_id = '${user}' order by occurrence_id, version`);
const taken = (day, time, note = null) => ({ status: 'taken', takenAt: new Date(moment(day, time)).toISOString(), note });
const SKIPPED = { status: 'skipped', takenAt: null, note: null };
const BACK = { status: 'pending', takenAt: null, note: null };

/** One medicine with a schedule since day 0 at 07:00, on both phones. */
async function shared(times = ['08:00']) {
  setClock(a, 0, '07:00');
  await a.sync();
  const m = await a.add();
  await a.plan(m.id, times, { timezoneMode: 'device', startDate: date(0) });
  await a.doses.today(); // Tracking begins.
  await a.sync();
  setClock(b, 0, '07:30');
  await b.sync();
  return m;
}
const doseOf = async (p, day, time = '08:00') =>
  (await p.doses.day(date(day))).doses.find((d) => d.scheduledLocalTime === time);
/** Records an answer at that moment on the phone's clock. */
async function say(p, day, at, answer, time = '08:00', clockDay = day) {
  setClock(p, clockDay, at);
  const d = await doseOf(p, day, time);
  const r = d.record;
  return p.doses.answer(d.occurrenceId, r && { status: r.status, takenAt: r.takenAt, note: r.note }, answer);
}
/** "3 08:00 missed", for every day up to `last`. */
async function story(p, last) {
  const out = [];
  for (let day = 0; day <= last; day++) {
    for (const d of (await p.doses.day(date(day))).doses) out.push(`${day} ${d.scheduledLocalTime} ${d.state}`);
  }
  return out.join(', ');
}
const questions = (p) =>
  p.all("SELECT entity_id AS id, server_version AS serverVersion, server_json AS server FROM conflicts WHERE entity_type = 'dose'");
const decide = async (p, keep) => {
  for (const q of await questions(p)) {
    await decideQuestion(p.db, { id: q.id, serverVersion: q.serverVersion, keep }, { at: new Date(Date.now() + p.skew).toISOString(), newId: randomUUID });
  }
};
const waiting = (p) => p.all("SELECT state, expected_version AS v, last_error AS error, next_attempt_at AS later FROM outbox WHERE entity_type = 'dose'");

describe('schedules while another phone was away', () => {
  test('the example of the review: the right plan for each day after reconnecting', async () => {
    const m = await shared();
    const [slot] = (await b.schedule(m.id)).slots;
    setClock(b, 5, '10:00');
    await b.plan(m.id, [{ slotId: slot.id, localTime: '09:00' }], { timezoneMode: 'device', startDate: date(0) });
    await b.sync();

    setClock(a, 8, '12:00');
    a.network = offline;
    assert.equal(await story(a, 8), '0 08:00 missed, 1 08:00 missed, 2 08:00 missed, 3 08:00 missed, 4 08:00 missed, 5 08:00 missed, 6 08:00 missed, 7 08:00 missed, 8 08:00 missed');
    a.network = online;
    await a.sync();
    const right = '0 08:00 missed, 1 08:00 missed, 2 08:00 missed, 3 08:00 missed, 4 08:00 missed, 5 08:00 missed, 6 09:00 missed, 7 09:00 missed, 8 09:00 missed';
    assert.equal(await story(a, 8), right);
    setClock(b, 8, '12:00');
    assert.equal(await story(b, 8), right);
  });

  test('several changes offline, sent as one: every plan between arrives', async () => {
    const m = await shared();
    const [slot] = (await b.schedule(m.id)).slots;
    const x = { timezoneMode: 'device', startDate: date(0) };
    setClock(b, 3, '10:00');
    await b.plan(m.id, [{ slotId: slot.id, localTime: '09:00' }], x);
    setClock(b, 5, '10:00');
    await b.schedules.setActive(await b.schedule(m.id), false);
    setClock(b, 7, '07:00');
    await b.plan(m.id, [{ slotId: slot.id, localTime: '10:00' }], x);
    await b.schedules.setActive(await b.schedule(m.id), true);
    await b.edit(m.id, { name: 'Forte' });
    await b.sync();
    setClock(a, 8, '12:30');
    await a.sync();
    const right = '0 08:00 missed, 1 08:00 missed, 2 08:00 missed, 3 08:00 missed, 4 09:00 missed, 5 09:00 missed, 7 10:00 missed, 8 10:00 missed';
    assert.equal(await story(a, 8), right);
    setClock(b, 8, '12:30');
    assert.equal(await story(b, 8), right);
    assert.deepEqual([(await doseOf(a, 5, '09:00')).medicationName, (await doseOf(a, 7, '10:00')).medicationName], ['Testalin', 'Forte']);
    // Sent as one change of each, and nothing of it is left here as if it still had to go.
    assert.deepEqual(query(`select version from public.medication_schedules where user_id = '${user}'`), [{ version: 2 }]);
    assert.deepEqual(await b.all('SELECT 1 FROM plan_revisions WHERE version IS NULL'), []);
  });

  test('archived and edited offline: the edit goes first, and the days between are right', async () => {
    const m = await shared();
    setClock(b, 2, '12:00');
    await b.archive(m.id);
    setClock(b, 4, '12:00');
    await b.edit(m.id, { name: 'Forte' });
    await b.sync();
    setClock(a, 6, '12:00');
    await a.sync();
    assert.equal(await story(a, 6), '0 08:00 missed, 1 08:00 missed, 2 08:00 missed');
  });

  test('a lost response: the plans between are there once', async () => {
    const m = await shared();
    const [slot] = (await b.schedule(m.id)).slots;
    for (const [day, time] of [[2, '09:00'], [4, '10:00']]) {
      setClock(b, day, '12:00');
      await b.plan(m.id, [{ slotId: slot.id, localTime: time }], { timezoneMode: 'device', startDate: date(0) });
    }
    loseAnswer(b, /sync_medication_schedule/);
    await b.sync();
    b.network = online;
    await b.sync();
    assert.deepEqual(query(`select version, part from public.plan_revisions where user_id = '${user}' and entity = 'schedule' order by version, part`), [
      { version: 1, part: 0 }, { version: 2, part: 0 }, { version: 2, part: 1 },
    ]);
    setClock(b, 6, '12:30');
    assert.equal(await story(b, 6), '0 08:00 missed, 1 08:00 missed, 2 08:00 missed, 3 09:00 missed, 4 09:00 missed, 5 10:00 missed, 6 10:00 missed');
  });

  test('both changed it: after the decision there is one timeline, and answers stay', async () => {
    const m = await shared();
    const [slot] = (await a.schedule(m.id)).slots;
    const x = { timezoneMode: 'device', startDate: date(0) };
    setClock(a, 2, '10:00');
    await a.plan(m.id, [{ slotId: slot.id, localTime: '10:00' }], x);
    await say(a, 3, '10:05', taken(3, '10:00'), '10:00');
    setClock(b, 2, '11:00');
    await b.plan(m.id, [{ slotId: slot.id, localTime: '09:00' }], x);
    await b.sync();
    setClock(a, 4, '12:00');
    await a.sync();
    const [c] = await a.all("SELECT entity_type AS entity, entity_id AS id, server_version AS serverVersion FROM conflicts");
    assert.equal(c.entity, 'schedule');
    assert.equal(records().length, 1); // Saved all the same.
    await resolveConflict(a.db, { ...c, choice: 'theirs' }, { at: new Date(Date.now() + a.skew).toISOString(), newId: randomUUID });
    await a.sync();
    setClock(b, 4, '12:00');
    await b.sync();
    const right = '0 08:00 missed, 1 08:00 missed, 2 08:00 missed, 3 10:00 taken, 4 09:00 missed';
    assert.deepEqual([await story(a, 4), await story(b, 4)], [right, right]);
  });

  test('phones in different timezones: a plan starts at its time on the clock, also where that was earlier', async () => {
    b.zone = 'Asia/Tokyo';
    const m = await shared(['11:00']);
    const [slot] = (await a.schedule(m.id)).slots;
    setClock(b, 5, '09:00'); // 18:00 there: 11:00 has passed.
    assert.equal((await b.doses.day(date(5))).doses[0].scheduledLocalTime, '11:00');
    setClock(a, 5, '10:00');
    await a.plan(m.id, [{ slotId: slot.id, localTime: '14:00' }], { timezoneMode: 'device', startDate: date(0) });
    await a.sync();
    setClock(b, 5, '12:00');
    await b.sync();
    assert.deepEqual((await b.doses.day(date(5))).doses.map((d) => `${d.scheduledLocalTime} ${d.state}`), ['14:00 missed']);
    assert.deepEqual((await b.doses.day(date(4))).doses.map((d) => `${d.scheduledLocalTime} ${d.state}`), ['11:00 missed']);
  });

  test('sent days after it was made: it counts from when it was made, also after going back and forth', async () => {
    const m = await shared();
    const [slot] = (await b.schedule(m.id)).slots;
    for (const [day, time] of [[1, '09:00'], [3, '10:00'], [5, '09:00']]) {
      setClock(b, day, '12:00');
      await b.plan(m.id, [{ slotId: slot.id, localTime: time }], { timezoneMode: 'device', startDate: date(0) });
    }
    const right = '0 08:00 missed, 1 08:00 missed, 2 09:00 missed, 3 09:00 missed, 4 10:00 missed, 5 10:00 missed, 6 09:00 missed, 7 09:00 missed, 8 09:00 missed';
    setClock(b, 8, '12:30');
    await b.sync();
    setClock(a, 8, '12:30');
    await a.sync();
    assert.deepEqual([await story(a, 8), await story(b, 8)], [right, right]);
  });

  test('changed again while being sent: each plan is sent once, with its own change', async () => {
    const m = await shared();
    const [slot] = (await b.schedule(m.id)).slots;
    const change = (time) => b.plan(m.id, [{ slotId: slot.id, localTime: time }], { timezoneMode: 'device', startDate: date(0) });
    setClock(b, 1, '12:00');
    await change('09:00');
    setClock(b, 2, '12:00');
    await change('10:00');
    const plansOf = (rows) => rows.map((r) => `${r.version}.${r.part} ${(typeof r.content === 'string' ? JSON.parse(r.content) : r.content).slots[0].time.slice(0, 5)}`);
    let once = true;
    b.network = async ({ what, go }) => {
      if (/pull_dose_changes/.test(what)) throw new TypeError('Network request failed');
      const response = await go();
      if (once && /sync_medication_schedule/.test(what)) {
        once = false;
        setClock(b, 3, '12:00');
        await change('11:00');
      }
      return response;
    };
    await b.sync();
    const sql = "SELECT version, part, content FROM plan_revisions WHERE entity = 'schedule' ORDER BY version, part";
    const right = ['1.0 08:00', '2.0 10:00', '2.1 09:00', '3.0 11:00'];
    // Known here before any download.
    assert.deepEqual(plansOf(await b.all(sql)), right);
    assert.deepEqual(plansOf(query(`select version, part, content from public.plan_revisions where user_id = '${user}' and entity = 'schedule' order by version, part`)), right);
  });

  test('both made the same change: the plan kept here doesn’t stand in the way of later ones', async () => {
    const m = await shared();
    const [slot] = (await a.schedule(m.id)).slots;
    const x = { timezoneMode: 'device', startDate: date(0) };
    // A took a way round, which never was in force anywhere else.
    setClock(a, 1, '10:00');
    await a.plan(m.id, [{ slotId: slot.id, localTime: '09:30' }], x);
    for (const [p, at] of [[b, '10:00'], [a, '11:00']]) {
      setClock(p, 2, at);
      await p.plan(m.id, [{ slotId: slot.id, localTime: '09:00' }], x);
    }
    await b.sync();
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.deepEqual(await a.all('SELECT 1 FROM plan_revisions WHERE version IS NULL'), []);
    setClock(b, 4, '12:00');
    await b.plan(m.id, [{ slotId: slot.id, localTime: '10:00' }], x);
    await b.sync();
    setClock(a, 6, '12:30');
    await a.sync();
    assert.equal(await story(a, 6), '0 08:00 missed, 1 08:00 missed, 2 08:00 missed, 3 09:00 missed, 4 09:00 missed, 5 10:00 missed, 6 10:00 missed');
  });

  test('the same change by both, then edited again at once: only the new plan is added there', async () => {
    const m = await shared();
    const [slot] = (await a.schedule(m.id)).slots;
    const change = (p, time) => p.plan(m.id, [{ slotId: slot.id, localTime: time }], { timezoneMode: 'device', startDate: date(0) });
    setClock(a, 1, '10:00');
    await change(a, '09:30');
    setClock(b, 2, '10:00');
    await change(b, '09:00');
    await b.sync();
    setClock(a, 2, '11:00');
    await change(a, '09:00');
    let once = true;
    a.network = async ({ what, go }) => {
      if (/pull_dose_changes/.test(what)) throw new TypeError('Network request failed');
      const response = await go();
      if (once && /^GET medication_schedules/.test(what)) {
        once = false;
        setClock(a, 4, '12:00');
        await change(a, '10:00');
      }
      return response;
    };
    await a.sync();
    assert.equal(once, false);
    assert.deepEqual(
      query(`select version, part, content->'slots'->0->>'time' as time from public.plan_revisions where user_id = '${user}' and entity = 'schedule' order by version, part`).map((r) => `${r.version}.${r.part} ${r.time.slice(0, 5)}`),
      ['1.0 08:00', '2.0 09:00', '3.0 10:00'],
    );
  });

  test('the same change by both, before the next download: what is in force now is known', async () => {
    const m = await shared();
    const [slot] = (await a.schedule(m.id)).slots;
    const change = (p, time) => p.plan(m.id, [{ slotId: slot.id, localTime: time }], { timezoneMode: 'device', startDate: date(0) });
    setClock(a, 1, '10:00');
    await change(a, '09:30');
    await a.edit(m.id, { name: 'Between' });
    setClock(b, 2, '10:00');
    await change(b, '09:00');
    await b.edit(m.id, { name: 'Forte' });
    await b.sync();
    setClock(a, 2, '11:00');
    await change(a, '09:00');
    await a.edit(m.id, { name: 'Forte' });
    a.network = ({ what, go }) => {
      if (/pull_dose_changes/.test(what)) throw new TypeError('Network request failed');
      return go();
    };
    await a.sync();
    setClock(a, 3, '12:00');
    assert.deepEqual((await a.doses.day(date(3))).doses.map((d) => `${d.scheduledLocalTime} ${d.medicationName}`), ['09:00 Forte']);
    // Never in force anywhere but here, so it isn't kept as the server's.
    assert.ok(!(await a.all('SELECT content FROM plan_revisions')).some((r) => /Between|09:30/.test(r.content)));
  });

  test('a phone used for the first time knows the whole past', async () => {
    const m = await shared();
    await say(a, 1, '08:10', taken(1, '08:05'));
    setClock(a, 3, '12:00');
    await a.remove(m.id);
    await a.sync();
    const c = await createPhone(server, user);
    try {
      c.zone = 'UTC';
      setClock(c, 5, '12:00');
      await c.sync();
      assert.equal(await story(c, 5), '0 08:00 missed, 1 08:00 taken, 2 08:00 missed, 3 08:00 missed');
      const [meta] = await c.all('SELECT doses_loaded_at IS NOT NULL AS loaded, tracking_from AS f FROM meta');
      const [there] = query(`select tracking_from from public.dose_sync_state where user_id = '${user}'`);
      assert.deepEqual([meta.loaded, Date.parse(meta.f)], [1, Math.floor(Date.parse(there.tracking_from))]);
    } finally {
      await c.dispose();
    }
  });
});

describe('answers', () => {
  test('offline, corrected and taken back: every answer arrives once, in order', async () => {
    await shared();
    a.network = offline;
    await say(a, 1, '08:10', taken(1, '08:05'));
    await say(a, 1, '08:20', SKIPPED);
    await say(a, 1, '08:30', BACK);
    await say(a, 1, '08:40', taken(1, '08:35', 'with food'));
    assert.equal((await a.sync()).state, 'RETRY_PENDING');
    a.network = online;
    const status = await a.sync();
    assert.deepEqual([status.state, status.waiting], ['SUCCESS', 0]);
    const [r] = records();
    assert.deepEqual([r.status, r.note, r.version, r.medication_name], ['taken', 'with food', 4, 'Testalin']);
    assert.deepEqual(historyThere().map((h) => `${h.version}:${h.to_status}:${h.reason}`), ['1:taken:answer', '2:skipped:correction', '3:pending:correction', '4:taken:answer']);
    setClock(b, 1, '12:00');
    await b.sync();
    const there = await b.doses.get(r.occurrence_id);
    assert.deepEqual([there.dose.state, there.dose.waiting, there.history.length, there.dose.record.takenAt], ['taken', false, 4, new Date(moment(1, '08:35')).toISOString()]);
    assert.deepEqual((await a.doses.get(r.occurrence_id)).history.map((h) => h.version), [1, 2, 3, 4]);
    const madeHere = (p) => p.all('SELECT DISTINCT made_here AS x FROM dose_status_history').then((x) => x.map((y) => y.x));
    assert.deepEqual([await madeHere(a), await madeHere(b)], [[1], [0]]);
  });

  test('more doses than fit in a request', async () => {
    await shared(['06:00', '08:00', '10:00', '12:00', '14:00', '16:00', '18:00']);
    for (let day = 1; day <= 8; day++) {
      setClock(a, day, '23:00');
      for (const d of (await a.doses.day(date(day))).doses) await a.doses.answer(d.occurrenceId, null, SKIPPED);
    }
    a.calls.length = 0;
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.deepEqual([records().length, a.calls.filter((c) => c.endsWith('sync_doses')).length], [56, 2]);
  });

  test('lost responses, of sending and of downloading: nothing twice, nothing missing', async () => {
    await shared();
    for (const day of [1, 2, 3]) await say(a, day, '08:10', taken(day, '08:05'));
    loseAnswer(a, /sync_doses/);
    await a.sync();
    assert.equal(records().length, 3); // They did arrive.
    assert.equal((await waiting(a)).length, 3); // The phone doesn't know.
    loseAnswer(a, /pull_dose_changes/);
    await a.sync();
    a.network = online;
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.deepEqual(historyThere().map((h) => h.version), [1, 1, 1]);
  });

  test('corrected while the first answer is on its way: the correction follows', async () => {
    await shared();
    await say(a, 1, '08:10', SKIPPED);
    let once = true;
    a.network = async ({ what, go }) => {
      const response = await go();
      if (once && /sync_doses/.test(what)) {
        once = false;
        await say(a, 1, '08:11', taken(1, '08:11'));
      }
      return response;
    };
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.deepEqual(historyThere().map((h) => h.to_status), ['skipped', 'taken']);
  });

  test('a phone clock that is ahead: the answer waits until it is true', async () => {
    await shared();
    back(a);
    a.skew = 2 * HOUR;
    const now = new Date(Date.now() + a.skew).toISOString();
    const today = (await a.doses.day(now.slice(0, 10))).doses.concat((await a.doses.today()).doses)[0] ?? (await doseOf(a, 19));
    await a.doses.answer(today.occurrenceId, null, { status: 'taken', takenAt: now, note: null });
    const status = await a.sync();
    assert.deepEqual([records().length, status.failed, status.waiting], [0, 0, 1]);
    const [w] = await waiting(a);
    // Not its fault: however often this happens, it never counts as refused.
    assert.equal((await a.all('SELECT attempts FROM outbox'))[0].attempts, 0);
    assert.ok(Date.parse(w.later) > Date.now() + a.skew);
  });

  test('its medicine can’t be sent yet: the dose isn’t tried, and follows later', async () => {
    setClock(a, 0, '07:00');
    await a.sync();
    const m = await a.add();
    await a.plan(m.id, ['08:00'], { timezoneMode: 'device', startDate: date(0) });
    await a.doses.today();
    await say(a, 0, '08:10', SKIPPED);
    a.network = ({ what, go }) => (/medications/.test(what) ? new Response('{}', { status: 500 }) : go());
    a.calls.length = 0;
    await a.sync();
    assert.ok(a.calls.length > 0 && !a.calls.some((c) => c.endsWith('sync_doses')));
    a.network = online;
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.equal(records().length, 1);
  });

  test('refused for now: waits before the next try, but “Sync now” doesn’t', async () => {
    await shared();
    await say(a, 1, '08:10', SKIPPED);
    const [{ id }] = await a.all('SELECT occurrence_id AS id FROM dose_logs');
    a.network = async ({ what, go }) =>
      /sync_doses/.test(what)
        ? new Response(JSON.stringify([{ occurrence_id: id, result: 'refused', why: 'no_medication', dose: null }]), { status: 200 })
        : go();
    await a.sync();
    a.calls.length = 0;
    await a.engine.request();
    assert.ok(a.calls.length > 0 && !a.calls.some((c) => c.endsWith('sync_doses')));
    await a.sync();
    assert.equal(a.calls.filter((c) => c.endsWith('sync_doses')).length, 1);
    a.network = online;
    assert.equal((await a.sync()).state, 'SUCCESS');
  });

  test('a copy older than the one here, as from a restored server, doesn’t replace it', async () => {
    await shared();
    await say(a, 1, '08:10', SKIPPED);
    let page = null;
    a.network = async ({ what, go }) => {
      const response = await go();
      if (/pull_dose_changes/.test(what)) page = await response.clone().json();
      return response;
    };
    await a.sync();
    assert.equal(page.items.filter((x) => x.kind === 'dose').length, 1);
    a.network = online;
    await say(a, 1, '08:20', taken(1, '08:15'));
    await a.sync();
    a.network = ({ what, go }) => (/pull_dose_changes/.test(what) ? new Response(JSON.stringify({ ...page, last: 9999 }), { status: 200 }) : go());
    await a.sync();
    const { dose, history } = await a.doses.get(records()[0].occurrence_id);
    assert.deepEqual([dose.state, history.length], ['taken', 2]);
  });

  test('an answer that leaves a dose out ends the run; the dose waits', async () => {
    await shared();
    await say(a, 1, '08:10', SKIPPED);
    a.network = ({ what, go }) => (/sync_doses/.test(what) ? new Response('[]', { status: 200 }) : go());
    a.calls.length = 0;
    const status = await a.sync();
    assert.deepEqual([status.stopped, status.waiting, a.calls.filter((c) => c.endsWith('sync_doses')).length], ['server', 1, 1]);
    a.network = online;
    assert.equal((await a.sync()).state, 'SUCCESS');
  });

  test('what the server refuses is kept and reported without details', async () => {
    await shared();
    await say(a, 1, '08:10', SKIPPED);
    a.network = async ({ what, go }) => {
      if (!/sync_doses/.test(what)) return go();
      const [x] = await a.all('SELECT occurrence_id AS id FROM dose_logs');
      return new Response(JSON.stringify([{ occurrence_id: x.id, result: 'refused', why: 'invalid', dose: null }]), { status: 200 });
    };
    const status = await a.sync();
    assert.deepEqual([status.state, status.failed, (await waiting(a))[0].error], ['FAILED', 1, 'invalid']);
    assert.deepEqual(a.reports, [{ event: 'sync_refused', kind: 'invalid', entity: 'dose' }]);
    a.network = online;
    await say(a, 1, '08:20', taken(1, '08:15'));
    assert.equal((await a.sync()).state, 'SUCCESS');
  });
});

describe('two people’s answers', () => {
  /** A says it was taken, B that it was skipped, both offline. A is first. */
  const clash = async (mine = SKIPPED, theirs = taken(1, '08:05')) => {
    await shared();
    await say(a, 1, '08:10', theirs);
    await say(b, 1, '08:20', mine);
    await a.sync();
    await b.sync();
    return records()[0].occurrence_id;
  };

  test('A: taken here, skipped there: a question, nothing changed until then', async () => {
    const id = await clash();
    assert.deepEqual([records()[0].status, records()[0].version], ['taken', 1]);
    const { dose } = await b.doses.get(id);
    assert.deepEqual([dose.state, dose.question, (await b.engine.status()).conflicts], ['skipped', true, 1]);
    b.calls.length = 0;
    assert.equal((await b.sync()).state, 'CONFLICT'); // Still there, and not sent.
    assert.ok(!b.calls.some((c) => c.endsWith('sync_doses')));
    assert.equal(records()[0].version, 1);
  });

  for (const [keep, state] of [['mine', 'skipped'], ['theirs', 'taken']]) {
    test(`keep ${keep}: both phones agree, and the other answer is in the history`, async () => {
      const id = await clash();
      await decide(b, keep);
      const decided = await b.doses.get(id);
      assert.equal(decided.dose.state, state);
      // What wasn't chosen can be seen before it is sent, too.
      assert.deepEqual(decided.history.at(-1).notKept.map((n) => [n.by, n.status]), [keep === 'mine' ? ['server', 'taken'] : ['device', 'skipped']]);
      assert.equal((await b.sync()).state, 'SUCCESS');
      setClock(a, 2, '07:00');
      await a.sync();
      for (const p of [a, b]) {
        const { dose, history } = await p.doses.get(id);
        assert.deepEqual([dose.state, dose.question, dose.waiting, dose.corrected], [state, false, false, true]);
        assert.deepEqual(history.map((h) => [h.version, h.toStatus, h.reason]), [[1, 'taken', 'answer'], [2, state, 'conflict']]);
        assert.deepEqual(history[1].notKept.map((n) => [n.by, n.status]), [keep === 'mine' ? ['server', 'taken'] : ['device', 'skipped']]);
      }
    });
  }

  test('taken on both at different times is a question too', async () => {
    const id = await clash(taken(1, '08:15'));
    assert.equal((await b.doses.get(id)).dose.question, true);
  });

  test('the same answer on both: no question', async () => {
    await clash(taken(1, '08:05'));
    assert.deepEqual([await questions(b), await waiting(b), records()[0].version], [[], [], 1]);
  });

  test('both ended on the same answer: no question, and the one before it is kept', async () => {
    await shared();
    await say(a, 1, '08:10', SKIPPED);
    await say(b, 1, '08:20', taken(1, '08:20'));
    await say(b, 1, '08:25', SKIPPED);
    await a.sync();
    assert.equal((await b.sync()).state, 'SUCCESS');
    const last = historyThere().at(-1);
    assert.deepEqual([last.to_status, last.reason, last.not_kept.map((n) => n.status)], ['skipped', 'conflict', ['taken']]);
  });

  test('E: the same dose corrected on both', async () => {
    await shared();
    await say(a, 1, '08:10', taken(1, '08:05'));
    await a.sync();
    setClock(b, 1, '09:00');
    await b.sync();
    await say(a, 1, '09:10', SKIPPED);
    await say(b, 1, '09:20', taken(1, '08:30'));
    await a.sync();
    await b.sync();
    assert.equal((await questions(b)).length, 1);
    assert.deepEqual(historyThere().map((h) => h.to_status), ['taken', 'skipped']);
    await decide(b, 'mine');
    await b.sync();
    assert.deepEqual(historyThere().map((h) => h.to_status), ['taken', 'skipped', 'taken']);
  });

  test('changed there again after the decision: asked again for mine, accepted for theirs', async () => {
    for (const keep of ['mine', 'theirs']) {
      user = createUser(server);
      await a.dispose();
      await b.dispose();
      [a, b] = [await createPhone(server, user), await createPhone(server, user)];
      const id = await clash();
      await decide(b, keep);
      await say(a, 1, '08:40', taken(1, '08:06'));
      await a.sync();
      await b.sync();
      assert.equal((await questions(b)).length, keep === 'mine' ? 1 : 0, keep);
      await decide(b, 'mine');
      await b.sync();
      const { dose, history } = await b.doses.get(id);
      assert.equal(dose.state, keep === 'mine' ? 'skipped' : 'taken');
      // The answer given here first is recorded either way.
      assert.ok(history.some((h) => h.toStatus === 'skipped' || h.notKept?.some((n) => n.status === 'skipped')), keep);
      assert.deepEqual(await waiting(b), []);
    }
  });

  test('a choice made about an old version does nothing', async () => {
    const id = await clash();
    const result = await decideQuestion(b.db, { id, serverVersion: 7, keep: 'mine' }, { at: new Date().toISOString(), newId: randomUUID });
    assert.deepEqual([result, (await questions(b)).length], ['changed', 1]);
  });

  test('asked twice about one dose: every answer given here is still in the history', async () => {
    await shared();
    await say(a, 1, '08:10', taken(1, '08:05'));
    await say(b, 1, '08:20', SKIPPED);
    await say(b, 1, '08:25', taken(1, '08:15'));
    await a.sync();
    await b.sync();
    await decide(b, 'mine');
    await say(a, 1, '08:40', taken(1, '08:06'));
    await a.sync();
    await b.sync();
    assert.equal((await questions(b)).length, 1);
    await decide(b, 'mine');
    await b.sync();
    assert.ok(historyThere().at(-1).not_kept.some((n) => n.by === 'device' && n.status === 'skipped'));
  });

  test('answered again while the question is open: the newest is what is asked about', async () => {
    const id = await clash();
    await say(b, 1, '08:50', taken(1, '08:45'));
    await b.sync();
    assert.equal((await b.doses.get(id)).dose.question, true);
    await decide(b, 'mine');
    await b.sync();
    const last = historyThere().at(-1);
    assert.deepEqual([last.to_status, last.not_kept.map((n) => `${n.by} ${n.status}`)], ['taken', ['server taken', 'device skipped']]);
  });
});

describe('medicines that change meanwhile', () => {
  test('D: deleted there: the dose arrives, and can be corrected', async () => {
    const m = await shared();
    setClock(b, 1, '08:30');
    await b.remove(m.id);
    await b.sync();
    await say(a, 1, '08:10', taken(1, '08:05'));
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.equal(records()[0].status, 'taken');
    await say(a, 1, '09:00', SKIPPED);
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.equal(records()[0].status, 'skipped');
  });

  test('renamed there while a dose waits here: both are saved, the dose under its old name', async () => {
    const m = await shared();
    await say(a, 1, '08:10', SKIPPED);
    setClock(b, 1, '07:00');
    await b.edit(m.id, { name: 'Renamed' });
    await b.sync();
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.deepEqual([records()[0].medication_name, (await a.medications.get(m.id)).name], ['Testalin', 'Renamed']);
  });

  test('a question about the medicine doesn’t hold its doses back', async () => {
    const m = await shared();
    await say(a, 1, '08:10', SKIPPED);
    await a.edit(m.id, { name: 'Mine' });
    await b.edit(m.id, { name: 'Theirs' });
    await b.sync();
    const status = await a.sync();
    assert.deepEqual([status.state, records().length], ['CONFLICT', 1]);
  });

  test('added, taken and deleted before it was ever sent: medicine, dose and deletion all arrive', async () => {
    setClock(a, 0, '07:00');
    await a.sync();
    a.network = offline;
    const m = await a.add();
    await a.plan(m.id, ['08:00'], { timezoneMode: 'device', startDate: date(0) });
    await a.doses.today();
    await say(a, 1, '08:10', SKIPPED);
    setClock(a, 2, '12:00');
    await a.remove(m.id);
    assert.deepEqual(await a.medications.list(), []);
    a.network = online;
    assert.equal((await a.sync()).state, 'SUCCESS');
    const [there] = query(`select deleted_at is not null as deleted from public.medications where id = '${m.id}'`);
    assert.deepEqual([there.deleted, records().length], [true, 1]);
    assert.equal((await a.medications.list()).length, 0);
  });

  test('archived before it was deleted, and never sent: the dose arrives all the same', async () => {
    setClock(a, 0, '07:00');
    await a.sync();
    const m = await a.add();
    await a.plan(m.id, ['08:00'], { timezoneMode: 'device', startDate: date(0) });
    await a.doses.today();
    await say(a, 1, '08:10', SKIPPED);
    await a.archive(m.id);
    await a.remove(m.id);
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.equal(records().length, 1);
  });

  test('the same without a dose leaves no trace', async () => {
    await a.sync();
    const m = await a.add();
    await a.remove(m.id);
    await a.sync();
    assert.deepEqual(query(`select id from public.medications where user_id = '${user}'`), []);
  });
});

describe('interrupted', () => {
  test('ended at every request in turn: everything arrives once', async () => {
    await shared(['08:00', '20:00']);
    for (const day of [1, 2, 3]) {
      await say(a, day, '08:10', taken(day, '08:05'));
      await say(a, day, '20:10', SKIPPED, '20:00');
    }
    for (const when of ['before', 'after']) {
      for (let at = 1; at <= 6; at++) {
        let n = 0;
        let killed = null;
        a.network = async ({ go }) => {
          const last = ++n === at;
          if (last && when === 'before') killed = a.kill();
          const response = await go();
          if (last && when === 'after') killed = a.kill();
          return response;
        };
        await a.engine.request({ now: true });
        await killed;
        a.network = online;
        await say(a, 3, '21:00', at % 2 ? taken(3, '20:30') : SKIPPED, '20:00');
      }
    }
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.equal(records().length, 6);
    const history = historyThere();
    assert.equal(new Set(history.map((h) => h.answer_id)).size, history.length);
    assert.equal(history.length, 5 + 13);
  });

  test('a first download in pages, ended in the middle, goes on from there', async () => {
    await shared(['08:00', '20:00']);
    for (let day = 1; day <= 9; day++) await say(a, day, '08:10', taken(day, '08:05'));
    await a.sync();
    const c = await createPhone(server, user);
    try {
      c.zone = 'UTC';
      setClock(c, 10, '07:00');
      const positions = [];
      // Small pages, and the app ends after every one of them.
      const small = async ({ what, body, go, signal }) => {
        if (!/pull_dose_changes/.test(what)) return go();
        positions.push(JSON.parse(body).p_after);
        const r = await fetch(`${server.url}/rpc/pull_dose_changes`, {
          method: 'POST', signal, headers: { authorization: `Bearer ${server.token(user)}`, 'content-type': 'application/json' },
          body: JSON.stringify({ p_after: JSON.parse(body).p_after, p_limit: 3 }),
        });
        return r;
      };
      for (let i = 0; i < 30; i++) {
        let killed = null;
        let pages = 0;
        c.network = async (call) => {
          if (/pull_dose_changes/.test(call.what) && ++pages === 2) killed = c.kill();
          return small(call);
        };
        await c.engine.request({ now: true });
        if (!killed) break;
        await killed;
      }
      assert.ok(positions.length > 4 && positions.every((p, i) => i === 0 || p >= positions[i - 1]), positions.join());
      c.network = online;
      await c.sync();
      setClock(a, 10, '07:00');
      assert.equal(await story(c, 9), await story(a, 9));
    } finally {
      await c.dispose();
    }
  });

  test('another account in the middle of an upload: each keeps its own', async () => {
    await shared();
    await say(a, 1, '08:10', SKIPPED);
    const other = createUser(server);
    a.network = async ({ what, go }) => {
      if (/sync_doses/.test(what)) a.session = () => ({ userId: other, token: server.token(other) });
      return go();
    };
    await a.sync();
    assert.equal(records().length, 1);
    await say(a, 1, '09:00', taken(1, '08:30'));
    const status = await a.sync();
    assert.equal(status.stopped, 'auth');
    assert.deepEqual(query(`select 1 from public.dose_logs where user_id = '${other}'`), []);
    assert.equal((await waiting(a)).length, 1);
  });

  test('someone else’s download is refused whole', async () => {
    await shared();
    a.network = async ({ what, go }) => {
      const response = await go();
      if (!/pull_dose_changes/.test(what)) return response;
      const data = await response.json();
      return new Response(JSON.stringify({ ...data, user_id: randomUUID(), next: 999, last: 999 }), { status: 200 });
    };
    assert.equal((await a.sync()).stopped, 'server');
    assert.ok((await a.all('SELECT dose_position AS p FROM meta'))[0].p < 999);
  });

  test('a server set back to an older backup: downloaded again from the start', async () => {
    await shared();
    await say(a, 1, '08:10', SKIPPED);
    await a.sync();
    await a.db.write((w) => w.run('UPDATE meta SET dose_position = 5000'));
    assert.equal((await a.sync()).state, 'SUCCESS');
    const [{ n }] = query(`select last_change as n from public.dose_sync_state where user_id = '${user}'`);
    assert.equal((await a.all('SELECT dose_position AS p FROM meta'))[0].p, n);
  });
});

// ---- At random --------------------------------------------------------------------------

/** Repeatable random numbers (mulberry32). */
const numbers = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

test('two phones at random, with lost requests and crashes: they agree, and no answer disappears', async () => {
  const seeds = process.env.SEED ? [Number(process.env.SEED)] : Array.from({ length: RUNS }, (_, i) => i + 1);
  let asked = 0;
  for (const seed of seeds) {
    const rnd = numbers(seed);
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    user = createUser(server);
    server.sql(`update public.profiles set home_timezone = 'UTC' where id = '${user}'`);
    const phones = [await createPhone(server, user, { random: rnd }), await createPhone(server, user, { random: rnd })];
    const given = [];
    try {
      for (const p of phones) p.zone = 'UTC';
      [a, b] = [a, b].map((x) => x); // The pair of this test is made here; the outer one stays unused.
      const m = await (async () => {
        const [p, q] = phones;
        setClock(p, 0, '07:00');
        await p.sync();
        const added = await p.add();
        await p.plan(added.id, ['08:00', '20:00'], { timezoneMode: 'device', startDate: date(0) });
        await p.doses.today();
        await p.sync();
        setClock(q, 0, '07:30');
        await q.sync();
        return added;
      })();
      let clock = moment(0, '12:00');
      for (let i = 0; i < 45; i++) {
        clock += Math.floor(rnd() * 14) * HOUR;
        if (clock > Date.now() - DAY) break;
        const p = pick(phones);
        p.skew = clock + Math.floor(rnd() * HOUR) - Date.now();
        const now = () => new Date(Date.now() + p.skew).toISOString();
        const r = rnd();
        try {
          if (r < 0.5) {
            const day = Math.max(0, Math.floor((clock - start) / DAY) - Math.floor(rnd() * 3));
            const d = pick((await p.doses.day(date(day))).doses);
            if (!d) continue;
            const answer = pick([SKIPPED, BACK, { status: 'taken', takenAt: new Date(Math.min(Date.parse(d.scheduledAt) + Math.floor(rnd() * 1e7), Date.now() + p.skew)).toISOString(), note: null }]);
            const seen = d.record && { status: d.record.status, takenAt: d.record.takenAt, note: d.record.note };
            await p.doses.answer(d.occurrenceId, seen, answer);
            given.push({ id: d.occurrenceId, ...answer });
          } else if (r < 0.62) {
            const s = await p.schedule(m.id);
            if (s && rnd() < 0.4) await p.schedules.setActive(s, !s.isActive);
            else if (s) await p.plan(m.id, s.slots.map((x, k) => ({ slotId: x.id, localTime: k === 0 ? `0${5 + Math.floor(rnd() * 5)}:00` : x.localTime })), { timezoneMode: 'device', startDate: date(0) });
          } else if (r < 0.67) await p.edit(m.id, { name: `Name ${i}` });
          else if (r < 0.75) await decide(p, pick(['mine', 'theirs']));
          else {
            const trouble = rnd() < 0.6;
            let killed = null;
            p.network = async ({ go }) => {
              if (trouble && rnd() < 0.12) throw new TypeError('Network request failed');
              const response = await go();
              if (trouble && rnd() < 0.12) throw new TypeError('Network request failed');
              if (trouble && !killed && rnd() < 0.06) killed = p.kill();
              return response;
            };
            await p.engine.request({ now: true });
            await killed;
            p.network = online;
            asked += (await questions(p)).length;
          }
        } catch (e) {
          if (!['conflict', 'same', 'nothing-to-take-back', 'future', 'too-early', 'not-found', 'invalid'].includes(e.kind)) throw e;
        }
        assert.deepEqual(await p.all('PRAGMA foreign_key_check'), []);
        assert.ok(now());
      }
      for (let i = 0; ; i++) {
        assert.ok(i < 25, 'the phones never agree');
        let quiet = true;
        for (const p of phones) {
          back(p);
          const { changes } = p;
          const status = await p.sync();
          quiet &&= status.state === 'SUCCESS' && p.changes === changes;
          await decide(p, pick(['mine', 'theirs']));
          for (const c of await p.all("SELECT entity_type AS entity, entity_id AS id, server_version AS serverVersion FROM conflicts WHERE entity_type <> 'dose'")) {
            await resolveConflict(p.db, { ...c, choice: pick(['mine', 'theirs']) }, { at: new Date().toISOString(), newId: randomUUID });
          }
        }
        if (quiet) break;
      }
      // Every phone shows the same past, whatever each of them thought on the way.
      assert.equal(await story(phones[0], 19), await story(phones[1], 19));
      const full = (p) => p.all('SELECT occurrence_id, status, version FROM dose_logs ORDER BY occurrence_id');
      assert.deepEqual(await full(phones[0]), await full(phones[1]));
      assert.deepEqual(await full(phones[0]), query(`select occurrence_id, status, version from public.dose_logs where user_id = '${user}' order by occurrence_id`));
      for (const p of phones) assert.deepEqual(p.reports, []);
      // Every answer anyone gave is in the history, as one that stood or as one that didn't.
      const history = historyThere();
      const key = (status, at) => `${status} ${at ? Date.parse(at) : ''}`;
      for (const g of given) {
        const of = history.filter((h) => h.occurrence_id === g.id);
        const found = of.some((h) => key(h.to_status, h.to_taken_at) === key(g.status, g.takenAt) || h.not_kept?.some((n) => key(n.status, n.taken_at) === key(g.status, g.takenAt)));
        assert.ok(found, `lost: ${JSON.stringify(g)}`);
      }
      assert.deepEqual(query(`select 1 from public.dose_logs d where user_id = '${user}' and version <> (select count(*) from public.dose_status_history h where h.user_id = d.user_id and h.occurrence_id = d.occurrence_id)`), []);
    } catch (e) {
      console.error(`SEED=${seed}`);
      throw e;
    } finally {
      for (const p of phones) await p.dispose();
    }
  }
  if (!process.env.SEED) assert.ok(asked > RUNS / 5, `too few questions to prove anything: ${asked}`);
});
