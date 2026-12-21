/**
 * Plans saved with every change, and doses recorded on the phone, on this
 * computer's SQLite. No network. Fixed times, fictional data only.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, afterEach, beforeEach, describe, test } from 'node:test';

import { loadTs } from './load-ts.mjs';
import { createNodeSqlite } from './node-sqlite.mjs';

const { openLocalDatabase } = loadTs('src/data/local/database.ts');
const { createLocalRepositories } = loadTs('src/data/local/repositories.ts');
const { applyDownload, resolveConflict } = loadTs('src/data/local/apply.ts');
const { discardRefused } = loadTs('src/data/local/attention.ts');
const { readPlans } = loadTs('src/data/local/plans.ts');
const { waitingMedications } = loadTs('src/data/local/outbox.ts');
const { assignSlots } = loadTs('src/domain/schedule.ts');

const sqlite = createNodeSqlite();
after(sqlite.cleanUp);

const INPUT = {
  name: 'Testalin', genericName: null, dosageAmount: 5, dosageUnit: 'mg', form: 'tablet', route: null,
  instructions: null, notes: null, startDate: null, endDate: null,
};
const PATTERN = { frequencyType: 'daily', intervalDays: null, daysOfWeek: null, timezoneMode: 'device', startDate: '2026-01-01', endDate: null };
const T0 = '2026-01-01T00:00:00+00:00';
const kind = (k) => (e) => ['DoseError', 'MedicationError', 'ScheduleError'].includes(e.name) && e.kind === k;

let owner, db, medications, schedules, doses, clock, zone, saved, errors;
const iso = (ms) => new Date(ms).toISOString();
/** Sets the phone's clock. Every change after it is a second later. */
const at = (text) => (clock = Date.parse(`${text.replace(' ', 'T')}:00Z`));
const now = () => new Date((clock += 1000));
const ctx = () => ({ at: now().toISOString(), newId: randomUUID, zone });
const all = (sql, ...v) => db.read((r) => r.all(sql, ...v)).then((rows) => rows.map((r) => ({ ...r })));

const profile = (x = {}) => ({
  id: owner, display_name: 'Sam', avatar_url: null, home_timezone: 'UTC', timezone_mode: 'home', locale: 'en', show_med_name_on_notifications: false,
  grace_window_minutes: 120, app_role: 'user', onboarding_completed_at: T0, version: 1, deleted_at: null, created_at: T0, updated_at: T0, ...x,
});
const download = (x = {}) =>
  applyDownload(db, { user_id: owner, server_time: T0, full: false, profile: null, medications: [], schedules: [], ...x }, ctx());

const open = async () => {
  db = await openLocalDatabase({ userId: owner, open: sqlite.open, now });
  ({ medications, schedules, doses } = createLocalRepositories({
    db, now, newId: randomUUID, zone: () => zone, onSaved: () => saved++, onError: (...e) => errors.push(e),
  }));
};
beforeEach(async () => {
  owner = randomUUID();
  zone = 'UTC';
  saved = 0;
  errors = [];
  at('2026-01-05 06:00');
  await open();
  await download({ full: true, profile: profile() });
});
afterEach(() => db.close());

const saveSchedule = (m, times, old = null, x = {}) => {
  const rows = times.map((t, i) => ({ slotId: old?.slots[i]?.id ?? null, localTime: t, label: null }));
  return schedules.save({
    id: old?.id ?? randomUUID(), medicationId: m.id, expectedVersion: old?.version ?? null, input: { ...PATTERN, ...x, slots: rows },
    slots: assignSlots(old?.slots ?? [], rows, randomUUID), timezone: 'UTC',
  });
};
/** A medicine with a schedule, added on 5 January at 06:00, with tracking begun. */
const start = async (times = ['08:00', '20:00'], x = {}) => {
  const m = await medications.create(randomUUID(), { ...INPUT, ...x });
  const s = await saveSchedule(m, times);
  await doses.today();
  return { m, s };
};
const line = (d) => `${d.scheduledLocalDate.slice(8)} ${d.scheduledLocalTime} ${d.state}`;
const lines = async (promise) => (await promise).doses.map(line);
const taken = (takenAt, note = null) => ({ status: 'taken', takenAt, note });
const SKIPPED = { status: 'skipped', takenAt: null, note: null };
const BACK = { status: 'pending', takenAt: null, note: null };
const find = async (time) => (await doses.today()).doses.find((d) => d.scheduledLocalTime === time);
const outbox = () => all("SELECT operation AS op, state, expected_version AS v, medication_id AS m FROM outbox WHERE entity_type = 'dose'");

