/**
 * The whole way from a change on a phone to the server and other phones, with
 * real requests against a disposable server. Needs Docker. Fictional data only.
 * From apps/mobile: pnpm test:sync
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';

import { startLocalServer } from '../../../../supabase/tests/local-server.mjs';
import { createPhone, createUser, loseAnswer, offline, online } from './phone.mjs';

let server;
before(async () => {
  server = await startLocalServer();
  await server.startApi();
  assert.ok(server.url.startsWith('http://127.0.0.1:')); // Never a real project.
});
after(() => server?.stop());

let user, a, b;
beforeEach(async () => {
  user = createUser(server);
  a = await createPhone(server, user);
  b = await createPhone(server, user);
  await a.sync();
  await b.sync();
});
afterEach(async () => {
  await a.dispose();
  await b.dispose();
});

const query = (sql) => JSON.parse(server.sql(`select coalesce(json_agg(x), '[]') from (${sql}) x;`));
const onServer = (id) => query(`select * from public.medications where id = '${id}'`)[0];
const scheduleOnServer = (id) =>
  query(`select s.*, (select json_agg(t order by t.local_time) from public.schedule_slots t where t.schedule_id = s.id and t.deleted_at is null) as slots
         from public.medication_schedules s where s.medication_id = '${id}' and s.deleted_at is null`)[0];

describe('one phone', () => {
  test('a first sync on an empty account', async () => {
    assert.deepEqual(await a.medications.list(), []);
    assert.deepEqual(await a.engine.status(), {
      state: 'SUCCESS', waiting: 0, conflicts: 0, failed: 0, stopped: null, lastSyncAt: (await a.engine.status()).lastSyncAt,
    });
  });

  test('medicine and schedule made offline arrive once, dated from when they were made', async () => {
    a.network = offline;
    a.skew = -3 * 3_600_000; // Three hours ago.
    const m = await a.add();
    const s = await a.plan(m.id, ['08:00', '20:00']);
    a.skew = 0;
    assert.equal((await a.sync()).state, 'RETRY_PENDING');
    a.network = online;
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.equal(onServer(m.id).name, 'Testalin');
    const there = scheduleOnServer(m.id);
    assert.equal(there.id, s.id);
    assert.equal(Date.parse(there.effective_from), Date.parse(s.effectiveFrom));
    assert.deepEqual(there.slots.map((x) => x.id), s.slots.map((x) => x.id));
    assert.deepEqual(await a.waiting(), []);
  });

  test('every kind of change, one after another', async () => {
    const m = await a.add();
    await a.plan(m.id, ['08:00', '14:00']);
    await a.sync();
    await a.edit(m.id, { notes: 'with food', dosageAmount: 0.125 });
    const [first] = (await a.schedule(m.id)).slots;
    await a.plan(m.id, [{ slotId: first.id, localTime: '08:30' }, '22:00'], { frequencyType: 'weekly', daysOfWeek: [1, 5] });
    await a.sync();
    assert.deepEqual([onServer(m.id).notes, onServer(m.id).dosage_amount], ['with food', 0.125]);
    assert.deepEqual(scheduleOnServer(m.id).slots.map((x) => x.local_time), ['08:30:00', '22:00:00']);
    assert.deepEqual(scheduleOnServer(m.id).days_of_week, [1, 5]);
    await a.archive(m.id);
    await a.sync();
    assert.deepEqual([onServer(m.id).is_active, scheduleOnServer(m.id).is_active], [false, false]);
    await a.archive(m.id, false);
    await a.schedules.setActive(await a.schedule(m.id), true);
    await a.sync();
    assert.deepEqual([onServer(m.id).is_active, scheduleOnServer(m.id).is_active], [true, true]);
    await a.remove(m.id);
    await a.sync();
    assert.ok(onServer(m.id).deleted_at);
    assert.equal(scheduleOnServer(m.id), undefined);
    assert.deepEqual([await a.waiting(), await a.conflicts()], [[], []]);
  });

  test('two times swapped by several edits', async () => {
    const m = await a.add();
    const [x, y] = (await a.plan(m.id, ['08:00', '09:00'])).slots;
    await a.sync();
    const row = (id, localTime) => ({ slotId: id, localTime });
    await a.plan(m.id, [row(y.id, '09:00'), row(x.id, '10:00')]);
    await a.plan(m.id, [row(y.id, '08:00'), row(x.id, '10:00')]);
    await a.plan(m.id, [row(y.id, '08:00'), row(x.id, '09:00')]);
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.deepEqual(scheduleOnServer(m.id).slots.map((s) => [s.local_time, s.id]), [['08:00:00', y.id], ['09:00:00', x.id]]);
  });

  test('an answer that never came back: no duplicate, no question', async () => {
    const m = await a.add();
    await a.plan(m.id, ['08:00']);
    for (const pattern of [/^POST medications/, /sync_medication_schedule/]) {
      loseAnswer(a, pattern);
      assert.equal((await a.sync()).stopped, 'offline');
    }
    a.network = online;
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.equal(query(`select id from public.medications where user_id = '${user}'`).length, 1);
    assert.equal(scheduleOnServer(m.id).version, 1);
  });

  test('a lost archive answer, then more changes to the schedule', async () => {
    const m = await a.add();
    await a.plan(m.id, ['08:00']);
    await a.sync();
    await a.archive(m.id);
    loseAnswer(a, /^PATCH medications/);
    await a.sync();
    a.network = online;
    await a.archive(m.id, false);
    await a.plan(m.id, ['09:00']);
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.equal(onServer(m.id).is_active, true);
    assert.deepEqual(scheduleOnServer(m.id).slots.map((s) => s.local_time), ['09:00:00']);
    assert.equal(scheduleOnServer(m.id).is_active, false); // Restoring doesn't resume.
  });

  test('edited while the upload is on its way: the newer edit follows', async () => {
    const m = await a.add();
    let once = true;
    a.network = async ({ what, go }) => {
      const response = await go();
      if (once && /^POST medications/.test(what)) {
        once = false;
        await a.edit(m.id, { notes: 'typed meanwhile' });
      }
      return response;
    };
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.equal(onServer(m.id).notes, 'typed meanwhile');
    assert.equal((await a.medications.get(m.id)).notes, 'typed meanwhile');
  });

  test('deleted while its create is unanswered', async () => {
    const m = await a.add();
    loseAnswer(a, /^POST medications/);
    await a.sync();
    a.network = online;
    await a.remove(m.id);
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.ok(onServer(m.id).deleted_at);
  });

  test('killed at every request in turn: the next start finishes the work', async () => {
    for (let stopAt = 1; ; stopAt++) {
      const m = await a.add({ name: `Killed at ${stopAt}` });
      await a.plan(m.id, ['08:00']);
      await a.archive(m.id);
      let n = 0;
      let killed;
      a.network = async ({ go }) => {
        const response = await go();
        if (++n === stopAt) killed = a.kill(); // The server has it; the phone never hears.
        return response;
      };
      await a.engine.request({ now: true });
      await killed;
      a.network = online;
      assert.equal((await a.sync()).state, 'SUCCESS', `request ${stopAt}`);
      assert.deepEqual([onServer(m.id).is_active, scheduleOnServer(m.id).is_active, onServer(m.id).version], [false, false, 2]);
      assert.deepEqual(await a.conflicts(), []);
      if (n < stopAt) {
        assert.ok(stopAt > 4);
        break;
      }
    }
  });

  test('what the server refuses is kept and shown, and an edit sends it again', async () => {
    const m = await a.add({ name: 'Too long for the server' });
    // The phone's own checks are the same, so the difference has to be forced.
    server.sql(`alter table public.medications add constraint test_only check (name <> 'Too long for the server');`);
    try {
      const status = await a.sync();
      assert.deepEqual([status.state, status.failed, status.stopped], ['FAILED', 1, null]);
      assert.deepEqual(await a.waiting(), [{ t: 'medication', op: 'CREATE', state: 'failed', error: 'invalid' }]);
      assert.deepEqual(a.reports, [{ event: 'sync_refused', kind: 'invalid', entity: 'medication' }]);
      assert.equal((await a.medications.get(m.id)).name, 'Too long for the server');
      const other = await a.add(); // Others aren't held back.
      await a.edit(m.id, { name: 'Better' });
      assert.equal((await a.sync()).state, 'SUCCESS');
      assert.deepEqual([onServer(m.id).name, onServer(other.id).name], ['Better', 'Testalin']);
    } finally {
      server.sql('alter table public.medications drop constraint test_only;');
    }
  });
});

describe('two phones', () => {
  /** A medicine with a schedule that both phones have. */
  const shared = async (times = ['08:00']) => {
    const m = await a.add();
    await a.plan(m.id, times);
    await a.sync();
    await b.sync();
    return m.id;
  };

  test('a change reaches the other phone, with the same ids', async () => {
    const id = await shared(['08:00', '20:00']);
    assert.deepEqual(await b.schedule(id), { ...(await a.schedule(id)), version: (await b.schedule(id)).version });
    const before = b.changes;
    await b.sync();
    assert.equal(b.changes, before); // Nothing new: nobody is disturbed.
    await a.remove(id);
    await a.sync();
    await b.sync();
    assert.deepEqual(await b.medications.list(), []);
    assert.equal(b.changes, before + 1);
  });

  test('both edited: both versions are kept until the user decides', async () => {
    for (const choice of ['theirs', 'mine']) {
      const id = await shared();
      await a.edit(id, { notes: 'from a' });
      await a.sync();
      await b.edit(id, { notes: 'from b' });
      const status = await b.sync();
      assert.deepEqual([status.state, status.conflicts], ['CONFLICT', 1]);
      assert.equal((await b.medications.get(id)).notes, 'from b');
      assert.equal(onServer(id).notes, 'from a');
      await b.sync(); // Asking again changes nothing.
      assert.equal(onServer(id).notes, 'from a');
      await b.decide(choice);
      assert.equal((await b.sync()).state, 'SUCCESS');
      await a.sync();
      const expected = choice === 'mine' ? 'from b' : 'from a';
      assert.deepEqual([onServer(id).notes, (await a.medications.get(id)).notes, (await b.medications.get(id)).notes], [expected, expected, expected]);
    }
  });

  test('changed again just after the decision: asked again, nothing forced', async () => {
    const id = await shared();
    await a.edit(id, { notes: 'one' });
    await a.sync();
    await b.edit(id, { notes: 'mine' });
    await b.sync();
    await b.decide('mine');
    await a.edit(id, { notes: 'two' });
    await a.sync();
    assert.equal((await b.sync()).state, 'CONFLICT');
    assert.equal(onServer(id).notes, 'two');
  });

  test('schedule edited on both', async () => {
    const id = await shared();
    await a.plan(id, ['07:00']);
    await a.sync();
    await b.plan(id, ['10:00', '22:00']);
    assert.equal((await b.sync()).state, 'CONFLICT');
    assert.deepEqual(await b.times(id), ['10:00', '22:00']);
    await b.decide('theirs');
    assert.equal((await b.sync()).state, 'SUCCESS');
    assert.deepEqual(await b.times(id), ['07:00']);
  });

  test('both added a schedule: one is kept', async () => {
    const m = await a.add();
    await a.sync();
    await b.sync();
    await a.plan(m.id, ['07:00']);
    await a.sync();
    await b.plan(m.id, ['10:00']);
    const status = await b.sync();
    assert.equal(status.state, 'CONFLICT');
    assert.equal((await b.conflicts())[0].kind, 'second_schedule');
    await b.decide('mine');
    assert.equal((await b.sync()).state, 'SUCCESS');
    await a.sync();
    assert.deepEqual([await a.times(m.id), await b.times(m.id)], [['10:00'], ['10:00']]);
  });

  test('edited here, deleted there: kept as a new one', async () => {
    const id = await shared();
    await a.remove(id);
    await a.sync();
    await b.plan(id, ['09:00']); // Only the schedule was changed.
    assert.equal((await b.sync()).state, 'CONFLICT');
    await b.decide('mine');
    assert.equal((await b.sync()).state, 'SUCCESS');
    await a.sync();
    const [m] = await a.medications.list();
    assert.notEqual(m.id, id);
    assert.deepEqual(await a.times(m.id), ['09:00']);
  });

  test('a schedule added here for a medicine archived there ends up paused, unasked', async () => {
    const m = await a.add();
    await a.sync();
    await b.sync();
    await a.archive(m.id);
    await a.sync();
    await b.plan(m.id, ['09:00']);
    assert.equal((await b.sync()).state, 'SUCCESS');
    assert.deepEqual([scheduleOnServer(m.id).is_active, (await b.schedule(m.id)).isActive], [false, false]);
  });

  test('a schedule added here for a medicine deleted there: asked', async () => {
    const m = await a.add();
    await a.sync();
    await b.sync();
    await a.remove(m.id);
    await a.sync();
    await b.plan(m.id, ['09:00']);
    assert.equal((await b.sync()).state, 'CONFLICT');
    await b.decide('theirs');
    assert.equal((await b.sync()).state, 'SUCCESS');
    assert.deepEqual(await b.medications.list(), []);
  });
});

