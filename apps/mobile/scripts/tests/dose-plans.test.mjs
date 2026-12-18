/**
 * Which doses were due, from every plan that was in force. Uses the real
 * scheduling engine and fixed times. Fictional data only.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { loadTs } from './load-ts.mjs';

const { dueDoses, medicationPlan, openState, samePlan, schedulePlan, unanswered, wallClock } = loadTs('src/domain/doses.ts');
const { scheduledOccurrenceId } = loadTs('src/domain/occurrence-id.ts');
const { resolveLocalTime } = loadTs('src/domain/timezone.ts');

const HOUR = 3_600_000;
const LIMIT = 120;
const UTC = { home: 'UTC', device: 'UTC' };
const uuid = (k, n) => `${k.repeat(8)}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const M = uuid('a', 1);
const S = uuid('b', 1);
const [X, Y, Z] = [1, 2, 3].map((n) => uuid('c', n));

const medicine = (x = {}) => ({
  name: 'Testalin', dosage_amount: 5, dosage_unit: 'mg', form: 'tablet', start_date: null, end_date: null, is_active: true, deleted: false, ...x,
});
/** `slots` = { slot id: time } */
const pattern = (slots, x = {}) => ({
  frequency_type: 'daily', interval_days: null, days_of_week: null, timezone_mode: 'device', start_date: '2026-01-01', end_date: null,
  is_active: true, deleted: false, slots: Object.entries(slots).map(([id, time]) => ({ id, time, label: id === X ? 'with breakfast' : null })), ...x,
});
/** Plans of one record: [date and time, content, version, part, zone]. Version null = not sent. */
const revisions = (entity, entityId, list, medicationId = M) =>
  list.map(([at, content, version, part = 0, zone = 'UTC'], i) => ({
    entity, entityId, medicationId, version: version === undefined ? i + 1 : version, part, zone, content,
    validFrom: new Date(resolveLocalTime(at.slice(0, 10), at.slice(11, 16), zone).instant).toISOString(),
  }));
const meds = (...list) => revisions('medication', M, list);
const plans = (...list) => revisions('schedule', S, list);
const ALWAYS = meds(['2026-01-01 00:00', medicine()]);
const at = (text) => Date.parse(`${text.replace(' ', 'T')}:00Z`);
const due = (list, until, x = {}) =>
  dueDoses({ plans: list, tracking: { from: '2026-01-01T00:00:00Z', zone: 'UTC' }, zones: UTC, until: at(until), ...x });
const days = (r) => r.doses.map((d) => `${d.scheduledLocalDate.slice(5)} ${d.scheduledLocalTime}`).join(', ');