describe('every change saves its plan', () => {
  const plans = () => db.read((r) => readPlans(r));
  const summary = async (entity) =>
    (await plans())
      .filter((p) => p.entity === entity)
      .map(({ content: c, validFrom }) =>
        [validFrom.slice(8, 16), entity === 'medication' ? `${c.name} ${c.dosage_amount} ${c.end_date}` : c.slots.map((x) => x.time).join('+'), c.is_active ? '' : 'stopped', c.deleted ? 'deleted' : ''].filter(Boolean).join(' '),
      );

  test('of a medication: added, edited, archived, restored, deleted', async () => {
    const m = await medications.create(randomUUID(), INPUT);
    at('2026-01-06 10:00');
    let r = await medications.update(m.id, m.version, { ...INPUT, name: 'Forte', dosageAmount: 10, endDate: '2026-02-01' });
    at('2026-01-07 10:00');
    r = await medications.setActive(m.id, r.version, false);
    at('2026-01-08 10:00');
    r = await medications.setActive(m.id, r.version, true);
    at('2026-01-09 10:00');
    // Waits for the server's answer, so that deleting it leaves something behind.
    await db.write((w) => w.run('UPDATE outbox SET ever_sent = 1'));
    await medications.remove(m.id, r.version);
    assert.deepEqual(await summary('medication'), [
      '05T06:00 Testalin 5 null', '06T10:00 Forte 10 2026-02-01', '07T10:00 Forte 10 2026-02-01 stopped', '08T10:00 Forte 10 2026-02-01', '09T10:00 Forte 10 2026-02-01 deleted',
    ]);
  });

  test('of a schedule: added, moved, changed pattern, paused, resumed, deleted', async () => {
    const m = await medications.create(randomUUID(), INPUT);
    let s = await saveSchedule(m, ['08:00']);
    at('2026-01-06 10:00');
    s = await saveSchedule(m, ['09:00', '20:00'], s);
    at('2026-01-07 10:00');
    s = await saveSchedule(m, ['09:00', '20:00'], s, { frequencyType: 'weekly', daysOfWeek: [1] });
    at('2026-01-08 10:00');
    s = await schedules.setActive(s, false);
    at('2026-01-09 10:00');
    s = await schedules.setActive(s, true);
    at('2026-01-10 10:00');
    await db.write((w) => w.run('UPDATE outbox SET ever_sent = 1'));
    await schedules.remove(s);
    assert.deepEqual(await summary('schedule'), [
      '05T06:00 08:00', '06T10:00 09:00+20:00', '07T10:00 09:00+20:00', '08T10:00 09:00+20:00 stopped', '09T10:00 09:00+20:00', '10T10:00 deleted',
    ]);
    const weekly = (await plans()).filter((p) => p.entity === 'schedule')[2].content;
    assert.deepEqual([weekly.frequency_type, weekly.days_of_week], ['weekly', [1]]);
  });

  test('archiving and deleting a medication reach its schedule at the same moment', async () => {
    const { m } = await start(['08:00']);
    await db.write((w) => w.run('UPDATE outbox SET ever_sent = 1'));
    at('2026-01-06 10:00');
    const r = await medications.setActive(m.id, m.version, false);
    at('2026-01-07 10:00');
    await medications.remove(m.id, r.version);
    const moments = async (entity) => (await plans()).filter((p) => p.entity === entity).slice(1).map((p) => p.validFrom);
    assert.equal((await moments('schedule')).length, 2);
    assert.deepEqual(await moments('schedule'), await moments('medication'));
  });

  test('notes, instructions and saving the same again add nothing', async () => {
    const { m, s } = await start();
    const before = (await plans()).length;
    const r = await medications.update(m.id, m.version, { ...INPUT, notes: 'private', instructions: 'private' });
    await medications.update(m.id, r.version, { ...INPUT, notes: 'private', instructions: 'private' });
    await saveSchedule(m, ['08:00', '20:00'], s);
    assert.equal((await plans()).length, before);
    assert.ok(!JSON.stringify(await plans()).includes('private'));
  });

  test('changed and changed back before it was sent: both are plans', async () => {
    const { m, s } = await start(['08:00']);
    await db.write((w) => w.run('UPDATE plan_revisions SET version = 1')); // As if the server's had arrived.
    const moved = await saveSchedule(m, ['09:00'], s);
    await saveSchedule(m, ['08:00'], moved);
    assert.deepEqual(await summary('schedule'), ['05T06:00 08:00', '05T06:00 09:00', '05T06:00 08:00']);
  });

  test('a change that fails leaves no plan', async () => {
    const { m, s } = await start();
    const before = await plans();
    await assert.rejects(medications.update(m.id, 99, { ...INPUT, name: 'Late' }), kind('conflict'));
    await assert.rejects(saveSchedule(m, ['08:00'], { ...s, version: 99 }), kind('conflict'));
    // Stopped after the change itself: neither is stored.
    await db.write((w) => w.run("CREATE TRIGGER stop BEFORE INSERT ON plan_revisions BEGIN SELECT RAISE(ABORT, 'stop'); END"));
    await assert.rejects(medications.update(m.id, m.version, { ...INPUT, name: 'Half' }), kind('unavailable'));
    await db.write((w) => w.run('DROP TRIGGER stop'));
    assert.equal((await medications.get(m.id)).name, 'Testalin');
    assert.deepEqual(await plans(), before);
  });

  test('the clock it was made with: home for home time, else the phone’s', async () => {
    await download({ profile: profile({ home_timezone: 'Asia/Kolkata', version: 2 }) });
    zone = 'America/New_York';
    const m = await medications.create(randomUUID(), INPUT);
    const s = await saveSchedule(m, ['08:00'], null, { timezoneMode: 'home' });
    await saveSchedule(m, ['08:00'], s, { timezoneMode: 'device' });
    assert.deepEqual((await plans()).map((p) => p.zone), ['America/New_York', 'Asia/Kolkata', 'America/New_York']);
  });

  test('something added and deleted before it was ever sent leaves nothing', async () => {
    const { m, s } = await start(['08:00']);
    at('2026-01-07 12:00');
    assert.equal((await doses.counts('2026-01-01', '2026-01-31')).length, 3);
    await schedules.remove(s);
    assert.deepEqual((await plans()).map((p) => p.entity), ['medication']);
    assert.deepEqual(await doses.counts('2026-01-01', '2026-01-31'), []);
    await medications.remove(m.id, m.version);
    assert.deepEqual(await plans(), []);
  });

  test('a decision between two versions counts from the moment it is made', async () => {
    const { m, s } = await start(['08:00']);
    const row = (x) => ({ user_id: owner, is_active: true, version: 1, deleted_at: null, created_at: T0, updated_at: T0, ...x });
    const server = (version, time) => row({
      id: s.id, medication_id: m.id, frequency_type: 'daily', interval_days: null, days_of_week: null, timezone_mode: 'device', timezone: 'UTC',
      start_date: '2026-01-01', end_date: null, effective_from: T0, version,
      slots: [row({ id: s.slots[0].id, schedule_id: s.id, local_time: `${time}:00`, label: null, sort_order: 0, effective_from: T0 })],
    });
    const med = row({ id: m.id, name: 'Testalin', generic_name: null, dosage_amount: 5, dosage_unit: 'mg', form: 'tablet', route: null, instructions: null, color: null, icon: null, notes: null, start_date: null, end_date: null });
    await download({ medications: [med], schedules: [server(1, '08:00')] });
    const sentPlans = () => db.write((w) => w.run('UPDATE plan_revisions SET version = 1')); // As if the server's had arrived.
    await sentPlans();
    for (const [choice, expected] of [['mine', '11:00'], ['theirs', undefined]]) {
      const cur = await schedules.getForMedication(m.id);
      at(choice === 'mine' ? '2026-01-06 10:00' : '2026-01-08 10:00');
      await saveSchedule(m, ['11:00'], { ...cur, slots: cur.slots }, choice === 'mine' ? {} : { endDate: '2026-03-01' });
      const v = choice === 'mine' ? 2 : 4;
      await download({ schedules: [server(v, '10:00')] });
      at(choice === 'mine' ? '2026-01-07 09:00' : '2026-01-09 09:00');
      assert.equal(await resolveConflict(db, { entity: 'schedule', id: s.id, choice, serverVersion: v }, ctx()), 'done');
      const unsent = (await plans()).filter((p) => p.entity === 'schedule' && p.version === null);
      assert.deepEqual(unsent.map((p) => [p.content.slots[0].time, p.validFrom.slice(8, 13)]), expected ? [[expected, '07T09']] : []);
      await db.write((w) => w.run('DELETE FROM plan_revisions WHERE version IS NULL'));
    }
  });

  test('a plan taken back leaves no hole in the days before it', async () => {
    const { m, s } = await start(['08:00']); // Last worked out on the 5th.
    await db.write(async (w) => {
      await w.run('UPDATE plan_revisions SET version = 1');
      await w.run('UPDATE medication_schedules SET base_version = 1, base_json = ?', JSON.stringify(s));
    });
    at('2026-01-08 10:00');
    await saveSchedule(m, ['09:00'], s);
    await db.write((w) => w.run("UPDATE outbox SET state = 'failed' WHERE entity_type = 'schedule'"));
    await discardRefused(db, 'schedule', s.id, ctx());
    at('2026-01-09 12:00');
    assert.deepEqual((await doses.counts('2026-01-01', '2026-01-31')).map((c) => c.date.slice(8)), ['05', '06', '07', '08', '09']);
  });

  test('a refused change that is given up takes its plan back', async () => {
    const { m } = await start();
    const before = await plans();
    await db.write((w) => w.run('UPDATE plan_revisions SET version = 1'));
    await db.write((w) => w.run("UPDATE medications SET base_version = 1, base_json = ?", JSON.stringify(m)));
    await medications.update(m.id, m.version, { ...INPUT, name: 'Refused' });
    await db.write((w) => w.run("UPDATE outbox SET state = 'failed' WHERE entity_type = 'medication'"));
    await discardRefused(db, 'medication', m.id, ctx());
    assert.deepEqual((await plans()).map((p) => p.content), before.map((p) => p.content));
  });
});

