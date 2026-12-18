/**
 * Using the app without a connection, and storing what the server sends, on
 * this computer's SQLite. Fictional data only.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, beforeEach, afterEach, describe, test } from 'node:test';

import { loadTs } from './load-ts.mjs';
import { createNodeSqlite } from './node-sqlite.mjs';

const { openLocalDatabase } = loadTs('src/data/local/database.ts');
const { createLocalRepositories } = loadTs('src/data/local/repositories.ts');
const { applyDownload, resolveConflict } = loadTs('src/data/local/apply.ts');
const { discardRefused, listAttention, readConflict, retryRefused } = loadTs('src/data/local/attention.ts');
const { assignSlots } = loadTs('src/domain/schedule.ts');
const { planReminders } = loadTs('src/domain/reminder-plan.ts');

const sqlite = createNodeSqlite();
after(sqlite.cleanUp);

const INPUT = {
  name: 'Testalin', genericName: null, dosageAmount: 2.5, dosageUnit: 'mg', form: 'tablet', route: null,
  instructions: null, notes: null, startDate: null, endDate: null,
};
const DAILY = { frequencyType: 'daily', intervalDays: null, daysOfWeek: null, timezoneMode: 'home', startDate: '2026-01-01', endDate: null };
const T0 = '2026-01-01T00:00:00.000001+00:00';
const kind = (k) => (e) => ['MedicationError', 'ScheduleError'].includes(e.name) && e.kind === k;

let owner, db, medications, schedules, clock, saved, errors;
const now = () => new Date((clock += 1000));
const ctx = () => ({ at: now().toISOString(), newId: randomUUID });

// ---- What the server sends, in its own format --------------------------------------
const row = (x) => ({ user_id: owner, is_active: true, version: 1, deleted_at: null, created_at: T0, updated_at: T0, ...x });
const med = (id, x = {}) =>
  row({
    id, name: 'Placebex', generic_name: null, dosage_amount: 20, dosage_unit: 'mg', form: null, route: null, instructions: null,
    color: null, icon: null, notes: null, start_date: null, end_date: null, ...x,
  });
const slotRow = (scheduleId, id, time, x = {}) =>
  row({ id, schedule_id: scheduleId, local_time: `${time}:00`, label: null, sort_order: 0, effective_from: T0, ...x });
const sch = (id, medicationId, times, x = {}) =>
  row({
    id, medication_id: medicationId, frequency_type: 'daily', interval_days: null, days_of_week: null, timezone_mode: 'home',
    timezone: 'UTC', start_date: '2026-01-01', end_date: null, effective_from: T0,
    slots: Object.entries(times).map(([sid, t], i) => slotRow(id, sid, t, { sort_order: i, ...(x.deleted_at ? { deleted_at: x.deleted_at } : {}) })),
    ...x,
  });
const profile = () => ({
  ...row({}), id: owner, display_name: 'Sam', avatar_url: null, home_timezone: 'UTC', timezone_mode: 'home', locale: 'en',
  show_med_name_on_notifications: false, grace_window_minutes: 120, app_role: 'user', onboarding_completed_at: T0,
});
const download = (x = {}) =>
  applyDownload(db, { user_id: owner, server_time: T0, full: false, profile: null, medications: [], schedules: [], ...x }, ctx());
const FULL = { full: true };

beforeEach(async () => {
  owner = randomUUID();
  clock = Date.parse('2026-01-05T06:00:00Z');
  saved = 0;
  errors = [];
  db = await openLocalDatabase({ userId: owner, open: sqlite.open, now });
  ({ medications, schedules } = createLocalRepositories({
    db, now, newId: randomUUID, onSaved: () => saved++, onError: (...e) => errors.push(e),
  }));
});
afterEach(() => db.close());
const started = () => download(FULL);
const all = (sql, ...v) => db.read((r) => r.all(sql, ...v)).then((rows) => rows.map((r) => ({ ...r })));
const outbox = () => all('SELECT entity_type AS t, operation AS op, state, expected_version AS v FROM outbox ORDER BY created_at, entity_type');
const conflicts = () => all('SELECT kind, server_version AS v FROM conflicts');
const addSchedule = (m, times = ['08:00', '20:00']) =>
  schedules.save({
    id: randomUUID(), medicationId: m.id, expectedVersion: null, input: { ...DAILY, slots: times.map((t) => ({ slotId: null, localTime: t, label: null })) },
    slots: times.map((t) => ({ id: randomUUID(), localTime: t, label: null })), timezone: 'UTC',
  });
/** Edits through the same slot rules as the form. */
const editSchedule = (s, times, x = {}, version = s.version) => {
  const rows = times.map((t) => (typeof t === 'string' ? { slotId: null, localTime: t, label: null } : t));
  return schedules.save({
    id: s.id, medicationId: s.medicationId, expectedVersion: version, input: { ...DAILY, ...x, slots: rows },
    slots: assignSlots(s.slots, rows, randomUUID), timezone: 'UTC',
  });
};
const times = (s) => s.slots.map((x) => x.localTime);

