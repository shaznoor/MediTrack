/**
 * Phase 4 scheduling engine tests: validation, recurrence, timezones, clock
 * changes, occurrence identity and edits. Fictional data only.
 * `run-schedule-tests.mjs` repeats this file under several machine timezones.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadTs } from './load-ts.mjs';

const { scheduleInputSchema } = loadTs('../../packages/validation/src/index.ts');
const engine = loadTs('src/domain/schedule.ts');
const { resolveLocalTime, localDateOf, localTimeOf } = loadTs('src/domain/timezone.ts');
const { scheduledOccurrenceId, canonicalLocalTime } = loadTs('src/domain/occurrence-id.ts');

const { Temporal } = globalThis; // the reference calendar; newer Node versions only
const MED = 'aaaaaaaa-0000-4000-8000-000000000001';
const SCHED = 'bbbbbbbb-0000-4000-8000-000000000001';
const slotId = (n) => `cccccccc-0000-4000-8000-00000000000${n}`;
const EPOCH = '2000-01-01T00:00:00Z';

const medication = (over = {}) => ({
  id: MED, startDate: null, endDate: null, isActive: true, deletedAt: null, ...over,
});
const slot = (n, localTime, over = {}) => ({
  id: slotId(n), scheduleId: SCHED, userId: 'u', localTime, label: null, sortOrder: n,
  isActive: true, effectiveFrom: EPOCH, version: 1, deletedAt: null, createdAt: EPOCH, updatedAt: EPOCH, ...over,
});
const schedule = (over = {}) => ({
  id: SCHED, medicationId: MED, userId: 'u', frequencyType: 'daily', intervalDays: null, daysOfWeek: null,
  timezoneMode: 'home', timezone: 'Asia/Kolkata', startDate: '2026-01-01', endDate: null, isActive: true,
  effectiveFrom: EPOCH, version: 1, deletedAt: null, createdAt: EPOCH, updatedAt: EPOCH,
  slots: [slot(1, '09:00')], ...over,
});
const zones = (home = 'Asia/Kolkata', device = home) => ({ home, device });
const gen = (s, from, to, z = zones(), m = medication()) =>
  engine.generateOccurrences({ schedule: s, medication: m, zones: z, from, to });
const dates = (r) => r.occurrences.map((o) => o.scheduledLocalDate);
const ids = (r) => r.occurrences.map((o) => o.occurrenceId);
const at = (r) => r.occurrences.map((o) => o.scheduledAt);

// ---- Recurrence -----------------------------------------------------------------

test('daily: one per day, both ends of the range included', () => {
  const r = gen(schedule(), '2026-02-27', '2026-03-02');
  assert.deepEqual(dates(r), ['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02']);
  assert.equal(r.occurrences[0].scheduledAt, '2026-02-27T03:30:00.000Z');
});

test('multiple slots: each time is calculated on its own, in order', () => {
  const s = schedule({ slots: [slot(3, '20:00'), slot(1, '08:00'), slot(2, '14:00')] });
  const r = gen(s, '2026-01-05', '2026-01-06');
  assert.deepEqual(r.occurrences.map((o) => o.scheduledLocalTime), ['08:00', '14:00', '20:00', '08:00', '14:00', '20:00']);
  assert.equal(new Set(ids(r)).size, 6);
});

test('weekly: only the chosen days', () => {
  const s = schedule({ frequencyType: 'weekly', daysOfWeek: [1, 3, 5] });
  // 2026-01-05 is a Monday.
  assert.deepEqual(dates(gen(s, '2026-01-04', '2026-01-11')), ['2026-01-05', '2026-01-07', '2026-01-09']);
  const sunday = schedule({ frequencyType: 'weekly', daysOfWeek: [0] });
  assert.deepEqual(dates(gen(sunday, '2026-01-04', '2026-01-11')), ['2026-01-04', '2026-01-11']);
});

test('every N days: counted from the start date whatever range is asked for', () => {
  const s = schedule({ frequencyType: 'interval_days', intervalDays: 2, startDate: '2026-01-01' });
  assert.deepEqual(dates(gen(s, '2026-01-01', '2026-01-06')), ['2026-01-01', '2026-01-03', '2026-01-05']);
  assert.deepEqual(dates(gen(s, '2026-01-04', '2026-01-08')), ['2026-01-05', '2026-01-07']);
  // Across a leap day and a clock change the count stays in calendar days.
  const ny = schedule({ frequencyType: 'interval_days', intervalDays: 3, startDate: '2028-02-27' });
  assert.deepEqual(dates(gen(ny, '2028-02-27', '2028-03-15', zones('America/New_York'))),
    ['2028-02-27', '2028-03-01', '2028-03-04', '2028-03-07', '2028-03-10', '2028-03-13']);
});

test('once: a daily schedule limited to one date', () => {
  const s = schedule({ startDate: '2026-05-05', endDate: '2026-05-05' });
  assert.deepEqual(dates(gen(s, '2026-01-01', '2026-12-31')), ['2026-05-05']);
  assert.equal(engine.describeRecurrence(s), 'Once');
});

test('start and end dates are respected, including the medication’s own', () => {
  const s = schedule({ startDate: '2026-03-10', endDate: '2026-03-20' });
  assert.deepEqual(dates(gen(s, '2026-03-01', '2026-03-11')), ['2026-03-10', '2026-03-11']);
  assert.deepEqual(dates(gen(s, '2026-03-19', '2026-03-31')), ['2026-03-19', '2026-03-20']);
  assert.deepEqual(dates(gen(s, '2026-04-01', '2026-04-05')), []);
  const m = medication({ startDate: '2026-03-12', endDate: '2026-03-13' });
  assert.deepEqual(dates(gen(s, '2026-03-01', '2026-03-31', zones(), m)), ['2026-03-12', '2026-03-13']);
  assert.equal(engine.overlapsMedication(s, m), true);
  assert.equal(engine.overlapsMedication(s, medication({ startDate: '2026-03-21' })), false);
});

test('the medication start date does not move an every-N-days count', () => {
  const s = schedule({ frequencyType: 'interval_days', intervalDays: 2, startDate: '2026-01-01' });
  const m = medication({ startDate: '2026-01-02' });
  assert.deepEqual(dates(gen(s, '2026-01-01', '2026-01-06', zones(), m)), ['2026-01-03', '2026-01-05']);
});

test('paused, deleted and archived produce nothing', () => {
  const none = (s, m) => assert.equal(gen(s, '2026-01-01', '2026-01-31', zones(), m).occurrences.length, 0);
  none(schedule({ isActive: false }));
  none(schedule({ deletedAt: EPOCH }));
  none(schedule(), medication({ isActive: false }));
  none(schedule(), medication({ deletedAt: EPOCH }));
  none(schedule({ slots: [slot(1, '09:00', { deletedAt: EPOCH }), slot(2, '10:00', { isActive: false })] }));
});

test('limits and inconsistent input are errors, never a shortened list', () => {
  const s = schedule();
  assert.equal(gen(s, '2026-01-01', '2027-01-01').occurrences.length, 366);
  assert.throws(() => gen(s, '2026-01-01', '2027-01-02'), RangeError);
  assert.throws(() => gen(s, '2026-01-02', '2026-01-01'), RangeError);
  assert.throws(() => gen(s, 'nonsense', '2026-01-01'), RangeError);
  assert.throws(() => gen(s, '2026-01-01', '2026-01-02', zones('Mars/Base')), RangeError);
  assert.throws(() => gen(schedule({ medicationId: 'other' }), '2026-01-01', '2026-01-02'), RangeError);
  assert.throws(() => gen(schedule({ slots: [slot(1, '09:00', { scheduleId: 'x' })] }), '2026-01-01', '2026-01-02'), RangeError);
  assert.throws(() => gen(schedule({ slots: [slot(1, '09:00'), slot(2, '09:00:00')] }), '2026-01-01', '2026-01-02'), RangeError);
  assert.throws(() => gen(schedule({ frequencyType: 'interval_days', intervalDays: 0 }), '2026-01-01', '2026-01-02'), RangeError);
  assert.throws(() => gen(schedule({ frequencyType: 'monthly' }), '2026-01-01', '2026-01-02'), RangeError);
});

// ---- Timezones and clock changes ---------------------------------------------------

const instant = (d, t, z) => {
  const r = resolveLocalTime(d, t, z);
  return [new Date(r.instant).toISOString().slice(0, 16), r.shifted];
};

test('normal days and a zone without clock changes', () => {
  assert.deepEqual(instant('2026-06-15', '09:00', 'America/New_York'), ['2026-06-15T13:00', false]);
  assert.deepEqual(instant('2026-01-15', '09:00', 'Europe/London'), ['2026-01-15T09:00', false]);
  for (const d of ['2026-03-08', '2026-03-29', '2026-10-25', '2026-11-01']) {
    assert.deepEqual(instant(d, '02:30', 'Asia/Kolkata'), [`${new Date(Date.parse(d) - 864e5).toISOString().slice(0, 10)}T21:00`, false]);
  }
});

test('spring forward: first valid moment after the gap', () => {
  assert.deepEqual(instant('2026-03-08', '02:30', 'America/New_York'), ['2026-03-08T07:00', true]);
  assert.deepEqual(instant('2026-03-08', '02:00', 'America/New_York'), ['2026-03-08T07:00', true]);
  assert.deepEqual(instant('2026-03-08', '01:59', 'America/New_York'), ['2026-03-08T06:59', false]);
  assert.deepEqual(instant('2026-03-08', '03:00', 'America/New_York'), ['2026-03-08T07:00', false]);
  assert.deepEqual(instant('2026-03-29', '01:30', 'Europe/London'), ['2026-03-29T01:00', true]);
  // Half-hour change, a change at midnight, and a whole skipped day.
  assert.deepEqual(instant('2026-10-04', '02:15', 'Australia/Lord_Howe'), ['2026-10-03T15:30', true]);
  assert.deepEqual(instant('2026-04-24', '00:30', 'Africa/Cairo'), ['2026-04-23T22:00', true]);
  assert.deepEqual(instant('2011-12-30', '09:00', 'Pacific/Apia'), ['2011-12-30T10:00', true]);
});

test('fall back: the first of the two times', () => {
  assert.deepEqual(instant('2026-11-01', '01:30', 'America/New_York'), ['2026-11-01T05:30', false]);
  assert.deepEqual(instant('2026-10-25', '01:30', 'Europe/London'), ['2026-10-25T00:30', false]);
  assert.deepEqual(instant('2026-11-01', '02:00', 'America/New_York'), ['2026-11-01T07:00', false]);
});

test('every zone: agrees with Temporal around every 2026–2027 transition',
  { skip: !Temporal && 'this Node has no Temporal' }, () => {
    let checked = 0;
    for (const z of Intl.supportedValuesOf('timeZone')) {
      const days = new Set(['2026-06-15']);
      let t = Temporal.Instant.from('2026-01-01T00:00Z').toZonedDateTimeISO(z);
      while ((t = t.getTimeZoneTransition('next')) && t.year < 2028) {
        for (const d of [-1, 0, 1]) days.add(t.toPlainDate().add({ days: d }).toString());
      }
      for (const d of days) {
        for (let m = 0; m < 1440; m += 30) {
          const time = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
          const local = Temporal.PlainDateTime.from(`${d}T${time}`);
          const first = local.toZonedDateTime(z, { disambiguation: 'earlier' });
          const gap = !first.toPlainDateTime().equals(local);
          const want = (gap ? first.getTimeZoneTransition('next') : first).epochMilliseconds;
          assert.deepEqual(resolveLocalTime(d, time, z), { instant: want, shifted: gap }, `${z} ${d} ${time}`);
          checked++;
        }
      }
    }
    assert.ok(checked > 50_000, String(checked));
  });

test('clock-change days: nothing dropped or doubled, and the intended time is kept', () => {
  const s = schedule({ startDate: '2026-03-01', slots: [slot(1, '02:30')] });
  const spring = gen(s, '2026-03-07', '2026-03-09', zones('America/New_York'));
  assert.deepEqual(at(spring), ['2026-03-07T07:30:00.000Z', '2026-03-08T07:00:00.000Z', '2026-03-09T06:30:00.000Z']);
  assert.deepEqual(spring.occurrences.map((o) => o.shiftedByClockChange), [false, true, false]);
  assert.equal(spring.occurrences[1].scheduledLocalTime, '02:30');
  const fall = gen(schedule({ slots: [slot(1, '01:30')] }), '2026-10-31', '2026-11-02', zones('America/New_York'));
  assert.equal(fall.occurrences.length, 3);
  // Two times in one gap meet at the same instant but stay separate occurrences.
  const both = gen(schedule({ slots: [slot(1, '02:15'), slot(2, '02:45')] }), '2026-03-08', '2026-03-08', zones('America/New_York'));
  assert.equal(new Set(at(both)).size, 1);
  assert.equal(new Set(ids(both)).size, 2);
});

test('home mode ignores the device; device mode follows it; identity is the same', () => {
  const travelling = zones('Asia/Kolkata', 'Europe/London');
  const home = gen(schedule(), '2026-01-05', '2026-01-05', travelling);
  const device = gen(schedule({ timezoneMode: 'device' }), '2026-01-05', '2026-01-05', travelling);
  assert.deepEqual([home.timezone, at(home)[0]], ['Asia/Kolkata', '2026-01-05T03:30:00.000Z']);
  assert.deepEqual([device.timezone, at(device)[0]], ['Europe/London', '2026-01-05T09:00:00.000Z']);
  const moved = gen(schedule({ timezoneMode: 'device' }), '2026-01-05', '2026-01-05', zones('Asia/Kolkata', 'America/New_York'));
  assert.notEqual(at(moved)[0], at(device)[0]);
  assert.deepEqual([ids(home), ids(device)], [ids(moved), ids(moved)]);
});

test('the zone stored at creation is never used to calculate', () => {
  assert.equal(gen(schedule({ timezone: 'America/New_York' }), '2026-01-05', '2026-01-05').timezone, 'Asia/Kolkata');
});

test('local date and time of an instant', () => {
  assert.equal(localDateOf(Date.parse('2026-01-01T20:00:00Z'), 'Asia/Kolkata'), '2026-01-02');
  assert.equal(localTimeOf(Date.parse('2026-01-01T18:30:00Z'), 'Asia/Kolkata'), '00:00');
});

// ---- Identity and edits ---------------------------------------------------------------

test('same input gives the same result; overlapping ranges agree', () => {
  const a = gen(schedule(), '2026-01-01', '2026-01-10');
  assert.deepEqual(a, gen(schedule(), '2026-01-01', '2026-01-10'));
  assert.deepEqual(ids(a).slice(4), ids(gen(schedule(), '2026-01-05', '2026-01-10')));
});

test('"08:00" from a form and "08:00:00" from the database are one dose', () => {
  const id = (t) => scheduledOccurrenceId({ medicationId: MED, scheduleSlotId: slotId(1), scheduledLocalDate: '2026-01-01', scheduledLocalTime: t });
  assert.equal(id('08:00'), id('08:00:00'));
  for (const bad of ['8:00', '24:00', '08:00:30', '08:60', '']) assert.throws(() => canonicalLocalTime(bad), RangeError);
});

test('identity across edits', () => {
  const range = ['2026-01-05', '2026-01-11'];
  const before = gen(schedule({ slots: [slot(1, '08:00'), slot(2, '20:00')] }), ...range);
  const of = (r, n) => r.occurrences.filter((o) => o.scheduleSlotId === slotId(n)).map((o) => o.occurrenceId);

  const timeChanged = gen(schedule({ version: 2, slots: [slot(1, '08:30', { version: 2 }), slot(2, '20:00')] }), ...range);
  assert.deepEqual(of(timeChanged, 2), of(before, 2), 'the other slot is untouched');
  assert.equal(of(timeChanged, 1).some((i) => of(before, 1).includes(i)), false, 'a new time is a new dose');
  assert.equal(timeChanged.occurrences[0].revision.scheduleVersion, 2);

  const weekly = gen(schedule({ frequencyType: 'weekly', daysOfWeek: [1], slots: [slot(1, '08:00')] }), ...range);
  assert.deepEqual(ids(weekly), [of(before, 1)[0]], 'dates that still apply keep their id');

  const recreated = gen(schedule({ slots: [slot(3, '08:00'), slot(2, '20:00')] }), ...range);
  assert.equal(of(recreated, 3).some((i) => of(before, 1).includes(i)), false, 'a recreated slot is a new one');
});

test('nothing is generated from before the current revision', () => {
  // Saved at 15:00 local (09:30Z): that morning's dose was never scheduled.
  const created = schedule({ startDate: '2026-01-05', effectiveFrom: '2026-01-05T09:30:00Z', slots: [slot(1, '08:00'), slot(2, '20:00')] });
  const r = gen(created, '2026-01-05', '2026-01-06');
  assert.deepEqual(r.occurrences.map((o) => `${o.scheduledLocalDate} ${o.scheduledLocalTime}`), ['2026-01-05 20:00', '2026-01-06 08:00', '2026-01-06 20:00']);
  assert.equal(r.omittedBeforeRevision, 1);
  // Resumed after a pause: the paused days are not filled in, and later ids are unchanged.
  const all = gen(schedule(), '2026-01-01', '2026-01-10');
  const resumed = gen(schedule({ effectiveFrom: '2026-01-06T00:00:00Z' }), '2026-01-01', '2026-01-10');
  assert.deepEqual(ids(resumed), ids(all).slice(5));
  assert.equal(resumed.omittedBeforeRevision, 5);
  // Changing one slot's time leaves the other slot's day intact.
  const one = schedule({ slots: [slot(1, '08:00', { effectiveFrom: '2026-01-03T00:00:00Z' }), slot(2, '20:00')] });
  assert.equal(gen(one, '2026-01-01', '2026-01-02').occurrences.length, 2);
});

test('next occurrences: after now, across sparse rules and far starts', () => {
  const next = (s, now, n = 3, m = medication()) =>
    engine.nextOccurrences({ schedule: s, medication: m, zones: zones() }, Date.parse(now), n).map((o) => o.scheduledLocalDate);
  assert.deepEqual(next(schedule(), '2026-01-05T03:30:00Z'), ['2026-01-06', '2026-01-07', '2026-01-08'], 'exactly now has passed');
  assert.deepEqual(next(schedule(), '2026-01-05T03:29:00Z', 1), ['2026-01-05']);
  assert.deepEqual(next(schedule({ frequencyType: 'interval_days', intervalDays: 90 }), '2026-01-02T00:00:00Z'), ['2026-04-01', '2026-06-30', '2026-09-28']);
  assert.deepEqual(next(schedule({ startDate: '2030-01-01' }), '2026-01-01T00:00:00Z', 1), ['2030-01-01']);
  assert.deepEqual(next(schedule({ endDate: '2026-01-02' }), '2026-02-01T00:00:00Z'), []);
});

test('saving slots: which slot each time belongs to', () => {
  let n = 0;
  const assign = (existing, rows) => {
    n = 0;
    return engine.assignSlots(existing, rows.map(([id, localTime]) => ({ slotId: id && slotId(id), localTime, label: null })), () => `new${++n}`)
      .map((s) => [s.id.startsWith('new') ? s.id : Number(s.id.slice(-1)), s.localTime]);
  };
  const two = [slot(1, '08:00:00'), slot(2, '20:00:00')];
  assert.deepEqual(assign(two, [[1, '08:00'], [2, '21:00']]), [[1, '08:00'], [2, '21:00']], 'edited time keeps its slot');
  assert.deepEqual(assign(two, [[1, '20:00'], [2, '08:00']]), [[2, '20:00'], [1, '08:00']], 'swapping times changes nothing');
  assert.deepEqual(assign(two, [[null, '08:00']]), [[1, '08:00']], 'removed and re-added before saving');
  assert.deepEqual(assign(two, [[1, '20:00'], [2, '22:00']]), [[2, '20:00'], ['new1', '22:00']], 'no slot used twice');
  assert.deepEqual(assign(two, [[9, '10:00']]), [['new1', '10:00']], 'unknown slot ids are not trusted');
});

// ---- Validation -------------------------------------------------------------------------

const form = (over = {}) => ({ ...engine.emptyScheduleForm('home', '2026-01-05'), slots: [row('09:00')], ...over });
const row = (localTime, label = '') => ({ slotId: null, localTime, label });
const problems = (over) => {
  const r = scheduleInputSchema.safeParse(form(over));
  assert.equal(r.success, false, 'expected validation to fail');
  return Object.fromEntries(r.error.issues.map((i) => [i.path.join('.'), i.message]));
};

test('validation: each pattern stores only its own fields', () => {
  const parse = (over) => scheduleInputSchema.parse(form({ intervalDays: '3', daysOfWeek: [5, 1], ...over }));
  const pick = ({ frequencyType, intervalDays, daysOfWeek, startDate, endDate }) => [frequencyType, intervalDays, daysOfWeek, startDate, endDate];
  assert.deepEqual(pick(parse({ repeat: 'daily' })), ['daily', null, null, '2026-01-05', null]);
  assert.deepEqual(pick(parse({ repeat: 'weekly' })), ['weekly', null, [1, 5], '2026-01-05', null]);
  assert.deepEqual(pick(parse({ repeat: 'interval_days' })), ['interval_days', 3, null, '2026-01-05', null]);
  assert.deepEqual(pick(parse({ repeat: 'once', endDate: '2025-01-01' })), ['daily', null, null, '2026-01-05', '2026-01-05']);
  assert.deepEqual(parse({ slots: [row('20:00'), row('08:00', ' breakfast ')] }).slots.map((s) => [s.localTime, s.label]), [['08:00', 'breakfast'], ['20:00', null]]);
});

test('validation: invalid or contradictory schedules are refused', () => {
  assert.ok(problems({ slots: engine.emptyScheduleForm('home', '2026-01-05').slots })['slots.0.localTime'], 'a time is never assumed');
  assert.ok(problems({ slots: [] }).slots);
  assert.ok(problems({ slots: Array.from({ length: 25 }, (_, i) => row(`${String(i % 24).padStart(2, '0')}:${i > 23 ? '30' : '00'}`)) }).slots);
  assert.ok(problems({ slots: [row('09:00'), row('09:00')] })['slots.1.localTime']);
  for (const bad of ['', '9:00', '24:00', '09:60', '09:00:00']) assert.ok(problems({ slots: [row(bad)] })['slots.0.localTime'], bad);
  for (const bad of ['', '0', '91', '1.5', '-2', 'abc']) assert.ok(problems({ repeat: 'interval_days', intervalDays: bad }).intervalDays, bad);
  assert.ok(problems({ repeat: 'weekly' }).daysOfWeek);
  assert.ok(problems({ repeat: 'weekly', daysOfWeek: [0], endDate: '2026-01-06' }).daysOfWeek, 'no Sunday in range');
  assert.ok(problems({ startDate: null }).startDate);
  assert.ok(problems({ startDate: '2026-02-30' }).startDate);
  assert.ok(problems({ endDate: '2026-01-04' }).endDate);
  assert.equal(scheduleInputSchema.safeParse(form({ timezoneMode: 'mars' })).success, false);
});

test('a stored schedule survives a round trip through the form', () => {
  for (const s of [
    schedule({ slots: [slot(1, '08:00', { label: 'breakfast' }), slot(2, '20:00')] }),
    schedule({ frequencyType: 'weekly', daysOfWeek: [0, 6] }),
    schedule({ frequencyType: 'interval_days', intervalDays: 10, endDate: '2026-12-31', timezoneMode: 'device' }),
    schedule({ endDate: '2026-01-01' }),
  ]) {
    const input = scheduleInputSchema.parse(engine.toScheduleForm(s));
    assert.equal(engine.matchesInput(s, input), true);
    assert.equal(engine.matchesInput(s, { ...input, timezoneMode: input.timezoneMode === 'home' ? 'device' : 'home' }), false);
  }
});

test('recurrence is described in plain words', () => {
  assert.equal(engine.describeRecurrence(schedule()), 'Every day');
  assert.equal(engine.describeRecurrence(schedule({ frequencyType: 'weekly', daysOfWeek: [0, 1, 5] })), 'Mon, Fri, Sun');
  assert.equal(engine.describeRecurrence(schedule({ frequencyType: 'interval_days', intervalDays: 2 })), 'Every 2 days');
  assert.equal(engine.describeRecurrence(schedule({ frequencyType: 'interval_days', intervalDays: 1 })), 'Every day');
});