describe('what was due', () => {
  test('today: upcoming, due, missed, soonest first', async () => {
    await start(['08:00', '12:00', '20:00']);
    assert.deepEqual(await lines(doses.today()), ['05 08:00 upcoming', '05 12:00 upcoming', '05 20:00 upcoming']);
    at('2026-01-05 12:30');
    assert.deepEqual(await lines(doses.today()), ['05 08:00 missed', '05 12:00 due', '05 20:00 upcoming']);
  });

  test('a late dose of yesterday stays until its limit', async () => {
    await start(['08:00', '23:30']);
    at('2026-01-06 00:30');
    assert.deepEqual(await lines(doses.today()), ['05 23:30 due', '06 08:00 upcoming', '06 23:30 upcoming']);
    at('2026-01-06 01:31');
    assert.deepEqual(await lines(doses.today()), ['06 08:00 upcoming', '06 23:30 upcoming']);
    assert.deepEqual(await lines(doses.day('2026-01-05')), ['05 08:00 missed', '05 23:30 missed']);
  });

  test('the limit is the account’s', async () => {
    await start(['08:00']);
    await download({ profile: profile({ grace_window_minutes: 30, version: 2 }) });
    at('2026-01-05 08:29');
    assert.deepEqual(await lines(doses.today()), ['05 08:00 due']);
    at('2026-01-05 08:30');
    assert.deepEqual(await lines(doses.today()), ['05 08:00 missed']);
  });

  test('tracking begins once; doses still within the limit count, earlier ones don’t', async () => {
    const m = await medications.create(randomUUID(), INPUT);
    await saveSchedule(m, ['05:00', '07:00', '09:00']);
    // As after an update: the records are there, the plans and the start aren't.
    await db.write(async (w) => {
      await w.run('DELETE FROM plan_revisions');
      await w.run("UPDATE medications SET changed_at = '2026-01-01T00:00:00.000Z'");
      await w.run("UPDATE medication_schedules SET changed_at = '2026-01-01T00:00:00.000Z'");
    });
    at('2026-01-06 08:00');
    assert.deepEqual(await lines(doses.today()), ['06 07:00 due', '06 09:00 upcoming']);
    const [first] = await all('SELECT tracking_from AS f, tracking_zone AS z FROM meta');
    assert.deepEqual(first, { f: '2026-01-06T06:00:01.000Z', z: 'UTC' });
    at('2026-01-07 08:00');
    await doses.today();
    assert.deepEqual((await all('SELECT tracking_from AS f, tracking_zone AS z FROM meta'))[0], first);
    assert.deepEqual(await lines(doses.day('2026-01-06')), ['06 07:00 missed', '06 09:00 missed']);
  });

  test('a change made offline before the update counts from when it was made', async () => {
    const m = await medications.create(randomUUID(), INPUT);
    await saveSchedule(m, ['08:00']);
    await db.write(async (w) => {
      await w.run('DELETE FROM plan_revisions');
      await w.run("UPDATE medication_schedules SET changed_at = '2026-01-06T08:30:00.000Z'");
    });
    at('2026-01-06 09:00');
    assert.deepEqual(await lines(doses.today()), []); // 08:00 belonged to a plan nobody knows any more.
    at('2026-01-07 09:00');
    assert.deepEqual(await lines(doses.today()), ['07 08:00 due']);
  });

  test('moved, renamed and paused: each day keeps its own plan', async () => {
    const { m, s } = await start(['08:00']);
    at('2026-01-06 08:30');
    const moved = await saveSchedule(m, ['09:00'], s);
    await medications.update(m.id, m.version, { ...INPUT, name: 'Forte', dosageAmount: 10 });
    at('2026-01-07 12:00');
    const paused = await schedules.setActive(moved, false);
    at('2026-01-09 12:00');
    await schedules.setActive(paused, true);
    at('2026-01-10 12:00');
    const days = await Promise.all(['05', '06', '07', '08', '09', '10'].map((d) => doses.day(`2026-01-${d}`)));
    assert.deepEqual(days.map((d) => d.doses.map((x) => `${x.scheduledLocalTime} ${x.medicationName} ${x.dosageAmount}`).join()), [
      '08:00 Testalin 5', '08:00 Testalin 5,09:00 Forte 10', '09:00 Forte 10', '', '', '09:00 Forte 10',
    ]);
  });

  test('however often the app was opened, the result is the same', async () => {
    const { m, s } = await start(['08:00', '20:00']);
    at('2026-01-06 12:00');
    await saveSchedule(m, ['08:00', '21:00'], s);
    at('2026-01-12 12:00');
    const once = await all('SELECT * FROM due_doses ORDER BY occurrence_id');
    await doses.today();
    const whole = await all('SELECT * FROM due_doses ORDER BY occurrence_id');
    assert.ok(once.length < whole.length && whole.length === 15, String(whole.length));
    await db.write(async (w) => {
      await w.run('DELETE FROM due_doses');
      await w.run('UPDATE meta SET calculated_until = NULL');
    });
    for (let h = 5; h <= 12 * 24; h += 7) {
      at(iso(Date.parse('2026-01-01T00:00:00Z') + h * 3_600_000).slice(0, 16).replace('T', ' '));
      await doses.today();
    }
    at('2026-01-12 12:00');
    await doses.today();
    assert.deepEqual(await all('SELECT * FROM due_doses ORDER BY occurrence_id'), whole);
  });

  test('a clock that was wrong leaves nothing behind', async () => {
    await start(['08:00']);
    at('2026-03-01 12:00');
    assert.equal((await doses.counts('2026-01-01', '2026-12-31')).length, 56);
    at('2026-01-06 08:30');
    assert.deepEqual(await lines(doses.today()), ['06 08:00 due']);
    assert.deepEqual(await doses.counts('2026-01-01', '2026-12-31'), [{ date: '2026-01-05', taken: 0, skipped: 0, missed: 1 }]);
  });

  test('travel: past days stay, no dose is doubled or lost', async () => {
    zone = 'Asia/Kolkata';
    await start(['08:00', '20:00']); // Added at 11:30 there.
    at('2026-01-08 04:00');
    await doses.today();
    const past = await doses.counts('2026-01-01', '2026-01-31');
    for (const there of ['America/Los_Angeles', 'Pacific/Auckland', 'Asia/Kolkata']) {
      zone = there;
      const counts = await doses.counts('2026-01-01', '2026-01-31');
      assert.deepEqual(counts.filter((c) => c.date <= '2026-01-06'), past.filter((c) => c.date <= '2026-01-06'), there);
    }
    assert.deepEqual(await doses.counts('2026-01-01', '2026-01-31'), past);
  });

  test('a new home time zone moves no recorded dose and no older day', async () => {
    const m = await medications.create(randomUUID(), INPUT);
    await saveSchedule(m, ['08:00'], null, { timezoneMode: 'home' });
    await doses.today();
    at('2026-01-05 08:10');
    const dose = await find('08:00');
    await doses.answer(dose.occurrenceId, null, taken('2026-01-05T08:05:00.000Z'));
    at('2026-01-08 12:00');
    await doses.today();
    const kept = (d) => [d.scheduledLocalDate, d.scheduledLocalTime, d.timezone, d.scheduledAt, d.state, d.record?.takenAt];
    const before = await doses.get(dose.occurrenceId);
    const older = (await doses.counts('2026-01-01', '2026-01-05'));
    await download({ profile: profile({ home_timezone: 'Asia/Kolkata', version: 2 }) });
    await doses.today();
    const after = await doses.get(dose.occurrenceId);
    assert.deepEqual(kept(after.dose), kept(before.dose));
    assert.deepEqual(after.history, before.history);
    assert.deepEqual(await doses.counts('2026-01-01', '2026-01-05'), older);
    assert.deepEqual(older, [{ date: '2026-01-05', taken: 1, skipped: 0, missed: 0 }]);
    // From now on the dose is at 08:00 in the new home zone.
    at('2026-01-09 02:00');
    assert.deepEqual((await doses.today()).doses.map((d) => [d.scheduledLocalTime, d.timezone, d.scheduledAt]).slice(-1), [
      ['08:00', 'Asia/Kolkata', '2026-01-09T02:30:00.000Z'],
    ]);
  });

  test('a long trip, landing at any hour: every past day keeps its dose', async () => {
    zone = 'America/Los_Angeles';
    await start(['08:00']);
    for (let hour = 0; hour < 24; hour++) {
      zone = 'America/Los_Angeles';
      at(`2026-01-${15 + Math.floor(hour / 24)} ${String(hour).padStart(2, '0')}:30`);
      await doses.today();
      zone = 'Asia/Kolkata';
      const missed = (await doses.counts('2026-01-05', '2026-01-14')).map((c) => `${c.date.slice(8)}:${c.missed}`);
      assert.deepEqual(missed, ['05', '06', '07', '08', '09', '10', '11', '12', '13', '14'].map((d) => `${d}:1`), `landed at ${hour}:30`);
    }
  });

  test('flying east over a dose: it is still asked for', async () => {
    zone = 'Europe/London';
    await start(['08:00']);
    at('2026-01-06 07:10');
    assert.deepEqual(await lines(doses.today()), ['06 08:00 upcoming']);
    zone = 'Asia/Kolkata'; // 08:00 there was at 02:30 UTC, before the app last looked.
    at('2026-01-06 07:20');
    assert.deepEqual(await lines(doses.today()), ['06 08:00 missed']);
  });

  test('flying west before taking it: planned for 08:00 there', async () => {
    zone = 'Asia/Kolkata';
    await start(['20:00']);
    at('2026-01-06 14:40');
    assert.deepEqual(await lines(doses.today()), ['06 20:00 due']);
    zone = 'America/New_York';
    const r = await doses.today();
    assert.deepEqual(r.doses.map((d) => [line(d), d.scheduledAt, d.timezone]), [['06 20:00 upcoming', '2026-01-07T01:00:00.000Z', 'America/New_York']]);
  });

  test('a schedule that can’t be worked out is counted, and the others are shown', async () => {
    await start(['08:00']);
    const other = await medications.create(randomUUID(), { ...INPUT, name: 'Placebex' });
    await saveSchedule(other, ['09:00']);
    await db.write((w) => w.run("UPDATE plan_revisions SET content = json_set(content, '$.frequency_type', 'hourly') WHERE medication_id = ? AND entity = 'schedule'", other.id));
    const r = await doses.today();
    assert.deepEqual([r.doses.map(line), r.failed], [['05 08:00 upcoming'], 1]);
  });
});