describe('before the first download', () => {
  test('nothing is read or saved: "not loaded yet" is not an empty list', async () => {
    for (const work of [
      () => medications.list(), () => medications.get(randomUUID()), () => medications.create(randomUUID(), INPUT),
      () => schedules.listActive(), () => schedules.getForMedication(randomUUID()),
    ]) {
      await assert.rejects(work, kind('not-ready'));
    }
    assert.equal(saved, 0);
  });
  test('only a complete download ends it', async () => {
    await assert.rejects(download(), /incomplete/);
    await assert.rejects(medications.list(), kind('not-ready'));
    assert.deepEqual(await started(), { changed: true });
    assert.deepEqual(await medications.list(), []);
  });
  test('a download that fails halfway leaves it', async () => {
    const id = randomUUID();
    await assert.rejects(download({ ...FULL, medications: [med(id), med(randomUUID(), { name: ' ' })] }));
    await assert.rejects(medications.list(), kind('not-ready'));
    assert.deepEqual(await all('SELECT id FROM medications'), []);
  });
});

describe('medicines, offline', () => {
  beforeEach(started);

  test('add: stored, listed and waiting', async () => {
    const id = randomUUID();
    const m = await medications.create(id, INPUT);
    assert.deepEqual([m.id, m.name, m.dosageAmount, m.isActive, m.userId, m.version], [id, 'Testalin', 2.5, true, owner, 1]);
    assert.deepEqual(await medications.list(), [m]);
    assert.deepEqual(await medications.get(id), m);
    assert.deepEqual(await outbox(), [{ t: 'medication', op: 'CREATE', state: 'pending', v: null }]);
    assert.equal(saved, 1);
  });

  test('it is still there after closing and reopening', async () => {
    const m = await medications.create(randomUUID(), INPUT);
    await db.close();
    db = await openLocalDatabase({ userId: owner, open: sqlite.open, now });
    ({ medications } = createLocalRepositories({ db, now, newId: randomUUID }));
    assert.deepEqual(await medications.get(m.id), m);
    assert.equal((await outbox()).length, 1);
  });

  test('Save pressed twice adds one; a different second save is asked about', async () => {
    const id = randomUUID();
    const m = await medications.create(id, INPUT);
    assert.deepEqual(await medications.create(id, INPUT), m);
    await assert.rejects(medications.create(id, { ...INPUT, name: 'X' }), (e) => kind('conflict')(e) && e.current.id === id);
  });

  test('edit twice: one waiting create with the last details', async () => {
    let m = await medications.create(randomUUID(), INPUT);
    m = await medications.update(m.id, m.version, { ...INPUT, notes: 'one' });
    m = await medications.update(m.id, m.version, { ...INPUT, notes: 'two' });
    assert.deepEqual([m.notes, m.version], ['two', 3]);
    assert.deepEqual((await outbox()).map((o) => o.op), ['CREATE']);
  });

  test('a form opened before another change is refused, with what is there now', async () => {
    const m = await medications.create(randomUUID(), INPUT);
    await medications.update(m.id, m.version, { ...INPUT, notes: 'newer' });
    await assert.rejects(medications.update(m.id, m.version, { ...INPUT, notes: 'stale' }), (e) => kind('conflict')(e) && e.current.notes === 'newer');
    await assert.rejects(medications.setActive(m.id, m.version, false), kind('conflict'));
    await assert.rejects(medications.remove(m.id, m.version), kind('conflict'));
    assert.equal((await medications.get(m.id)).notes, 'newer');
  });

  test('add then delete, never sent: nothing is left', async () => {
    const m = await medications.create(randomUUID(), INPUT);
    await addSchedule(m);
    await medications.remove(m.id, m.version);
    for (const t of ['medications', 'medication_schedules', 'schedule_slots', 'outbox']) assert.deepEqual(await all(`SELECT 1 FROM ${t}`), [], t);
    await assert.rejects(medications.get(m.id), kind('not-found'));
    await medications.remove(m.id, m.version); // Already gone is fine.
  });

  test('a synced one: each change waits against the server’s version', async () => {
    const id = randomUUID();
    await download({ medications: [med(id, { version: 7 })] });
    assert.deepEqual(await outbox(), []);
    let m = await medications.get(id);
    m = await medications.setActive(id, m.version, false);
    assert.deepEqual(await outbox(), [{ t: 'medication', op: 'ARCHIVE', state: 'pending', v: 7 }]);
    m = await medications.setActive(id, m.version, true);
    assert.deepEqual(await outbox(), []); // Back to what the server has.
    m = await medications.update(id, m.version, { ...INPUT, name: 'Placebex', dosageAmount: 21, form: null });
    await medications.remove(id, m.version);
    assert.deepEqual(await outbox(), [{ t: 'medication', op: 'DELETE', state: 'pending', v: 7 }]);
    assert.deepEqual(await medications.list(), []);
  });

  test('errors never carry what was being saved', async () => {
    await assert.rejects(medications.create(randomUUID(), { ...INPUT, name: ' ' }), (e) => kind('unavailable')(e) && !e.message.includes('mg'));
    assert.deepEqual(errors, [['unavailable', 'create']]);
    assert.deepEqual(await outbox(), []);
  });
});