describe('plans that followed each other', () => {
  test('the example of the review: 08:00 until the change, 09:00 after it', () => {
    const list = [...ALWAYS, ...plans(['2026-01-01 00:00', pattern({ [X]: '08:00' })], ['2026-01-03 10:00', pattern({ [X]: '09:00' })])];
    assert.equal(days(due(list, '2026-01-05 12:00')), '01-01 08:00, 01-02 08:00, 01-03 08:00, 01-04 09:00, 01-05 09:00');
  });

  test('on the day of a change, each time counts by the plan in force at that time', () => {
    const before = [...ALWAYS, ...plans(['2026-01-01 00:00', pattern({ [X]: '08:00' })], ['2026-01-02 07:30', pattern({ [X]: '09:00' })])];
    assert.equal(days(due(before, '2026-01-02 12:00')), '01-01 08:00, 01-02 09:00');
    const between = [...ALWAYS, ...plans(['2026-01-01 00:00', pattern({ [X]: '08:00' })], ['2026-01-02 08:30', pattern({ [X]: '09:00' })])];
    assert.equal(days(due(between, '2026-01-02 12:00')), '01-01 08:00, 01-02 08:00, 01-02 09:00');
    const exactly = [...ALWAYS, ...plans(['2026-01-01 00:00', pattern({ [X]: '08:00' })], ['2026-01-02 08:00', pattern({ [X]: '20:00' })])];
    assert.equal(days(due(exactly, '2026-01-02 12:00')), '01-01 08:00'); // The new plan begins at 08:00.
  });

  test('plans made offline count before the one that was sent, and unsent ones last', () => {
    const list = plans(
      ['2026-01-07 00:00', pattern({ [X]: '11:00' }), null],
      ['2026-01-05 00:00', pattern({ [X]: '10:00' }), 2],
      ['2026-01-01 00:00', pattern({ [X]: '08:00' }), 1],
      ['2026-01-03 00:00', pattern({ [X]: '09:00' }, { is_active: false }), 2, 2],
      ['2026-01-02 00:00', pattern({ [X]: '09:00' }), 2, 1],
      ['2026-01-08 00:00', pattern({ [X]: '12:00' }), null],
    );
    assert.equal(
      days(due([...ALWAYS, ...list], '2026-01-08 23:00')),
      '01-01 08:00, 01-02 09:00, 01-05 10:00, 01-06 10:00, 01-07 11:00, 01-08 12:00',
    );
  });

  test('paused, ended and deleted schedules have no doses; a new one starts its own', () => {
    const second = revisions('schedule', uuid('b', 2), [['2026-01-06 12:00', pattern({ [Z]: '08:00' })]]);
    const list = plans(
      ['2026-01-01 00:00', pattern({ [X]: '08:00' })],
      ['2026-01-02 12:00', pattern({ [X]: '08:00' }, { is_active: false })],
      ['2026-01-04 12:00', pattern({ [X]: '08:00' })],
      ['2026-01-05 12:00', pattern({ [X]: '08:00' }, { deleted: true })],
    );
    assert.equal(days(due([...ALWAYS, ...list, ...second], '2026-01-08 12:00')), '01-01 08:00, 01-02 08:00, 01-05 08:00, 01-07 08:00, 01-08 08:00');
  });

  test('weekdays and every few days keep their own pattern', () => {
    const list = plans(
      ['2026-01-01 00:00', pattern({ [X]: '08:00' }, { frequency_type: 'weekly', days_of_week: [1] })],
      ['2026-01-13 00:00', pattern({ [X]: '08:00' }, { frequency_type: 'interval_days', interval_days: 3, start_date: '2026-01-14' })],
    );
    assert.equal(days(due([...ALWAYS, ...list], '2026-01-21 12:00')), '01-05 08:00, 01-12 08:00, 01-14 08:00, 01-17 08:00, 01-20 08:00');
  });
});

describe('the medication at that time', () => {
  const daily = plans(['2026-01-01 00:00', pattern({ [X]: '08:00' })]);

  test('each dose has the name, strength, form and label of its day', () => {
    const list = meds(['2026-01-01 00:00', medicine()], ['2026-01-02 12:00', medicine({ name: 'Testalin Forte', dosage_amount: 10, form: 'capsule' })]);
    const { doses } = due([...list, ...daily], '2026-01-03 12:00');
    assert.deepEqual(doses.map((d) => [d.medicationName, d.dosageAmount, d.dosageUnit, d.form, d.slotLabel]), [
      ['Testalin', 5, 'mg', 'tablet', 'with breakfast'],
      ['Testalin', 5, 'mg', 'tablet', 'with breakfast'],
      ['Testalin Forte', 10, 'mg', 'capsule', 'with breakfast'],
    ]);
  });

  test('a rename made abroad is dated on the schedule’s clock', () => {
    const home = revisions('schedule', S, [['2026-01-01 00:00', pattern({ [X]: '08:00' }, { timezone_mode: 'home' }), 1, 0, 'Asia/Kolkata']]);
    const list = meds(['2026-01-01 00:00', medicine()], ['2026-01-02 21:45', medicine({ name: 'Forte' }), 2, 0, 'America/New_York']); // 08:15 on the 3rd at home.
    const { doses } = due([...list, ...home], '2026-01-04 12:00', { zones: { home: 'Asia/Kolkata', device: 'America/New_York' }, after: at('2026-01-02 12:00') });
    assert.deepEqual(doses.map((d) => `${d.scheduledLocalDate.slice(5)} ${d.medicationName}`), ['01-03 Testalin', '01-04 Forte']);
  });

  test('B1: extending an ended medication adds nothing to the past', () => {
    const list = meds(['2026-01-01 00:00', medicine({ end_date: '2026-01-03' })], ['2026-01-10 12:00', medicine({ end_date: '2026-01-31' })]);
    assert.equal(days(due([...list, ...daily], '2026-01-12 12:00')), '01-01 08:00, 01-02 08:00, 01-03 08:00, 01-11 08:00, 01-12 08:00');
  });

  test('nothing is due while it was archived, deleted or not started', () => {
    const list = meds(
      ['2026-01-01 00:00', medicine({ start_date: '2026-01-02' })],
      ['2026-01-03 12:00', medicine({ is_active: false })],
      ['2026-01-05 12:00', medicine()],
      ['2026-01-06 12:00', medicine({ deleted: true })],
    );
    assert.equal(days(due([...list, ...daily], '2026-01-09 12:00')), '01-02 08:00, 01-03 08:00, 01-06 08:00');
  });

  test('a schedule whose medication isn’t known has no doses', () => {
    assert.deepEqual(due(daily, '2026-01-03 12:00'), { doses: [], failed: [] });
  });
});

