/** The Today list: which doses fall on a day, and when. Fictional data only. */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadTs } from './load-ts.mjs';

const { planDay, addDays } = loadTs('src/domain/day-plan.ts');

const EPOCH = '2020-01-01T00:00:00Z';
const HOME = { home: 'Asia/Kolkata', device: 'Asia/Kolkata' };
const uuid = (k, n) => `${k.repeat(8)}-0000-4000-8000-${String(n).padStart(12, '0')}`;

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
      slots: times.map(([localTime, label = null], i) => ({
        id: uuid('c', n * 100 + i), scheduleId: id, userId: 'u', localTime, label, sortOrder: i, isActive: true,
        effectiveFrom: EPOCH, version: 1, deletedAt: null, createdAt: EPOCH, updatedAt: EPOCH,
      })),
      ...schedule,
    },
  };
}
const times = (p) => p.doses.map((d) => d.time);

test('one day, soonest first across medications, with labels', () => {
  const p = planDay([source(1, [['20:00'], ['08:00', 'with breakfast']]), source(2, [['12:00']])], HOME, '2026-01-05');
  assert.deepEqual(times(p), ['08:00', '12:00', '20:00']);
  assert.equal(p.doses[0].label, 'with breakfast');
  assert.equal(p.doses[1].name, 'Testacillin 2');
  assert.ok(p.doses.every((d) => d.plannedTime === null));
  assert.equal(p.failed, 0);
});

test('only days the rule matches', () => {
  const mondays = source(1, [['08:00']], { schedule: { frequencyType: 'weekly', daysOfWeek: [1] } });
  assert.deepEqual(times(planDay([mondays], HOME, '2026-01-05')), ['08:00']);
  assert.deepEqual(times(planDay([mondays], HOME, '2026-01-06')), []);
  assert.deepEqual(times(planDay([source(1, [['08:00']], { medication: { endDate: '2026-01-04' } })], HOME, '2026-01-05')), []);
});

test('away from home: listed on the day and time this phone will show', () => {
  // 08:00 in Kolkata is 21:30 the evening before in New York.
  const zones = { home: 'Asia/Kolkata', device: 'America/New_York' };
  const p = planDay([source(1, [['08:00']], { schedule: { startDate: '2026-01-06' } })], zones, '2026-01-05');
  assert.deepEqual(p.doses.map((d) => [d.time, d.plannedTime]), [['21:30', '08:00']]);
  const local = source(1, [['08:00']], { schedule: { timezoneMode: 'device' } });
  assert.deepEqual(planDay([local], zones, '2026-01-05').doses.map((d) => [d.time, d.plannedTime]), [['08:00', null]]);
});

test('a schedule that cannot be calculated is counted, and the others still show', () => {
  const broken = source(1, [['08:00'], ['08:00']]);
  const p = planDay([broken, source(2, [['09:00']])], HOME, '2026-01-05');
  assert.deepEqual([times(p), p.failed], [['09:00'], 1]);
});

test('days roll over months, years and leap days', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29');
});