describe('schedules, offline', () => {
  let m;
  beforeEach(async () => {
    await started();
    m = await medications.create(randomUUID(), INPUT);
  });

  test('add: both records wait, and reminders can be planned from it', async () => {
    const s = await addSchedule(m, ['08:00', '20:00']);
    assert.deepEqual([times(s), s.isActive, s.version], [['08:00', '20:00'], true, 1]);
    assert.deepEqual(await schedules.getForMedication(m.id), s);
    assert.deepEqual((await outbox()).map((o) => o.op), ['CREATE', 'CREATE']);
    const sources = await schedules.listActive();
    const plan = planReminders({ sources, zones: { home: 'UTC', device: 'UTC' }, now: clock, showNames: false, limit: 50 });
    assert.equal(plan.reminders.length, 50);
    assert.deepEqual(plan.failed, []);
  });

  test('a second one, or one for an archived or missing medicine, is refused', async () => {
    await addSchedule(m);
    await assert.rejects(addSchedule(m, ['09:00']), kind('conflict'));
    const other = await medications.create(randomUUID(), INPUT);
    await medications.setActive(other.id, other.version, false);
    await assert.rejects(addSchedule(other), kind('invalid'));
    await assert.rejects(addSchedule({ id: randomUUID() }), kind('invalid'));
    await assert.rejects(addSchedule(other, []), kind('invalid'));
  });

  test('edit one time, remove one, add one: ids and dates follow the Phase 4 rules', async () => {
    const s = await addSchedule(m, ['08:00', '14:00', '20:00']);
    const [a, b] = s.slots;
    const e = await editSchedule(s, [{ slotId: a.id, localTime: '08:30', label: null }, '14:00', '22:00']);
    assert.deepEqual(times(e), ['08:30', '14:00', '22:00']);
    assert.equal(e.slots[0].id, a.id);
    assert.ok(e.slots[0].effectiveFrom > a.effectiveFrom); // Moved: counts from now.
    assert.deepEqual([e.slots[1].id, e.slots[1].effectiveFrom], [b.id, b.effectiveFrom]); // Untouched.
    assert.equal(e.effectiveFrom, s.effectiveFrom); // The pattern didn't change.
    const deleted = await all('SELECT id FROM schedule_slots WHERE deleted_at IS NOT NULL');
    assert.deepEqual(deleted, [{ id: s.slots[2].id }]);
    const p = await editSchedule(e, times(e), { frequencyType: 'interval_days', intervalDays: 2 });
    assert.ok(p.effectiveFrom > e.effectiveFrom);
    assert.deepEqual(p.slots.map((x) => x.effectiveFrom), e.slots.map((x) => x.effectiveFrom));
  });

  test('saving without changes does nothing', async () => {
    const s = await addSchedule(m);
    assert.deepEqual(await editSchedule(s, times(s)), s);
  });

  test('an old form is refused; a deleted slot id can’t come back', async () => {
    const s = await addSchedule(m);
    await editSchedule(s, ['09:00', '20:00']);
    await assert.rejects(editSchedule(s, ['10:00', '20:00']), (e) => kind('conflict')(e) && times(e.current)[0] === '09:00');
    const now2 = await schedules.getForMedication(m.id);
    const gone = s.slots.find((x) => x.localTime === '08:00');
    const request = { id: s.id, medicationId: m.id, expectedVersion: now2.version, input: { ...DAILY, slots: [{ slotId: null, localTime: '08:00', label: null }] }, timezone: 'UTC' };
    await assert.rejects(schedules.save({ ...request, slots: [{ id: gone.id, localTime: '08:00', label: null }] }), kind('invalid'));
  });

  test('pause and resume: the time in between doesn’t count', async () => {
    const s = await addSchedule(m);
    const p = await schedules.setActive(s, false);
    assert.deepEqual([p.isActive, p.effectiveFrom], [false, s.effectiveFrom]);
    assert.deepEqual(await schedules.listActive(), []);
    const r = await schedules.setActive(p, true);
    assert.ok(r.isActive && r.effectiveFrom > s.effectiveFrom);
    assert.deepEqual(await schedules.setActive(p, true), r); // Tapped twice.
    await assert.rejects(schedules.setActive(s, false), kind('conflict'));
  });

  test('archive pauses, restore doesn’t resume, resuming under an archive is refused', async () => {
    await addSchedule(m);
    let a = await medications.setActive(m.id, m.version, false);
    const s = await schedules.getForMedication(m.id);
    assert.equal(s.isActive, false);
    await assert.rejects(schedules.setActive(s, true), kind('invalid'));
    a = await medications.setActive(m.id, a.version, true);
    assert.equal(a.isActive, true);
    assert.equal((await schedules.getForMedication(m.id)).isActive, false);
  });

  test('delete, then add another', async () => {
    const id = randomUUID();
    await download({ medications: [med(id)], schedules: [sch(randomUUID(), id, { [randomUUID()]: '08:00' }, { version: 3 })] });
    const s = await schedules.getForMedication(id);
    await schedules.remove(s);
    await schedules.remove(s);
    assert.equal(await schedules.getForMedication(id), null);
    const next = await addSchedule({ id }, ['09:00']);
    assert.notEqual(next.id, s.id);
    const mine = (await outbox()).filter((o) => o.t === 'schedule');
    assert.deepEqual(mine, [{ t: 'schedule', op: 'DELETE', state: 'pending', v: 3 }, { t: 'schedule', op: 'CREATE', state: 'pending', v: null }]);
  });
});