describe('time', () => {
  const daily = [...ALWAYS, ...plans(['2026-01-01 00:00', pattern({ [X]: '08:00', [Y]: '20:00' })])];

  test('nothing before tracking began, and nothing without it', () => {
    const tracking = { from: '2026-01-02T12:00:00Z', zone: 'UTC' };
    assert.equal(days(due(daily, '2026-01-03 12:00', { tracking })), '01-02 20:00, 01-03 08:00');
    assert.deepEqual(due(daily, '2026-01-03 12:00', { tracking: null }).doses, []);
  });

  test('a part of the time gives exactly that part', () => {
    const whole = due(daily, '2026-01-20 12:00').doses;
    const parts = [];
    let after = -Infinity;
    for (const until of ['2026-01-01 07:59', '2026-01-01 08:00', '2026-01-04 20:00', '2026-01-04 20:01', '2026-01-13 03:00', '2026-01-20 12:00']) {
      parts.push(...due(daily, until, { after }).doses);
      after = at(until);
    }
    assert.deepEqual(parts, whole);
    assert.deepEqual(due(daily, '2026-01-02 00:00', { after: at('2026-01-03 00:00') }).doses, []);
  });

  test('ids are those of the scheduling engine, so every phone agrees', () => {
    const [d] = due(daily, '2026-01-01 12:00').doses;
    assert.equal(d.occurrenceId, scheduledOccurrenceId({ medicationId: M, scheduleSlotId: X, scheduledLocalDate: '2026-01-01', scheduledLocalTime: '08:00' }));
  });

  test('the timezone the phone is in now doesn’t change past days', () => {
    const list = [
      ...revisions('medication', M, [['2026-01-01 00:00', medicine(), 1, 0, 'Asia/Kolkata']]),
      ...plans(['2026-01-01 00:00', pattern({ [X]: '08:00' }), 1, 0, 'Asia/Kolkata'], ['2026-01-03 10:00', pattern({ [X]: '09:00' }), 2, 0, 'Asia/Kolkata']),
    ];
    const tracking = { from: '2025-12-31T18:30:00Z', zone: 'Asia/Kolkata' };
    for (const device of ['Asia/Kolkata', 'America/Los_Angeles', 'UTC', 'Pacific/Auckland']) {
      const r = due(list, '2026-01-06 23:59', { tracking, zones: { home: 'UTC', device } });
      assert.equal(days({ doses: r.doses.filter((d) => d.scheduledLocalDate <= '2026-01-05') }), '01-01 08:00, 01-02 08:00, 01-03 08:00, 01-04 09:00, 01-05 09:00', device);
    }
  });

  test('clock changes: every dose once, with the time the user set', () => {
    const zones = { home: 'UTC', device: 'America/New_York' };
    const spring = [...ALWAYS, ...plans(['2026-03-01 00:00', pattern({ [X]: '02:30' })])];
    const r = due(spring, '2026-03-09 12:00', { zones, after: at('2026-03-07 12:00') });
    assert.equal(days(r), '03-08 02:30, 03-09 02:30');
    assert.equal(r.doses[0].scheduledAt, '2026-03-08T07:00:00.000Z'); // 03:00 is the first moment after the gap.
    const autumn = [...ALWAYS, ...plans(['2026-10-01 00:00', pattern({ [X]: '01:30' })])];
    assert.equal(days(due(autumn, '2026-11-02 12:00', { zones, after: at('2026-10-31 12:00') })), '11-01 01:30, 11-02 01:30');
  });

  test('more than a year in one go', () => {
    assert.equal(due(daily, '2027-12-31 23:00').doses.length, 730 * 2);
  });

  test('a plan that can’t be calculated is reported, and the others go on', () => {
    const other = uuid('a', 2);
    const broken = [
      ...revisions('medication', other, [['2026-01-01 00:00', medicine({ name: 'Placebex' })]], other),
      ...revisions('schedule', uuid('b', 9), [['2026-01-01 00:00', pattern({ [Z]: '08:00' }, { frequency_type: 'hourly' })]], other),
    ];
    const r = due([...daily, ...broken], '2026-01-01 12:00');
    assert.deepEqual([days(r), r.failed], ['01-01 08:00', [other]]);
  });

  test('a moment becomes the date and time on that clock', () => {
    assert.equal(wallClock('2026-01-10T02:30:07.500Z', 'Asia/Kolkata'), '2026-01-10 08:00:07');
  });
});