describe('recording', () => {
  test('taken: stored with its copy of the medicine, its history and one waiting entry', async () => {
    const { m } = await start();
    at('2026-01-05 08:10');
    const before = saved;
    const d = await find('08:00');
    const r = await doses.answer(d.occurrenceId, null, taken('2026-01-05T08:05:00.000Z'));
    assert.deepEqual([r.state, r.waiting, r.corrected, r.record.takenAt, r.record.version, r.record.userId], ['taken', true, false, '2026-01-05T08:05:00.000Z', null, owner]);
    assert.deepEqual(await outbox(), [{ op: 'CREATE', state: 'pending', v: null, m: null }]);
    assert.equal(saved, before + 1); // Asks for a sync once; looking doesn't.
    const { history } = await doses.get(d.occurrenceId);
    assert.deepEqual(history.map((h) => [h.version, h.fromStatus, h.toStatus, h.reason]), [[null, null, 'taken', 'answer']]);

    at('2026-01-05 09:00');
    await medications.update(m.id, m.version, { ...INPUT, name: 'Renamed', dosageAmount: 99, form: 'capsule' });
    const [stored] = (await doses.day('2026-01-05')).doses;
    assert.deepEqual([stored.medicationName, stored.dosageAmount, stored.form, stored.scheduledLocalTime], ['Testalin', 5, 'tablet', '08:00']);
  });

  test('it is there after closing and opening again', async () => {
    await start();
    at('2026-01-05 08:10');
    await doses.answer((await find('08:00')).occurrenceId, null, SKIPPED);
    await db.close();
    await open();
    assert.deepEqual(await lines(doses.today()), ['05 08:00 skipped', '05 20:00 upcoming']);
    assert.equal((await outbox()).length, 1);
  });

  test('corrections and taking back: every answer is kept, still one entry', async () => {
    await start();
    at('2026-01-05 08:10');
    const { occurrenceId: id } = await find('08:00');
    const t = taken('2026-01-05T08:05:00.000Z');
    await doses.answer(id, null, t);
    await doses.answer(id, t, { ...t, note: 'with food' });
    let r = await doses.answer(id, { ...t, note: 'with food' }, SKIPPED);
    assert.deepEqual([r.state, r.corrected], ['skipped', true]);
    r = await doses.answer(id, SKIPPED, BACK);
    assert.deepEqual([r.state, r.record.status], ['due', 'pending']);
    r = await doses.answer(id, BACK, t);
    const { history } = await doses.get(id);
    assert.deepEqual(history.map((h) => `${h.fromStatus}>${h.toStatus}:${h.reason}`), [
      'null>taken:answer', 'taken>taken:note', 'taken>skipped:correction', 'skipped>pending:correction', 'pending>taken:answer',
    ]);
    assert.equal(new Set(history.map((h) => h.answerId)).size, 5);
    assert.equal((await outbox()).length, 1);
  });

  test('taken back after the limit: missed again', async () => {
    await start(['08:00']);
    at('2026-01-05 08:10');
    const { occurrenceId: id } = await find('08:00');
    await doses.answer(id, null, SKIPPED);
    at('2026-01-05 12:00');
    assert.equal((await doses.answer(id, SKIPPED, BACK)).state, 'missed');
    assert.deepEqual(await doses.counts('2026-01-05', '2026-01-05'), [{ date: '2026-01-05', taken: 0, skipped: 0, missed: 1 }]);
  });

  test('a missed dose can be recorded later', async () => {
    await start(['08:00']);
    at('2026-01-07 12:00');
    const [d] = (await doses.day('2026-01-05')).doses;
    assert.equal(d.state, 'missed');
    const r = await doses.answer(d.occurrenceId, null, taken('2026-01-05T08:20:00.000Z'));
    assert.deepEqual([r.state, r.corrected], ['taken', false]);
  });

  test('early on its own day, also after the schedule was moved away', async () => {
    const { m, s } = await start(['20:00']);
    const d = await find('20:00');
    assert.equal(d.state, 'upcoming');
    await doses.answer(d.occurrenceId, null, taken(iso(clock)));
    await saveSchedule(m, ['21:00'], s);
    assert.deepEqual(await lines(doses.today()), ['05 20:00 taken', '05 21:00 upcoming']);
    at('2026-01-05 23:59');
    assert.deepEqual(await lines(doses.today()), ['05 20:00 taken']); // The moved one isn't called missed.
    assert.deepEqual(await doses.counts('2026-01-05', '2026-01-05'), [{ date: '2026-01-05', taken: 1, skipped: 0, missed: 0 }]);
  });

  test('recorded early, taken back, then moved away: no longer planned, so not missed', async () => {
    const { m, s } = await start(['20:00']);
    const d = await find('20:00');
    await doses.answer(d.occurrenceId, null, SKIPPED);
    await doses.answer(d.occurrenceId, SKIPPED, BACK);
    await saveSchedule(m, ['21:00'], s);
    at('2026-01-06 12:00');
    assert.deepEqual(await lines(doses.day('2026-01-05')), ['05 21:00 missed']);
  });

  test('not tomorrow’s, nor one that was never planned', async () => {
    const { s, m } = await start(['08:00']);
    const { scheduledOccurrenceId } = loadTs('src/domain/occurrence-id.ts');
    const tomorrow = scheduledOccurrenceId({ medicationId: m.id, scheduleSlotId: s.slots[0].id, scheduledLocalDate: '2026-01-06', scheduledLocalTime: '08:00' });
    for (const id of [tomorrow, randomUUID()]) await assert.rejects(doses.answer(id, null, SKIPPED), kind('not-found'));
    assert.deepEqual(await outbox(), []);
  });

  test('the rules apply: nothing is stored that the server would refuse', async () => {
    await start(['08:00']);
    at('2026-01-05 08:10');
    const { occurrenceId: id } = await find('08:00');
    await assert.rejects(doses.answer(id, null, taken('2026-01-05T09:00:00Z')), kind('future'));
    await assert.rejects(doses.answer(id, null, taken('2026-01-04T07:00:00Z')), kind('too-early'));
    await assert.rejects(doses.answer(id, null, BACK), kind('nothing-to-take-back'));
    await assert.rejects(doses.answer(id, null, { ...SKIPPED, note: 'x'.repeat(501) }), kind('invalid'));
    assert.deepEqual(await all('SELECT 1 FROM dose_logs'), []);
    assert.deepEqual(errors, []); // Expected refusals aren't reported as trouble.
  });

  test('pressed twice stores one; a screen that is out of date is told', async () => {
    await start(['08:00']);
    at('2026-01-05 08:10');
    const { occurrenceId: id } = await find('08:00');
    const t = taken('2026-01-05T08:05:00.000Z');
    const [a, b] = await Promise.all([doses.answer(id, null, t), doses.answer(id, null, t)]);
    assert.deepEqual(a.record.answeredAt, b.record.answeredAt);
    assert.equal((await doses.get(id)).history.length, 1);
    await assert.rejects(doses.answer(id, null, SKIPPED), kind('conflict'));
    await assert.rejects(doses.answer(id, SKIPPED, BACK), kind('conflict'));
    await assert.rejects(doses.answer(id, t, t), kind('same'));
    assert.equal((await doses.get(id)).dose.state, 'taken');
  });

  test('the same dose of a schedule made again isn’t recorded twice', async () => {
    const { m, s } = await start(['08:00']);
    const d = await find('08:00');
    await doses.answer(d.occurrenceId, null, taken(iso(clock)));
    await schedules.remove(s);
    const again = await saveSchedule(m, ['08:00']);
    assert.deepEqual(await lines(doses.today()), ['05 08:00 taken']);
    const { scheduledOccurrenceId } = loadTs('src/domain/occurrence-id.ts');
    const twin = scheduledOccurrenceId({ medicationId: m.id, scheduleSlotId: again.slots[0].id, scheduledLocalDate: '2026-01-05', scheduledLocalTime: '08:00' });
    await assert.rejects(doses.answer(twin, null, SKIPPED), kind('conflict'));
  });

  test('answer, history and entry are stored together or not at all', async () => {
    await start(['08:00']);
    at('2026-01-05 08:10');
    const { occurrenceId: id } = await find('08:00');
    for (const table of ['dose_logs', 'dose_status_history', 'outbox']) {
      await db.write((w) => w.run(`CREATE TRIGGER stop BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'Testalin'); END`));
      await assert.rejects(doses.answer(id, null, SKIPPED), (e) => kind('unavailable')(e) && !e.message.includes('Testalin'));
      await db.write((w) => w.run('DROP TRIGGER stop'));
      const rows = await Promise.all(['dose_logs', 'dose_status_history'].map((t) => all(`SELECT 1 FROM ${t}`)));
      assert.deepEqual([...rows, await outbox()], [[], [], []], table);
    }
    assert.equal((await doses.answer(id, null, SKIPPED)).state, 'skipped');
  });

  test('a question stays open and a refused dose is sent again when it is changed', async () => {
    await start(['08:00']);
    at('2026-01-05 08:10');
    const { occurrenceId: id } = await find('08:00');
    await doses.answer(id, null, SKIPPED);
    await db.write((w) => w.run("UPDATE outbox SET state = 'conflict' WHERE entity_type = 'dose'"));
    let r = await doses.answer(id, SKIPPED, BACK);
    assert.deepEqual([r.question, (await outbox())[0].state], [true, 'conflict']);
    await db.write((w) => w.run("UPDATE outbox SET state = 'failed', attempts = 8 WHERE entity_type = 'dose'"));
    r = await doses.answer(id, BACK, SKIPPED);
    assert.deepEqual([r.question, (await outbox())[0].state], [false, 'pending']);
  });

  test('50 answers may wait for one dose, as the server takes no more at once', async () => {
    await start(['08:00']);
    at('2026-01-05 08:10');
    const { occurrenceId: id } = await find('08:00');
    let seen = null;
    for (let i = 0; i < 50; i++) {
      const next = { ...SKIPPED, note: `note ${i}` };
      await doses.answer(id, seen, next);
      seen = next;
    }
    await assert.rejects(doses.answer(id, seen, SKIPPED), kind('invalid'));
    assert.equal((await doses.get(id)).history.length, 50);
  });

  test('a waiting dose doesn’t disturb the sync of medicines', async () => {
    const { m } = await start(['08:00']);
    at('2026-01-05 08:10');
    await doses.answer((await find('08:00')).occurrenceId, null, SKIPPED);
    assert.deepEqual(await waitingMedications(db, null), [m.id]);
  });
});