describe('downloads', () => {
  let id, sid, slot1;
  beforeEach(async () => {
    [id, sid, slot1] = [randomUUID(), randomUUID(), randomUUID()];
    await download({ ...FULL, profile: profile(), medications: [med(id)], schedules: [sch(sid, id, { [slot1]: '08:00' })] });
  });
  const getMed = () => medications.get(id);
  const getSch = () => schedules.getForMedication(id);

  test('everything arrives, with nothing waiting', async () => {
    assert.equal((await getMed()).name, 'Placebex');
    assert.deepEqual(times(await getSch()), ['08:00']);
    assert.deepEqual(await outbox(), []);
    assert.deepEqual(await all('SELECT home_timezone AS z, display_name AS n FROM profile'), [{ z: 'UTC', n: 'Sam' }]);
    const [meta] = await all('SELECT pull_cursor, initial_sync_at, last_full_pull_at FROM meta');
    assert.equal(meta.pull_cursor, T0);
    assert.ok(meta.initial_sync_at && meta.last_full_pull_at);
  });

  test('the same again changes nothing, and an open form stays valid', async () => {
    const before = await getMed();
    const again = { medications: [med(id)], schedules: [sch(sid, id, { [slot1]: '08:00' })] };
    assert.deepEqual(await download(again), { changed: false });
    assert.deepEqual(await getMed(), before);
  });

  test('a newer copy replaces it; a form opened before is refused', async () => {
    const m = await getMed();
    assert.deepEqual(await download({ medications: [med(id, { version: 2, notes: 'from the tablet' })] }), { changed: true });
    assert.equal((await getMed()).notes, 'from the tablet');
    await assert.rejects(medications.update(id, m.version, { ...INPUT, notes: 'old form' }), kind('conflict'));
  });

  test('a newer number with the same content leaves an open form valid', async () => {
    const m = await getMed();
    await download({ medications: [med(id, { version: 2 })] });
    const e = await medications.update(id, m.version, { ...INPUT, notes: 'still fine' });
    assert.equal(e.notes, 'still fine');
    assert.equal((await outbox())[0].v, 2);
  });

  test('an older copy is ignored; a missing one stays', async () => {
    await download({ medications: [med(id, { version: 5, notes: 'five' })] });
    await download({ ...FULL, medications: [med(id, { version: 4, notes: 'four' })] });
    assert.equal((await getMed()).notes, 'five');
    await download(FULL);
    assert.equal((await medications.list()).length, 1);
  });

  test('swapped times, new and removed slots', async () => {
    const [b, c] = [randomUUID(), randomUUID()];
    await download({ schedules: [sch(sid, id, { [slot1]: '08:00', [b]: '20:00' }, { version: 2 })] });
    await download({ schedules: [sch(sid, id, { [b]: '08:00', [slot1]: '20:00' }, { version: 3 })] });
    assert.deepEqual((await getSch()).slots.map((x) => [x.localTime, x.id]), [['08:00', b], ['20:00', slot1]]);
    const next = sch(sid, id, { [c]: '09:00' }, { version: 4 });
    next.slots.push(slotRow(sid, b, '08:00', { deleted_at: T0 }), slotRow(sid, slot1, '20:00', { deleted_at: T0 }));
    await download({ schedules: [next] });
    assert.deepEqual(times(await getSch()), ['09:00']);
  });

  test('a deletion takes the schedule with it', async () => {
    await download({ medications: [med(id, { version: 2, deleted_at: T0 })], schedules: [sch(sid, id, { [slot1]: '08:00' }, { version: 2, deleted_at: T0 })] });
    assert.deepEqual(await medications.list(), []);
    assert.deepEqual(await schedules.listActive(), []);
    assert.deepEqual(await outbox(), []);
  });

  test('a schedule replaced on another device', async () => {
    const next = randomUUID();
    await download({ schedules: [sch(next, id, { [randomUUID()]: '07:00' }), sch(sid, id, { [slot1]: '08:00' }, { version: 2, deleted_at: T0 })] });
    assert.equal((await getSch()).id, next);
  });

  test('someone else’s data, or none, is refused whole', async () => {
    const stranger = randomUUID();
    await assert.rejects(download({ user_id: stranger }), /owner/);
    await assert.rejects(download({ medications: [med(randomUUID()), med(randomUUID(), { user_id: stranger })] }), /owner/);
    await assert.rejects(applyDownload(db, null, ctx()), /shape/);
    await assert.rejects(applyDownload(db, { message: 'x' }, ctx()), /shape/);
    assert.equal((await medications.list()).length, 1);
  });

  test('a waiting change is never overwritten: the user is asked, and both versions are kept', async () => {
    const m = await getMed();
    await medications.update(id, m.version, { ...INPUT, notes: 'mine' });
    await download({ medications: [med(id)] }); // Same version as before: nothing to ask.
    assert.deepEqual(await conflicts(), []);
    await download({ medications: [med(id, { version: 2, notes: 'theirs' })] });
    assert.equal((await getMed()).notes, 'mine');
    assert.deepEqual(await conflicts(), [{ kind: 'both_edited', v: 2 }]);
    assert.equal((await outbox())[0].state, 'conflict');
    // Still editable, and the question follows the newest server copy.
    await medications.update(id, (await getMed()).version, { ...INPUT, notes: 'mine again' });
    await download({ medications: [med(id, { version: 3, deleted_at: T0 })] });
    assert.deepEqual(await conflicts(), [{ kind: 'edited_here_deleted_there', v: 3 }]);
    const [c] = await all('SELECT local_json FROM conflicts');
    assert.equal(JSON.parse(c.local_json).notes, 'mine'); // As it was when first asked.
  });

  test('the same change on both devices needs no question', async () => {
    const m = await getMed();
    await medications.setActive(id, m.version, false);
    await download({
      medications: [med(id, { version: 2, is_active: false })],
      schedules: [sch(sid, id, { [slot1]: '08:00' }, { version: 2, is_active: false })],
    });
    assert.deepEqual([await conflicts(), await outbox()], [[], []]);
  });

  test('archived there, schedule edited here: the edit stays, paused, without a question', async () => {
    const at = '2026-01-04T00:00:00+00:00';
    await editSchedule(await getSch(), ['08:45']);
    await download({
      medications: [med(id, { version: 2, is_active: false, updated_at: at })],
      schedules: [sch(sid, id, { [slot1]: '08:00' }, { version: 2, is_active: false, updated_at: at })],
    });
    const s = await getSch();
    assert.deepEqual([times(s), s.isActive], [['08:45'], false]);
    assert.deepEqual(await conflicts(), []);
    assert.deepEqual(await outbox(), [{ t: 'schedule', op: 'UPDATE', state: 'pending', v: 2 }]);
  });

  test('the same edit on both, archived there as well: no question', async () => {
    const next = randomUUID();
    const s = await getSch();
    const slots = [{ id: slot1, localTime: '08:00', label: null }, { id: next, localTime: '21:00', label: null }];
    await schedules.save({ id: sid, medicationId: id, expectedVersion: s.version, input: { ...DAILY, slots: slots.map((x) => ({ ...x, slotId: null })) }, slots, timezone: 'UTC' });
    await download({
      medications: [med(id, { version: 2, is_active: false })],
      schedules: [sch(sid, id, { [slot1]: '08:00', [next]: '21:00' }, { version: 3, is_active: false })],
    });
    assert.deepEqual([await conflicts(), await outbox()], [[], []]);
  });

  test('deleting it here while a question is open: asked anew', async () => {
    await medications.update(id, (await getMed()).version, { ...INPUT, notes: 'mine' });
    await download({ medications: [med(id, { version: 2, notes: 'theirs' })] });
    await medications.remove(id, (await getMed()).version);
    assert.deepEqual([await conflicts(), (await outbox()).map((o) => [o.op, o.state])], [[], [['DELETE', 'pending']]]);
    await download({ medications: [med(id, { version: 2, notes: 'theirs' })] });
    assert.deepEqual(await conflicts(), [{ kind: 'deleted_here_edited_there', v: 2 }]);
  });

  test('deleted there, only the schedule edited here: ask', async () => {
    await editSchedule(await getSch(), ['08:45']);
    await download({ medications: [med(id, { version: 2, deleted_at: T0 })], schedules: [sch(sid, id, { [slot1]: '08:00' }, { version: 2, deleted_at: T0 })] });
    assert.deepEqual(await conflicts(), [{ kind: 'edited_here_deleted_there', v: 2 }]);
    assert.deepEqual(times(await getSch()), ['08:45']);
  });

  test('two devices added a schedule', async () => {
    const m = await medications.create(randomUUID(), INPUT);
    await addSchedule(m, ['09:00']);
    const other = randomUUID();
    await download({ medications: [med(m.id, { ...row({}), name: 'Testalin', dosage_amount: 2.5, form: 'tablet' })], schedules: [sch(other, m.id, { [randomUUID()]: '07:00' })] });
    assert.deepEqual(times(await schedules.getForMedication(m.id)), ['09:00']);
    assert.deepEqual(await conflicts(), [{ kind: 'second_schedule', v: 1 }]);
  });

  test('a new schedule there for a medicine archived here arrives paused', async () => {
    const m = await medications.create(randomUUID(), INPUT);
    await medications.setActive(m.id, m.version, false);
    await download({ medications: [med(m.id, { name: 'Testalin', dosage_amount: 2.5, form: 'tablet' })], schedules: [sch(randomUUID(), m.id, { [randomUUID()]: '07:00' })] });
    assert.equal((await schedules.getForMedication(m.id)).isActive, false);
    assert.equal((await medications.get(m.id)).isActive, false);
  });

  test('old deletions are dropped after a month, unless something still waits', async () => {
    const [old, recent, waiting] = [randomUUID(), randomUUID(), randomUUID()];
    await download({ medications: [med(old), med(recent), med(waiting)], schedules: [sch(randomUUID(), old, { [randomUUID()]: '07:00' })] });
    await download({ medications: [med(old, { version: 2, deleted_at: '2025-11-01T00:00:00+00:00' }), med(recent, { version: 2, deleted_at: '2026-01-01T00:00:00+00:00' })] });
    await medications.remove(id, (await getMed()).version);
    await medications.remove(waiting, (await medications.get(waiting)).version);
    clock += 40 * 86_400_000;
    await download({ ...FULL, medications: [med(old, { version: 2, deleted_at: '2025-11-01T00:00:00+00:00' })] });
    // The deletion of these hasn't been sent.
    assert.deepEqual((await all('SELECT id FROM medications')).map((x) => x.id).sort(), [id, waiting].sort());
  });
});