describe('without an answer', () => {
  const list = [...ALWAYS, ...plans(['2026-01-01 00:00', pattern({ [X]: '08:00' })])];
  const record = (x = {}) => ({ medicationId: M, scheduleSlotId: X, scheduledLocalDate: '2026-01-01', scheduledLocalTime: '08:00', status: 'taken', ...x });
  const states = (records, now, all = list) =>
    unanswered(due(all, now).doses, records, at(now), LIMIT).map((d) => `${d.scheduledLocalDate.slice(5)} ${d.scheduledLocalTime} ${d.state}`);

  test('missed exactly 120 minutes after its time, not a moment earlier', () => {
    const t = at('2026-01-01 08:00');
    const state = (now) => openState('2026-01-01T08:00:00Z', now, LIMIT);
    assert.deepEqual([state(t - 1), state(t), state(t + 120 * 60_000 - 1), state(t + 120 * 60_000)], ['upcoming', 'due', 'due', 'missed']);
  });

  test('an answer ends it; taking it back doesn’t', () => {
    assert.deepEqual(states([], '2026-01-01 09:00'), ['01-01 08:00 due']);
    assert.deepEqual(states([record()], '2026-01-01 09:00'), []);
    assert.deepEqual(states([record({ status: 'skipped' })], '2026-01-02 12:00'), ['01-02 08:00 missed']);
    assert.deepEqual(states([record({ status: 'pending' })], '2026-01-01 12:00'), ['01-01 08:00 missed']);
  });

  test('a schedule deleted and made again doesn’t ask for a dose twice', () => {
    const again = [
      ...ALWAYS,
      ...plans(['2026-01-01 00:00', pattern({ [X]: '08:00' })], ['2026-01-01 07:50', pattern({ [X]: '08:00' }, { deleted: true })]),
      ...revisions('schedule', uuid('b', 2), [['2026-01-01 07:55', pattern({ [Z]: '08:00' })]]),
    ];
    assert.deepEqual(states([], '2026-01-01 09:00', again), ['01-01 08:00 due']);
    assert.deepEqual(states([record()], '2026-01-01 09:00', again), []); // Taken early, under the old one.
  });

  test('a slot moved after its dose was taken: due again that day, never missed', () => {
    const moved = [...ALWAYS, ...plans(['2026-01-01 00:00', pattern({ [X]: '08:00' })], ['2026-01-01 08:30', pattern({ [X]: '10:00' })])];
    assert.deepEqual(states([record()], '2026-01-01 10:30', moved), ['01-01 10:00 due']);
    assert.deepEqual(states([record()], '2026-01-02 12:30', moved), ['01-02 10:00 missed']);
  });

  test('a wrong clock leaves nothing behind once it is right', () => {
    assert.equal(states([], '2026-02-01 12:00').length, 32);
    assert.deepEqual(states([], '2026-01-01 08:30'), ['01-01 08:00 due']);
  });
});

describe('plans of records', () => {
  const schedule = {
    id: S, medicationId: M, frequencyType: 'weekly', intervalDays: null, daysOfWeek: [1], timezoneMode: 'home', startDate: '2026-01-01', endDate: null,
    isActive: true, deletedAt: null, slots: [
      { id: Y, localTime: '20:00', label: null, isActive: true, deletedAt: null }, { id: X, localTime: '08:00:00', label: 'a', isActive: true, deletedAt: null },
      { id: Z, localTime: '09:00', label: null, isActive: true, deletedAt: '2026-01-01' },
    ],
  };
  test('have the server’s shape: current slots in time order', () => {
    assert.deepEqual(schedulePlan(schedule), {
      frequency_type: 'weekly', interval_days: null, days_of_week: [1], timezone_mode: 'home', start_date: '2026-01-01', end_date: null, is_active: true, deleted: false,
      slots: [{ id: X, time: '08:00', label: 'a' }, { id: Y, time: '20:00', label: null }],
    });
    const m = { name: 'A', dosageAmount: 1, dosageUnit: 'mg', form: null, startDate: null, endDate: null, isActive: true, deletedAt: null };
    assert.deepEqual(medicationPlan(m), medicine({ name: 'A', dosage_amount: 1, form: null }));
    assert.ok(samePlan(medicationPlan(m), medicationPlan({ ...m, notes: 'private', instructions: 'private' })));
  });
  test('are compared by content, not by the order of fields', () => {
    const a = pattern({ [X]: '08:00' });
    assert.ok(samePlan(a, Object.fromEntries(Object.entries(a).reverse())));
    assert.ok(!samePlan(a, { ...a, is_active: false }));
  });
});