describe('history', () => {
  test('after the medicine was deleted: still there, under its name, and can be corrected', async () => {
    const { m } = await start(['08:00']);
    at('2026-01-05 08:10');
    const { occurrenceId: id } = await find('08:00');
    await doses.answer(id, null, SKIPPED);
    await db.write((w) => w.run("UPDATE outbox SET ever_sent = 1"));
    at('2026-01-07 12:00');
    await medications.remove(m.id, m.version);
    assert.deepEqual(await doses.counts('2026-01-01', '2026-01-31'), [
      { date: '2026-01-05', taken: 0, skipped: 1, missed: 0 }, { date: '2026-01-06', taken: 0, skipped: 0, missed: 1 }, { date: '2026-01-07', taken: 0, skipped: 0, missed: 1 },
    ]);
    assert.deepEqual(await doses.medications(), [{ id: m.id, name: 'Testalin' }]);
    assert.equal((await doses.answer(id, SKIPPED, taken('2026-01-05T08:00:00Z'))).state, 'taken');
  });

  test('counts and days agree, for one medicine and for all', async () => {
    const { m } = await start(['08:00', '20:00']);
    const other = await medications.create(randomUUID(), { ...INPUT, name: 'Placebex' });
    await saveSchedule(other, ['09:00']);
    for (const day of ['05', '06', '07', '08']) {
      at(`2026-01-${day} 20:30`);
      const today = (await doses.today()).doses;
      if (day !== '06') await doses.answer(today.find((d) => d.scheduledLocalTime === '20:00').occurrenceId, null, taken(iso(clock)));
      if (day === '07') await doses.answer(today.find((d) => d.scheduledLocalTime === '09:00').occurrenceId, null, SKIPPED);
    }
    at('2026-01-09 06:00');
    for (const only of [undefined, m.id, other.id]) {
      const counted = await doses.counts('2026-01-05', '2026-01-08', only);
      for (const day of ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08']) {
        const list = (await doses.day(day, only)).doses;
        const n = (s) => list.filter((d) => d.state === s).length;
        const c = counted.find((x) => x.date === day) ?? { date: day, taken: 0, skipped: 0, missed: 0 };
        assert.deepEqual(c, { date: day, taken: n('taken'), skipped: n('skipped'), missed: n('missed') });
      }
    }
    assert.deepEqual((await doses.medications()).map((x) => x.name), ['Placebex', 'Testalin']);
  });

  test('ten years stay quick, without reading whole tables', async () => {
    const { m } = await start(['08:00']);
    await db.write(async (w) => {
      await w.run(`WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 21899)
        INSERT INTO due_doses SELECT printf('%036d', i), ?, 'slot' || (i % 6), date('2016-01-01', (i / 6) || ' days'), printf('%02d:00', 8 + i % 6), 'UTC',
          date('2016-01-01', (i / 6) || ' days') || printf('T%02d:00:00.000Z', 8 + i % 6), 'Testalin', NULL, NULL, NULL, NULL FROM n`, m.id);
      await w.run(`INSERT INTO dose_logs SELECT occurrence_id, ?, medication_id, schedule_slot_id, scheduled_local_date, scheduled_local_time, timezone, scheduled_at,
          medication_name, NULL, NULL, NULL, NULL, 'taken', scheduled_at, scheduled_at, NULL, 1 FROM due_doses WHERE schedule_slot_id LIKE 'slot%' AND CAST(occurrence_id AS INTEGER) % 9 <> 0`, owner);
    });
    const began = performance.now();
    for (const only of [undefined, m.id]) {
      const [c] = await doses.counts('2020-05-01', '2020-05-31', only);
      assert.equal(c.taken + c.missed, 6);
      assert.equal((await doses.day('2020-05-01', only)).doses.length, 6);
    }
    await doses.today();
    assert.ok(performance.now() - began < 1000);
  });
});

test('nothing before the first download', async () => {
  await db.close();
  owner = randomUUID();
  await open();
  for (const work of [() => doses.today(), () => doses.counts('2026-01-01', '2026-01-31'), () => doses.answer(randomUUID(), null, SKIPPED)]) {
    await assert.rejects(work, kind('not-ready'));
  }
  assert.deepEqual(await all('SELECT tracking_from AS f FROM meta'), [{ f: null }]);
});