describe('decisions', () => {
  let id, sid, slot1;
  beforeEach(async () => {
    [id, sid, slot1] = [randomUUID(), randomUUID(), randomUUID()];
    await download({ ...FULL, medications: [med(id)], schedules: [sch(sid, id, { [slot1]: '08:00' })] });
  });
  const decide = (entity, recordId, choice, serverVersion) => resolveConflict(db, { entity, id: recordId, choice, serverVersion }, ctx());
  const bothEdited = async () => {
    await medications.update(id, (await medications.get(id)).version, { ...INPUT, notes: 'mine' });
    await download({ medications: [med(id, { version: 2, notes: 'theirs' })] });
  };
  const fullNeeded = async () => (await all('SELECT last_full_pull_at AS t FROM meta'))[0].t === null;

  test('theirs', async () => {
    await bothEdited();
    assert.equal(await decide('medication', id, 'theirs', 2), 'done');
    assert.equal((await medications.get(id)).notes, 'theirs');
    assert.deepEqual([await conflicts(), await outbox()], [[], []]);
    assert.ok(await fullNeeded());
  });

  test('mine: sent against the version that was shown', async () => {
    await bothEdited();
    await decide('medication', id, 'mine', 2);
    assert.equal((await medications.get(id)).notes, 'mine');
    assert.deepEqual([await conflicts(), await outbox()], [[], [{ t: 'medication', op: 'UPDATE', state: 'pending', v: 2 }]]);
  });

  test('the server changed while the question was open: nothing is done', async () => {
    await bothEdited();
    await download({ medications: [med(id, { version: 3, notes: 'newer' })] });
    assert.equal(await decide('medication', id, 'theirs', 2), 'changed');
    assert.equal((await medications.get(id)).notes, 'mine');
    assert.equal((await conflicts()).length, 1);
    assert.equal(await decide('medication', randomUUID(), 'theirs', 1), 'changed');
  });

  test('deleted there, kept here: saved as new, with its schedule', async () => {
    await medications.update(id, (await medications.get(id)).version, { ...INPUT, notes: 'mine' });
    await download({ medications: [med(id, { version: 2, deleted_at: T0 })], schedules: [sch(sid, id, { [slot1]: '08:00' }, { version: 2, deleted_at: T0 })] });
    await decide('medication', id, 'mine', 2);
    const [m, ...rest] = await medications.list();
    assert.deepEqual([rest.length, m.notes, m.id === id], [0, 'mine', false]);
    const s = await schedules.getForMedication(m.id);
    assert.ok(times(s)[0] === '08:00' && s.slots[0].id !== slot1);
    assert.deepEqual((await outbox()).map((o) => [o.t, o.op]).sort(), [['medication', 'CREATE'], ['schedule', 'CREATE']]);
  });

  test('two schedules: theirs replaces mine; mine deletes theirs first', async () => {
    for (const choice of ['theirs', 'mine']) {
      const m = await medications.create(randomUUID(), INPUT);
      const s = await addSchedule(m, ['09:00']);
      await download({ medications: [med(m.id, { name: 'Testalin', dosage_amount: 2.5, form: 'tablet' })], schedules: [sch(randomUUID(), m.id, { [randomUUID()]: '07:00' })] });
      assert.equal(await decide('schedule', s.id, choice, 1), 'done');
      assert.deepEqual(times(await schedules.getForMedication(m.id)), [choice === 'mine' ? '09:00' : '07:00']);
      assert.deepEqual((await outbox()).map((o) => o.op).sort(), choice === 'mine' ? ['CREATE', 'DELETE'] : []);
    }
  });

  test('their running schedule, for a medicine archived here, is kept paused', async () => {
    await editSchedule(await schedules.getForMedication(id), ['08:45']);
    await medications.setActive(id, (await medications.get(id)).version, false);
    await download({ schedules: [sch(sid, id, { [slot1]: '10:00' }, { version: 2 })] });
    await decide('schedule', sid, 'theirs', 2);
    const s = await schedules.getForMedication(id);
    assert.deepEqual([times(s), s.isActive], [['10:00'], false]);
  });

  test('deleted and replaced here, edited there: theirs brings the old one back alone', async () => {
    await schedules.remove(await schedules.getForMedication(id));
    await addSchedule({ id }, ['09:00']);
    await download({ schedules: [sch(sid, id, { [slot1]: '10:00' }, { version: 2 })] });
    assert.deepEqual(await conflicts(), [{ kind: 'deleted_here_edited_there', v: 2 }]);
    await decide('schedule', sid, 'theirs', 2);
    assert.deepEqual(times(await schedules.getForMedication(id)), ['10:00']);
    assert.deepEqual(await outbox(), []);
  });
});