test('300 random histories match a record of the plan kept at every half hour', () => {
  // A small fixed generator, so that a failure can be repeated.
  let seed = 20261218;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const START = at('2026-01-01 00:00');
  const END = at('2026-01-21 00:00');
  const time = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const text = (t) => new Date(t).toISOString().slice(0, 16).replace('T', ' ');

  for (let run = 0; run < 300; run++) {
    let now = START;
    let state = { slots: { [X]: '08:00', [Y]: '20:00' }, active: true, name: 'N0', medActive: true };
    const log = [{ t: now, ...state }];
    const changes = [];
    for (let k = 1; k < 12; k++) {
      now += (1 + Math.floor(random() * 90)) * HOUR / 2;
      if (now >= END) break;
      const pick = random();
      if (pick < 0.5) {
        const [slot, shift] = random() < 0.5 ? [X, 0] : [Y, 720];
        state = { ...state, slots: { ...state.slots, [slot]: time(shift + Math.floor(random() * 24) * 30) } };
      } else if (pick < 0.7) state = { ...state, active: !state.active };
      else if (pick < 0.85) state = { ...state, name: `N${k}` };
      else state = { ...state, medActive: !state.medActive };
      changes.push([now, pick < 0.7 ? 'schedule' : 'medication', state]);
      log.push({ t: now, ...state });
    }
    // Sent in random groups: the last change of a group is the one sent, the others are the plans before it.
    const build = (entity, of) => {
      const list = [[text(START), of(log[0]), 1]];
      let version = 1;
      let group = [];
      const flush = (sent) => {
        group.forEach(([t, s], i) => list.push([text(t), of(s), sent ? version + 1 : null, sent && i < group.length - 1 ? i + 1 : 0]));
        if (sent && group.length > 0) version++;
        group = [];
      };
      for (const [t, e, s] of changes) {
        if (e !== entity) continue;
        group.push([t, s]);
        if (random() < 0.5) flush(true);
      }
      flush(false);
      return list;
    };
    const all = [
      ...plans(...build('schedule', (s) => pattern(s.slots, { is_active: s.active }))),
      ...meds(...build('medication', (s) => medicine({ name: s.name, is_active: s.medActive }))),
    ];
    const expected = [];
    for (let t = START; t < END; t += HOUR / 2) {
      const then = log.filter((l) => l.t <= t).at(-1);
      if (!then.active || !then.medActive) continue;
      for (const id of [X, Y]) if (then.slots[id] === text(t).slice(11)) expected.push(`${text(t)} ${id} ${then.name}`);
    }
    const got = due(all.sort(() => random() - 0.5).sort((a, b) => (a.version === null) - (b.version === null) || (a.version === null ? a.validFrom.localeCompare(b.validFrom) : 0)), text(END - 1))
      .doses.map((d) => `${d.scheduledLocalDate} ${d.scheduledLocalTime} ${d.scheduleSlotId} ${d.medicationName}`);
    assert.deepEqual(got.sort(), expected.sort(), `run ${run}`);
  }
});

test('30 days of 10 medicines stay quick', () => {
  const list = Array.from({ length: 10 }, (_, i) => [
    ...revisions('medication', uuid('a', i), [['2026-01-01 00:00', medicine()]], uuid('a', i)),
    ...revisions('schedule', uuid('b', i), [['2026-01-01 00:00', pattern({ [uuid('d', i)]: '08:00', [uuid('e', i)]: '14:00', [uuid('f', i)]: '20:00' })]], uuid('a', i)),
  ]).flat();
  const began = performance.now();
  assert.equal(due(list, '2026-01-30 23:00').doses.length, 900);
  assert.ok(performance.now() - began < 2 * 1000);
});