describe('trouble', () => {
  test('offline: work goes on, retries get slower, and reconnecting finishes it', async () => {
    a.session = () => 'offline';
    const m = await a.add();
    a.timers.length = 0;
    for (let i = 0; i < 4; i++) assert.equal((await a.sync()).state, 'RETRY_PENDING');
    assert.equal((await a.medications.get(m.id)).name, 'Testalin');
    assert.ok(a.timers[3] > a.timers[0], String(a.timers));
    a.session = () => ({ userId: user, token: server.token(user) });
    assert.equal((await a.sync()).state, 'SUCCESS');
  });

  test('an expired token is renewed once, and the sync goes on', async () => {
    const asked = [];
    a.session = (renew) => {
      asked.push(renew);
      return { userId: user, token: server.token(user, renew ? 3600 : -3600) };
    };
    const m = await a.add();
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.deepEqual(asked, [false, true]);
    assert.ok(onServer(m.id));
  });

  test('a session the server refuses: paused, nothing lost, nothing counted as failed', async () => {
    const m = await a.add();
    a.timers.length = 0;
    a.session = () => ({ userId: user, token: server.token(user, -3600) });
    const status = await a.sync();
    assert.deepEqual([status.state, status.stopped, status.failed, status.waiting], ['RETRY_PENDING', 'auth', 0, 1]);
    assert.deepEqual(a.timers, []); // Waiting doesn't help; signing in does.
    a.session = () => 'auth';
    assert.equal((await a.sync()).stopped, 'auth');
    a.session = () => ({ userId: user, token: server.token(user) });
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.ok(onServer(m.id));
  });

  test('a session of someone else never touches this phone’s data', async () => {
    const stranger = createUser(server);
    const m = await a.add();
    a.calls.length = 0;
    a.session = () => ({ userId: stranger, token: server.token(stranger) });
    assert.equal((await a.sync()).stopped, 'auth');
    assert.deepEqual(a.calls, []);
    // Nor if the app mixed up who is signed in: the token itself is looked at.
    a.session = () => ({ userId: user, token: server.token(stranger) });
    assert.equal((await a.sync()).stopped, 'auth');
    a.session = () => ({ userId: user, token: 'damaged' });
    assert.equal((await a.sync()).stopped, 'auth');
    assert.deepEqual([a.calls, onServer(m.id), (await a.waiting()).length], [[], undefined, 1]);
  });

  test('a switch of account during an upload: it keeps its own token, and its answer goes nowhere', async () => {
    const m = await a.add();
    let stopping;
    a.network = async ({ what, go }) => {
      if (/^POST medications/.test(what)) {
        a.session = () => ({ userId: 'someone else', token: 'x' });
        const response = await go();
        stopping = a.stop();
        return response;
      }
      return go();
    };
    await a.engine.request({ now: true });
    await stopping;
    assert.equal(onServer(m.id).user_id, user);
    a.network = online;
    a.session = () => ({ userId: user, token: server.token(user) });
    await a.open(); // The owner comes back.
    assert.deepEqual(await a.waiting(), [{ t: 'medication', op: 'CREATE', state: 'pending', error: null }]);
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.equal(onServer(m.id).version, 1);
  });

  test('a server in trouble: one medicine’s failure doesn’t stop the others; two in a row end the run', async () => {
    const [x, y, z] = [await a.add({ name: 'X' }), await a.add({ name: 'Y' }), await a.add({ name: 'Z' })];
    const broken = new Set(['X']);
    a.network = ({ body, go }) =>
      body && broken.has(JSON.parse(body).p_record?.name) ? new Response('{"code":"XX000"}', { status: 503 }) : go();
    let status = await a.sync();
    assert.deepEqual([status.state, status.waiting, status.stopped], ['RETRY_PENDING', 1, 'server']);
    assert.ok(!onServer(x.id) && onServer(y.id) && onServer(z.id));
    await a.edit(y.id, { name: 'Y2' });
    broken.add('Y2');
    a.calls.length = 0;
    status = await a.sync();
    assert.ok(!a.calls.includes('POST pull_changes'));
    a.network = online;
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.deepEqual([onServer(x.id).name, onServer(y.id).name], ['X', 'Y2']);
  });

  test('a medicine in trouble waits longer each time, but “Sync now” doesn’t wait', async () => {
    await a.add({ name: 'X' });
    a.network = ({ what, go }) => (/^POST medications/.test(what) ? new Response('{}', { status: 500 }) : go());
    await a.sync();
    a.calls.length = 0;
    await a.engine.request();
    assert.ok(!a.calls.some((c) => c.startsWith('POST medications') || c.startsWith('GET medications')));
    await a.sync();
    assert.ok(a.calls.some((c) => c.startsWith('GET medications'))); // First: did it arrive after all?
    const [row] = await a.all('SELECT attempts FROM outbox');
    assert.equal(row.attempts, 2);
  });

  test('refused again and again without a reason: in the end the user is told', async () => {
    const m = await a.add();
    await a.sync();
    await a.edit(m.id, { notes: 'x' });
    a.network = ({ what, go }) => (/^PATCH/.test(what) ? new Response('{"code":"PT409"}', { status: 409 }) : go());
    let status;
    let runs = 0;
    do status = await a.sync();
    while (status.state !== 'FAILED' && ++runs < 20);
    assert.deepEqual([status.state, (await a.waiting())[0].error], ['FAILED', 'unknown']);
    assert.ok(a.calls.filter((c) => c.startsWith('PATCH')).length <= 8);
    a.network = online;
    await a.edit(m.id, { notes: 'y' });
    assert.equal((await a.sync()).state, 'SUCCESS');
  });

  test('the server doesn’t have the sync functions yet: everything waits', async () => {
    a.network = ({ what, go }) =>
      /pull_changes|sync_medication_schedule/.test(what) ? new Response('{"code":"PGRST202"}', { status: 404 }) : go();
    const m = await a.add();
    await a.plan(m.id, ['08:00']);
    let status;
    for (let i = 0; i < 10; i++) status = await a.sync();
    assert.deepEqual([status.state, status.failed], ['RETRY_PENDING', 0]);
    a.network = online;
    assert.equal((await a.sync()).state, 'SUCCESS');
    assert.ok(scheduleOnServer(m.id));
  });

  test('no answer within the time limit counts as offline', async () => {
    a.timeout = 300;
    await a.kill();
    // Never answers; ends only because the app gives up.
    a.network = ({ signal }) =>
      new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('aborted'))));
    assert.equal((await a.sync()).stopped, 'offline');
  });

  test('several requests at once make one run, and one more after it', async () => {
    a.calls.length = 0;
    await Promise.all([1, 2, 3, 4, 5].map(() => a.engine.request()));
    assert.deepEqual(a.calls, ['POST pull_changes', 'POST pull_dose_changes']);
    const first = a.engine.request();
    await new Promise((done) => setTimeout(done, 5));
    const m = await a.add();
    await Promise.all([first, a.engine.request({ now: true })]);
    assert.ok(onServer(m.id));
  });

  test('downloads are partial after the first, and full once a day or after a decision', async () => {
    const bodies = [];
    a.network = ({ what, body, go }) => {
      if (/pull_changes/.test(what)) bodies.push(JSON.parse(body));
      return go();
    };
    await a.sync();
    a.skew = 25 * 3_600_000;
    await a.sync();
    a.skew = 0; // The clock was put back: not trusted either.
    await a.sync();
    await a.sync();
    assert.deepEqual(bodies.map((x) => 'p_since' in x), [true, false, false, true]);
  });

  test('what is reported has no names, ids or texts in it', async () => {
    const m = await a.add({ name: 'Secretol' });
    a.network = () => new Response(`{"message":"Secretol ${m.id}","code":"22000"}`, { status: 400 });
    await a.sync();
    a.network = () => new Response('not json', { status: 200 });
    await a.sync();
    assert.ok(a.reports.length > 0);
    assert.ok(!/Secretol|-4[0-9a-f]{3}-/.test(JSON.stringify(a.reports)), JSON.stringify(a.reports));
  });
});