describe('what needs the user', () => {
  let id, sid, slot1;
  beforeEach(async () => {
    [id, sid, slot1] = [randomUUID(), randomUUID(), randomUUID()];
    await download({ ...FULL, medications: [med(id)], schedules: [sch(sid, id, { [slot1]: '08:00' })] });
  });
  const edit = async (x) => medications.update(id, (await medications.get(id)).version, { ...INPUT, name: 'Placebex', ...x });
  const refuse = (entity, recordId) =>
    db.write((w) => w.run("UPDATE outbox SET state = 'failed', last_error = 'invalid', attempts = 1 WHERE entity_type = ? AND entity_id = ?", entity, recordId));

  test('nothing, normally', async () => assert.deepEqual(await listAttention(db), []));

  test('both versions of a medicine, and whether this phone still reminds', async () => {
    await edit({ notes: 'mine' });
    await download({ medications: [med(id, { version: 2, notes: 'theirs' })] });
    assert.deepEqual(await listAttention(db), [{ entity: 'medication', id, medicationId: id, name: 'Placebex', state: 'conflict', stoppedThere: null }]);
    let v = await readConflict(db, 'medication', id);
    assert.deepEqual([v.kind, v.mine.notes, v.theirs.notes, v.serverVersion, v.stoppedThere], ['both_edited', 'mine', 'theirs', 2, null]);
    // Archived there, with its schedule, while it goes on here.
    await download({ medications: [med(id, { version: 3, is_active: false })] });
    assert.equal((await listAttention(db))[0].stoppedThere, 'archived');
    // Nothing to warn about once it is paused here as well.
    await schedules.setActive(await schedules.getForMedication(id), false);
    assert.equal((await readConflict(db, 'medication', id)).stoppedThere, null);
    assert.equal(await readConflict(db, 'medication', randomUUID()), null);
  });

  test('a schedule: edited twice, replaced, or added twice', async () => {
    const s = await schedules.getForMedication(id);
    await editSchedule(s, ['09:00']);
    await download({ schedules: [sch(sid, id, { [slot1]: '10:00' }, { version: 2 })] });
    let v = await readConflict(db, 'schedule', sid);
    assert.deepEqual([v.entity, v.kind, v.name, v.mine.slots.filter((x) => !x.deletedAt).map((x) => x.localTime), v.theirs.slots[0].localTime], ['schedule', 'both_edited', 'Placebex', ['09:00'], '10:00']);
    await download({ schedules: [sch(randomUUID(), id, { [randomUUID()]: '11:00' }), sch(sid, id, { [slot1]: '10:00' }, { version: 3, deleted_at: T0 })] });
    v = await readConflict(db, 'schedule', sid);
    assert.deepEqual([v.kind, v.theirs.slots[0].localTime, v.stoppedThere], ['both_edited', '11:00', null]);

    const m = await medications.create(randomUUID(), INPUT);
    const mine = await addSchedule(m, ['12:00']);
    await download({ medications: [med(m.id, { name: 'Testalin', dosage_amount: 2.5, form: 'tablet' })], schedules: [sch(randomUUID(), m.id, { [randomUUID()]: '07:00' })] });
    assert.equal((await readConflict(db, 'schedule', mine.id)).kind, 'second_schedule');
  });

  test('combined by hand: the edit and the decision are one change', async () => {
    await edit({ notes: 'mine' });
    await download({ medications: [med(id, { version: 2, notes: 'theirs' })] });
    const decision = { entity: 'medication', id, choice: 'mine', edit: { ...INPUT, name: 'Placebex', notes: 'mine and theirs' } };
    assert.equal(await resolveConflict(db, { ...decision, serverVersion: 1 }, ctx()), 'changed');
    assert.equal((await medications.get(id)).notes, 'mine');
    assert.equal(await resolveConflict(db, { ...decision, serverVersion: 2 }, ctx()), 'done');
    assert.equal((await medications.get(id)).notes, 'mine and theirs');
    assert.deepEqual(await outbox(), [{ t: 'medication', op: 'UPDATE', state: 'pending', v: 2 }]);
  });

  test('a refused change: tried again, or given up', async () => {
    await edit({ notes: 'mine' });
    await refuse('medication', id);
    assert.deepEqual((await listAttention(db)).map((i) => [i.state, i.stoppedThere]), [['failed', null]]);
    await retryRefused(db, 'medication', id, T0);
    assert.deepEqual(await all('SELECT state, attempts, last_error FROM outbox'), [{ state: 'pending', attempts: 0, last_error: null }]);
    await discardRefused(db, 'medication', id, ctx()); // Not refused any more: left alone.
    assert.equal((await medications.get(id)).notes, 'mine');
    await refuse('medication', id);
    await discardRefused(db, 'medication', id, ctx());
    assert.equal((await medications.get(id)).notes, null);
    assert.deepEqual(await outbox(), []);
  });

  test('a refused new medicine is given up with its schedule', async () => {
    const m = await medications.create(randomUUID(), INPUT);
    await addSchedule(m);
    await refuse('medication', m.id);
    await discardRefused(db, 'medication', m.id, ctx());
    assert.deepEqual((await medications.list()).map((x) => x.id), [id]);
    assert.deepEqual(await outbox(), []);
  });

  test('a refused schedule goes back to the one in the account, or away', async () => {
    const s = await schedules.getForMedication(id);
    await editSchedule(s, ['09:00']);
    await refuse('schedule', sid);
    await discardRefused(db, 'schedule', sid, ctx());
    assert.deepEqual(times(await schedules.getForMedication(id)), ['08:00']);
    const m = await medications.create(randomUUID(), INPUT);
    const added = await addSchedule(m);
    await refuse('schedule', added.id);
    await discardRefused(db, 'schedule', added.id, ctx());
    assert.equal(await schedules.getForMedication(m.id), null);
    assert.equal((await medications.get(m.id)).id, m.id);
  });
});
