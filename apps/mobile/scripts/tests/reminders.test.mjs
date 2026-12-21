/**
 * Phase 5 reminder tests: the plan (what should be pending) and the reconciler
 * (making the phone match it). Uses the real scheduling engine and a fake
 * notification system. Fictional data only.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createClient } from '@supabase/supabase-js';

import { loadTs } from './load-ts.mjs';

const P = loadTs('src/domain/reminder-plan.ts');
const { createReminderReconciler } = loadTs('src/data/reminder-reconciler.ts');
const { createFakeNotifications } = loadTs('src/test/fake-notifications.ts');
const { generateOccurrences } = loadTs('src/domain/schedule.ts');
const { createSupabaseScheduleRepository, ScheduleError } = loadTs('src/data/schedule-repository.ts');

const EPOCH = '2020-01-01T00:00:00Z';
const NOW = Date.parse('2026-01-05T06:00:00Z'); // 11:30 in Kolkata
const KOLKATA = { home: 'Asia/Kolkata', device: 'Asia/Kolkata' };
const uuid = (kind, n) => `${kind.repeat(8)}-0000-4000-8000-${String(n).padStart(12, '0')}`;

function source(n, times, { schedule = {}, medication = {} } = {}) {
  const id = uuid('b', n);
  return {
    medication: {
      id: uuid('a', n), name: `Testacillin ${n}`, startDate: null, endDate: null, isActive: true, deletedAt: null, ...medication,
    },
    schedule: {
      id, medicationId: uuid('a', n), userId: 'u', frequencyType: 'daily', intervalDays: null, daysOfWeek: null,
      timezoneMode: 'home', timezone: 'Asia/Kolkata', startDate: '2026-01-01', endDate: null, isActive: true,
      effectiveFrom: EPOCH, version: 1, deletedAt: null, createdAt: EPOCH, updatedAt: EPOCH,
      slots: times.map((localTime, i) => ({
        id: uuid('c', n * 100 + i), scheduleId: id, userId: 'u', localTime, label: null, sortOrder: i, isActive: true,
        effectiveFrom: EPOCH, version: 1, deletedAt: null, createdAt: EPOCH, updatedAt: EPOCH,
      })),
      ...schedule,
    },
  };
}
const plan = (sources, over = {}) =>
  P.planReminders({ sources, zones: KOLKATA, now: NOW, showNames: false, limit: 50, ...over });
const doses = (p) => p.reminders.filter((r) => r.data.kind === 'dose');
const iso = (r) => new Date(r.data.at).toISOString();
const ALLOWED = { allowed: true, fix: 'none', exact: true };

function phone(limit, max) {
  const fake = createFakeNotifications(limit, max);
  const reports = [];
  const start = () => createReminderReconciler(fake.gateway, (event, r) => reports.push([event, r]));
  let reconciler = start();
  return {
    ...fake,
    reports,
    sync: (p, access = ALLOWED) => reconciler.submit({ plan: p, access }),
    clear: () => reconciler.submit('clear'),
    restart: () => {
      reconciler = start();
    },
    ids: () => [...fake.pending.keys()].sort(),
  };
}
const idsOf = (p) => p.reminders.map((r) => r.identifier).sort();

// ---- Plan ---------------------------------------------------------------------

test('plan: uses the engine’s occurrences, times and ids unchanged', () => {
  const s = source(1, ['08:00', '20:00']);
  const p = plan([s], { limit: 200 });
  const engine = generateOccurrences({ ...s, zones: KOLKATA, from: '2026-01-05', to: '2026-02-04' }).occurrences
    .filter((o) => Date.parse(o.scheduledAt) > NOW && Date.parse(o.scheduledAt) <= NOW + 30 * 864e5);
  assert.deepEqual(doses(p).map((r) => [r.identifier, iso(r)]), engine.map((o) => [`med-reminder:${o.occurrenceId}`, o.scheduledAt]));
  assert.equal(doses(p).length, 60);
  assert.equal(iso(doses(p)[0]), '2026-01-05T14:30:00.000Z', 'this morning’s dose has passed');
});

test('plan: the same input gives the same identifiers, all unique', () => {
  const s = [source(1, ['08:00', '20:00']), source(2, ['08:00'])];
  assert.deepEqual(plan(s), plan(s));
  assert.equal(new Set(idsOf(plan(s))).size, plan(s).reminders.length);
});

test('plan: soonest first across medications, within the limit', () => {
  const p = plan([source(1, ['08:00', '14:00', '20:00']), source(2, ['09:00', '21:00']), source(3, ['13:00'])]);
  assert.equal(p.reminders.length, 50);
  const at = p.reminders.map((r) => r.data.at);
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  assert.equal(doses(p).length, 49);
  assert.equal(new Set(doses(p).slice(0, 6).map((r) => r.data.medicationId)).size, 3, 'no medication is starved');
});

test('plan: medications due at the same minute each keep their own reminder', () => {
  const p = plan([source(1, ['20:00']), source(2, ['20:00'])]);
  assert.equal(p.reminders[0].data.at, p.reminders[1].data.at);
  assert.notEqual(p.reminders[0].identifier, p.reminders[1].identifier);
});

test('plan: "keep going" appears only when more doses follow', () => {
  const last = (p) => p.reminders.at(-1);
  const capped = plan([source(1, ['08:00', '14:00', '20:00'])]);
  assert.equal(last(capped).identifier, P.KEEP_GOING_ID);
  assert.equal(last(capped).data.at, doses(capped).at(-1).data.at + 60_000);
  assert.equal(last(plan([source(1, ['08:00'])])).identifier, P.KEEP_GOING_ID, 'goes on past the window');
  const ending = plan([source(1, ['08:00'], { schedule: { endDate: '2026-01-10' } })]);
  assert.equal(ending.reminders.some((r) => r.identifier === P.KEEP_GOING_ID), false);
  assert.equal(doses(ending).length, 5);
  // Nothing inside the window, but a dose later on.
  const sparse = plan([source(1, ['08:00'], { schedule: { frequencyType: 'interval_days', intervalDays: 90 } })]);
  assert.deepEqual(idsOf(sparse), [P.KEEP_GOING_ID]);
  assert.equal(sparse.reminders[0].data.at, NOW + 30 * 864e5);
  assert.deepEqual(plan([]).reminders, []);
});

test('plan: paused, deleted, archived and ended produce nothing', () => {
  for (const over of [
    { schedule: { isActive: false } },
    { schedule: { deletedAt: EPOCH } },
    { schedule: { endDate: '2026-01-04' } },
    { medication: { isActive: false } },
    { medication: { deletedAt: EPOCH } },
    { medication: { endDate: '2026-01-04' } },
  ]) assert.deepEqual(plan([source(1, ['20:00'], over)]).reminders, [], JSON.stringify(over));
});

test('plan: one unusable schedule does not stop the others', () => {
  const p = plan([source(1, ['nonsense']), source(2, ['20:00'])]);
  assert.deepEqual(p.failed, [uuid('a', 1)]);
  assert.equal(doses(p).length, 30);
});

test('plan: a dose due just now is kept, not rescheduled or cancelled', () => {
  const at = (iso) => plan([source(1, ['11:30'])], { now: Date.parse(iso) });
  const now = at('2026-01-05T06:10:00Z');
  assert.equal(now.keep.length, 1);
  assert.equal(now.reminders.some((r) => r.identifier === now.keep[0]), false);
  assert.equal(at('2026-01-05T08:00:00Z').keep.length, 0, 'hours late is over');
});

test('plan: names are shown only when chosen', () => {
  const s = [source(1, ['20:00'])];
  assert.equal(plan(s).reminders[0].body, 'You have a dose scheduled for 20:00.');
  assert.equal(JSON.stringify(plan(s)).includes('Testacillin'), false);
  assert.equal(plan(s, { showNames: true }).reminders[0].body, 'Testacillin 1 is scheduled for 20:00.');
  assert.equal(JSON.stringify(plan(s, { showNames: true }).reminders.map((r) => r.data)).includes('Testacillin'), false);
});

test('plan: timezones follow the engine, and the text says when the clock differs', () => {
  const travelling = { home: 'Asia/Kolkata', device: 'Europe/London' };
  const home = plan([source(1, ['20:00'])], { zones: travelling }).reminders[0];
  const device = plan([source(1, ['20:00'], { schedule: { timezoneMode: 'device' } })], { zones: travelling }).reminders[0];
  assert.deepEqual([iso(home), home.body], ['2026-01-05T14:30:00.000Z', 'You have a dose scheduled for 20:00 home time.']);
  assert.deepEqual([iso(device), device.body], ['2026-01-05T20:00:00.000Z', 'You have a dose scheduled for 20:00.']);
  assert.equal(home.identifier, device.identifier, 'same dose, same identifier');
});

test('plan: clock changes use the engine’s shifted time', () => {
  const ny = { home: 'America/New_York', device: 'America/New_York' };
  const p = plan([source(1, ['02:30'])], { zones: ny, now: Date.parse('2026-03-07T12:00:00Z') });
  assert.deepEqual([iso(p.reminders[0]), p.reminders[0].body], ['2026-03-08T07:00:00.000Z', 'You have a dose scheduled for 03:00.']);
  assert.equal(iso(p.reminders[1]), '2026-03-09T06:30:00.000Z');
});

const answeredOf = (s, date, time) => {
  const [o] = generateOccurrences({ ...s, zones: KOLKATA, from: date, to: date }).occurrences.filter((x) => x.scheduledLocalTime === time);
  return { occurrenceId: o.occurrenceId, medicationId: o.medicationId, scheduledLocalDate: date, scheduledLocalTime: time };
};

test('plan: an answered dose has no reminder, and its place goes to a later one', () => {
  const s = source(1, ['14:00', '20:00']);
  const done = answeredOf(s, '2026-01-05', '20:00');
  const before = plan([s]);
  const p = plan([s], { answered: [done] });
  const id = P.reminderId(done.occurrenceId);
  assert.ok(idsOf(before).includes(id) && !idsOf(p).includes(id));
  assert.deepEqual(p.answered, [id]);
  assert.equal(p.reminders.length, before.reminders.length);
  assert.deepEqual(idsOf(before).filter((x) => !idsOf(p).includes(x)), [id]);
});

test('plan: the same dose of a schedule that was made again has no reminder either', () => {
  const old = source(1, ['20:00']);
  const again = source(1, ['20:00']);
  again.schedule.slots[0].id = uuid('c', 999);
  const done = answeredOf(old, '2026-01-05', '20:00');
  const p = plan([again], { answered: [done] });
  assert.equal(iso(doses(p)[0]), '2026-01-06T14:30:00.000Z');
  assert.equal(p.answered.length, 2);
  // Another medicine at that time is another dose.
  assert.equal(iso(doses(plan([source(2, ['20:00'])], { answered: [done] }))[0]), '2026-01-05T14:30:00.000Z');
});

test('sync: an answered dose: its late reminder is cancelled and removed from the screen, others stay', async () => {
  const f = phone();
  const s = source(1, ['11:30', '20:00']);
  await f.sync(plan([s], { now: Date.parse('2026-01-05T05:00:00Z') }));
  const done = answeredOf(s, '2026-01-05', '11:30');
  const id = P.reminderId(done.occurrenceId);
  f.shown.add(id).add('med-reminder:other').add('something-else');
  await f.sync(plan([s], { now: Date.parse('2026-01-05T06:10:00Z') }));
  assert.ok(f.pending.has(id) && f.shown.has(id)); // Due, not answered.
  await f.sync(plan([s], { now: Date.parse('2026-01-05T06:10:00Z'), answered: [done] }));
  assert.ok(!f.pending.has(id));
  assert.deepEqual([...f.shown], ['med-reminder:other', 'something-else']);
});

test('sync: answered, and its schedule can’t be calculated: that reminder still goes', async () => {
  const f = phone();
  const s = source(1, ['20:00']);
  await f.sync(plan([s]));
  const done = answeredOf(s, '2026-01-05', '20:00');
  const size = f.pending.size;
  await f.sync(plan([source(1, ['nonsense'])], { answered: [done] }));
  assert.ok(!f.pending.has(P.reminderId(done.occurrenceId)));
  assert.ok(f.pending.size >= size - 2);
});

test('payload: only well-formed data is accepted', () => {
  const good = plan([source(1, ['20:00'])]).reminders;
  for (const r of good) assert.deepEqual(P.parseReminderPayload(JSON.parse(JSON.stringify(r.data))), r.data);
  const dose = good[0].data;
  for (const bad of [
    null, undefined, 'x', 7, [], {}, { ...dose, v: 2 }, { ...dose, kind: 'other' }, { ...dose, at: '1' }, { ...dose, at: NaN },
    { ...dose, medicationId: '../settings' }, { ...dose, medicationId: undefined }, { ...dose, occurrenceId: 5 },
  ]) assert.equal(P.parseReminderPayload(bad), null, JSON.stringify(bad));
  assert.deepEqual(Object.keys(P.parseReminderPayload({ ...dose, extra: 'x' })).sort(), ['at', 'kind', 'medicationId', 'occurrenceId', 'v']);
});

// ---- Reconciler -----------------------------------------------------------------

test('sync: schedules the plan; repeating it changes nothing', async () => {
  const ph = phone();
  const p = plan([source(1, ['08:00', '20:00'])]);
  await ph.sync(p);
  assert.deepEqual(ph.ids(), idsOf(p));
  const before = ph.calls.length;
  await ph.sync(p);
  await ph.sync(plan([source(1, ['08:00', '20:00'])]));
  assert.equal(ph.calls.slice(before).filter((c) => c !== 'prepare').length, 0);
  assert.equal(ph.pending.size, p.reminders.length);
});

test('sync: edits, added and removed times touch only what changed', async () => {
  const ph = phone(200);
  const short = { schedule: { endDate: '2026-01-10' } };
  await ph.sync(plan([source(1, ['08:00', '20:00'], short)], { limit: 200 }));
  const calls = ph.calls.length;
  const edited = source(1, ['08:00', '21:00'], short); // same slot ids, one new time
  const p = plan([edited], { limit: 200 });
  await ph.sync(p);
  assert.deepEqual(ph.ids(), idsOf(p));
  const made = ph.calls.slice(calls);
  assert.equal(made.filter((c) => c.startsWith('cancel')).length, 6, 'only the 20:00 doses');
  assert.equal(made.filter((c) => c.startsWith('schedule')).length, 6, 'only the 21:00 doses');
  const one = plan([source(1, ['08:00'], short)], { limit: 200 });
  await ph.sync(one);
  assert.deepEqual(ph.ids(), idsOf(one));
});

test('sync: pause, resume, archive, restore and delete', async () => {
  const ph = phone();
  const on = plan([source(1, ['20:00']), source(2, ['21:00'])]);
  const other = plan([source(2, ['21:00'])]);
  for (const off of [{ schedule: { isActive: false } }, { schedule: { deletedAt: EPOCH } }, { medication: { isActive: false } }, { medication: { deletedAt: EPOCH } }]) {
    await ph.sync(on);
    assert.deepEqual(ph.ids(), idsOf(on));
    await ph.sync(plan([source(1, ['20:00'], off), source(2, ['21:00'])]));
    assert.deepEqual(ph.ids(), idsOf(other), JSON.stringify(off));
  }
});

test('sync: a timezone change moves reminders without duplicating them', async () => {
  const ph = phone();
  const s = [source(1, ['20:00'], { schedule: { timezoneMode: 'device', endDate: '2026-01-20' } })];
  await ph.sync(plan(s));
  const ids = ph.ids();
  const moved = plan(s, { zones: { home: 'Asia/Kolkata', device: 'Europe/London' } });
  await ph.sync(moved);
  assert.deepEqual(ph.ids(), ids);
  assert.equal(ph.pending.get(ids[0]).at, moved.reminders.find((r) => r.identifier === ids[0]).data.at);
  assert.equal(new Date([...ph.alarms.values()].sort()[0]).toISOString(), '2026-01-05T20:00:00.000Z');
});

test('sync: turning names on or off rewrites the text', async () => {
  const ph = phone();
  await ph.sync(plan([source(1, ['20:00'])], { showNames: true }));
  await ph.sync(plan([source(1, ['20:00'])]));
  assert.equal([...ph.pending.values()].some((p) => p.body.includes('Testacillin')), false);
});

test('sync: the window rolls forward as time passes', async () => {
  const ph = phone();
  const s = [source(1, ['08:00', '14:00', '20:00'])];
  await ph.sync(plan(s));
  const last = Math.max(...ph.alarms.values());
  const later = plan(s, { now: NOW + 5 * 864e5 });
  await ph.sync(later);
  assert.deepEqual(ph.ids(), idsOf(later));
  assert.ok(Math.max(...ph.alarms.values()) > last);
  assert.equal(ph.pending.size, 50);
});

test('sync: the platform limit is never exceeded, even while replacing everything', async () => {
  const ph = phone();
  await ph.sync(plan([source(1, ['08:00', '14:00', '20:00'])]));
  await ph.sync(plan([source(2, ['07:00', '13:00', '19:00'])]));
  assert.equal(ph.mostPending(), 50);
});

test('sync: permission off removes reminders; permission back restores them', async () => {
  const ph = phone();
  const p = plan([source(1, ['20:00'])]);
  await ph.sync(p);
  await ph.sync(p, { allowed: false, fix: 'settings', exact: true });
  assert.equal(ph.pending.size, 0);
  await ph.sync(p);
  assert.deepEqual(ph.ids(), idsOf(p));
});

test('sync: after a restart every reminder is set again, without duplicates', async () => {
  const ph = phone();
  const p = plan([source(1, ['20:00'])]);
  await ph.sync(p);
  ph.alarms.clear(); // Android force stop: still listed, but the alarms are gone.
  await ph.sync(p);
  assert.equal(ph.alarms.size, 0, 'the same process has no reason to suspect it');
  ph.restart();
  await ph.sync(p);
  assert.equal(ph.alarms.size, p.reminders.length);
  assert.equal(ph.pending.size, p.reminders.length);
});

test('sync: allowing exact alarms sets reminders again', async () => {
  const ph = phone();
  const p = plan([source(1, ['20:00'])]);
  await ph.sync(p, { ...ALLOWED, exact: false });
  const before = ph.count('schedule');
  await ph.sync(p);
  assert.equal(ph.count('schedule') - before, p.reminders.length);
});

test('sync: one failure leaves the others in place and is retried', async () => {
  const ph = phone();
  const p = plan([source(1, ['20:00'])]);
  const bad = p.reminders[3].identifier;
  ph.failOn((id) => id === bad);
  await ph.sync(p);
  assert.equal(ph.pending.size, p.reminders.length - 1);
  assert.deepEqual(ph.reports.at(-1), ['reminders_incomplete', { scheduled: p.reminders.length - 1, cancelled: 0, failed: 1 }]);
  ph.failOn(() => false);
  await ph.sync(p);
  assert.deepEqual(ph.ids(), idsOf(p));
  assert.equal(ph.reports.at(-1)[0], 'reminders_synced');
});

test('sync: an unreadable pending list is reported, not thrown, and recovers', async () => {
  const ph = phone();
  const p = plan([source(1, ['20:00'])]);
  const list = ph.gateway.list;
  ph.gateway.list = async () => { throw new Error('native failure'); };
  await ph.sync(p);
  assert.equal(ph.reports.at(-1)[0], 'reminders_incomplete');
  ph.gateway.list = list;
  await ph.sync(p);
  assert.deepEqual(ph.ids(), idsOf(p));
});

test('sync: quick changes end on the newest plan', async () => {
  const ph = phone();
  const plans = [['08:00'], ['09:00'], ['10:00']].map((t) => plan([source(1, t)]));
  await Promise.all(plans.map((p) => ph.sync(p)));
  assert.deepEqual(ph.ids(), idsOf(plans[2]));
});

test('sync: signing out mid-run still ends with nothing pending', async () => {
  const ph = phone();
  const run = ph.sync(plan([source(1, ['20:00'])]));
  await Promise.all([run, ph.clear()]);
  assert.equal(ph.pending.size, 0);
  assert.equal(ph.count('dismissShown'), 1);
});

test('sync: another user’s reminders are replaced, other apps’ features left alone', async () => {
  const ph = phone();
  ph.pending.set('something-else', { identifier: 'something-else', title: 'x', body: 'y', at: null });
  await ph.sync(plan([source(1, ['20:00'])]));
  const b = plan([source(2, ['20:00'])]);
  await ph.sync(b);
  assert.deepEqual(ph.ids(), [...idsOf(b), 'something-else'].sort());
  await ph.clear();
  assert.deepEqual(ph.ids(), ['something-else']);
});

test('sync: a late reminder the system has not shown yet is not cancelled', async () => {
  const ph = phone();
  const s = [source(1, ['11:30'])];
  await ph.sync(plan(s, { now: NOW - 60_000 }));
  const due = plan(s, { now: NOW + 10 * 60_000 });
  await ph.sync(due);
  assert.ok(ph.pending.has(due.keep[0]));
  // Unless it is no longer wanted at all.
  await ph.sync(plan([source(1, ['11:30'], { medication: { deletedAt: EPOCH } })], { now: NOW + 10 * 60_000 }));
  assert.equal(ph.pending.size, 0);
});

test('sync: a schedule that can’t be calculated keeps the reminders it has', async () => {
  const ph = phone(200, 400);
  const good = plan([source(1, ['20:00']), source(2, ['21:00'])], { limit: 200 });
  await ph.sync(good);
  await ph.sync(plan([source(1, ['nonsense']), source(2, ['21:00'])], { limit: 200 }));
  assert.deepEqual(ph.ids(), idsOf(good));
  // Once it is really gone, so are they.
  const other = plan([source(2, ['21:00'])], { limit: 200 });
  await ph.sync(other);
  assert.deepEqual(ph.ids(), idsOf(other));
});

test('sync: reminders kept for a failed schedule never pass what the phone can hold', async () => {
  const ph = phone(); // iOS: 50 planned, 64 possible
  const before = plan([source(1, ['09:00', '15:00', '21:00'])]);
  await ph.sync(before);
  const p = plan([source(1, ['nonsense']), source(2, ['08:00', '14:00', '20:00'])]);
  await ph.sync(p);
  assert.equal(ph.mostPending(), 64);
  assert.ok(idsOf(p).every((id) => ph.pending.has(id)));
  const kept = [...ph.pending.values()].filter((r) => r.medicationId === uuid('a', 1)).map((r) => r.at);
  assert.deepEqual(kept.sort(), doses(before).slice(0, 14).map((r) => r.data.at), 'the soonest ones');
});

test('sync: an alarm failure is repaired even when a newer change interrupts the run', async () => {
  const ph = phone();
  await ph.sync(plan([source(1, ['08:00'])]));
  const p = plan([source(1, ['08:00', '20:00'])]);
  let newer;
  ph.failAlarmOn(() => {
    if (newer) return false;
    newer = ph.sync(p);
    return true;
  });
  await ph.sync(p);
  await newer;
  assert.deepEqual(ph.ids(), idsOf(p));
  assert.deepEqual([...ph.alarms.keys()].sort(), idsOf(p), 'every listed reminder has a real alarm');
});

// ---- Reading the schedules ------------------------------------------------------

/** A server that returns at most `max` rows per request, as Supabase does. */
function pagedServer(total, max, { failPage, hide = 0 } = {}) {
  const rows = Array.from({ length: total }, (_, i) => {
    const { schedule: s, medication: m } = source(i + 1, ['20:00']);
    const sync = { user_id: 'u', is_active: true, effective_from: EPOCH, version: 1, deleted_at: null, created_at: EPOCH, updated_at: EPOCH };
    return {
      ...sync, id: s.id, medication_id: m.id, frequency_type: 'daily', interval_days: null, days_of_week: null,
      timezone_mode: 'home', timezone: 'Asia/Kolkata', start_date: '2026-01-01', end_date: null,
      slots: s.slots.map((x) => ({ ...sync, id: x.id, schedule_id: s.id, local_time: '20:00:00', label: null, sort_order: 0 })),
      medication: { id: m.id, name: m.name, start_date: null, end_date: null, is_active: true, deleted_at: null },
    };
  });
  let requests = 0;
  const fetch = async (input, init) => {
    requests++;
    if (requests === failPage) return new Response('{"message":"down"}', { status: 400 });
    const url = new URL(String(input));
    const after = url.searchParams.get('id')?.replace('gt.', '') ?? '';
    const rest = rows.slice(0, total - hide).filter((r) => r.id > after);
    const counted = new Headers(init.headers).get('prefer')?.includes('count=exact');
    return new Response(JSON.stringify(rest.slice(0, max)), {
      status: 200,
      headers: { 'content-type': 'application/json', 'content-range': `0-${max - 1}/${counted ? total : '*'}` },
    });
  };
  const client = createClient('http://test.local', 'anon', { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch } });
  const errors = [];
  const repository = createSupabaseScheduleRepository(() => client, (kind, op) => errors.push(op));
  return { repository, errors, requests: () => requests };
}

test('listActive: reads every page, whatever the server’s limit', async () => {
  const s = pagedServer(2500, 1000);
  const all = await s.repository.listActive();
  assert.equal(new Set(all.map((r) => r.schedule.id)).size, 2500);
  assert.equal(s.requests(), 3);
});

test('listActive: one request is enough for ordinary use', async () => {
  for (const [total, max] of [[0, 1000], [3, 1000], [1000, 1000]]) {
    const s = pagedServer(total, max);
    assert.equal((await s.repository.listActive()).length, total);
    assert.equal(s.requests(), 1);
  }
});

test('listActive: an incomplete read fails instead of returning part of the list', async () => {
  for (const over of [{ failPage: 2 }, { hide: 100 }]) {
    const s = pagedServer(2500, 1000, over);
    await assert.rejects(s.repository.listActive(), ScheduleError);
    assert.deepEqual(s.errors, ['list_active']);
  }
});

test('reports carry counts only', async () => {
  const ph = phone();
  await ph.sync(plan([source(1, ['20:00'])], { showNames: true }));
  assert.doesNotMatch(JSON.stringify(ph.reports), /Testacillin|aaaa|20:00/);
});
