/** What may be recorded for a dose, and answers given on two devices. Fixed times, fictional data only. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { loadTs } from './load-ts.mjs';

const { checkAnswer, decideDose, isCorrected, judgeDose, reasonFor, sameAnswer } = loadTs('src/domain/doses.ts');

const HOUR = 3_600_000;
const PLANNED = { scheduledAt: '2026-01-10T08:00:00.000Z' };
const NOW = Date.parse('2026-01-10T09:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const taken = (takenAt = '2026-01-10T08:05:00.000Z', note = null) => ({ status: 'taken', takenAt, note });
const skipped = (note = null) => ({ status: 'skipped', takenAt: null, note });
const takenBack = { status: 'pending', takenAt: null, note: null };
const check = (before, answer, { now = NOW, planned = PLANNED, zone = 'UTC' } = {}) => checkAnswer(planned, before, answer, now, zone);

describe('what may be recorded', () => {
  test('every change of status', () => {
    const before = { nothing: null, taken: taken(), skipped: skipped(), 'taken back': takenBack };
    const after = { taken: taken('2026-01-10T08:30:00Z'), skipped: skipped('other'), 'taken back': takenBack };
    const allowed = Object.entries(before).flatMap(([from, b]) =>
      Object.entries(after).map(([to, a]) => `${from} > ${to}: ${check(b, a) ?? 'yes'}`),
    );
    assert.deepEqual(allowed, [
      'nothing > taken: yes',
      'nothing > skipped: yes',
      'nothing > taken back: nothing-to-take-back',
      'taken > taken: yes',
      'taken > skipped: yes',
      'taken > taken back: yes',
      'skipped > taken: yes',
      'skipped > skipped: yes',
      'skipped > taken back: yes',
      'taken back > taken: yes',
      'taken back > skipped: yes',
      'taken back > taken back: nothing-to-take-back',
    ]);
  });

  test('nothing else is a status: the app can’t record "missed" either', () => {
    assert.equal(check(null, taken(null)), 'invalid');
    assert.equal(check(null, { ...skipped(), takenAt: '2026-01-10T08:00:00Z' }), 'invalid');
    assert.equal(check(null, taken('yesterday')), 'invalid');
    assert.equal(check(null, skipped('x'.repeat(501))), 'invalid');
    assert.equal(check(null, skipped('x'.repeat(500))), null);
  });

  test('the time taken: at most a day before, never in the future', () => {
    const at = Date.parse(PLANNED.scheduledAt);
    assert.equal(check(null, taken(iso(at - 24 * HOUR))), null);
    assert.equal(check(null, taken(iso(at - 24 * HOUR - 1))), 'too-early');
    assert.equal(check(null, taken(iso(NOW))), null);
    assert.equal(check(null, taken(iso(NOW + 1))), 'future');
    assert.equal(check(null, taken(iso(at + 300 * HOUR)), { now: at + 400 * HOUR }), null); // Recorded long after.
  });

  test('early only on its own day, on this phone’s calendar', () => {
    const planned = { scheduledAt: '2026-01-10T23:00:00Z' };
    const now = Date.parse('2026-01-10T07:00:00Z');
    assert.equal(check(null, skipped(), { planned, now }), null);
    assert.equal(check(null, skipped(), { planned, now: now - 8 * HOUR }), 'not-today');
    assert.equal(check(null, skipped(), { planned, now, zone: 'Asia/Kolkata' }), 'not-today'); // 04:30 tomorrow there.
    assert.equal(check(null, skipped(), { planned, now: now + 30 * 24 * HOUR }), null);
  });

  test('the same answer again isn’t a change, however its time is written', () => {
    assert.equal(check(taken('2026-01-10T08:05:00.000Z'), taken('2026-01-10T08:05:00+00:00')), 'same');
    assert.equal(check(taken(), taken(undefined, 'with food')), null);
    assert.ok(!sameAnswer(taken(), skipped()));
  });

  test('why a history row exists', () => {
    assert.equal(reasonFor(null, taken()), 'answer');
    assert.equal(reasonFor(takenBack, skipped()), 'answer');
    assert.equal(reasonFor(taken(), taken('2026-01-10T08:06:00Z')), 'correction');
    assert.equal(reasonFor(taken(), takenBack), 'correction');
    assert.equal(reasonFor(taken('2026-01-10T08:05:00.000Z'), taken('2026-01-10T08:05:00+00:00', 'x')), 'note');
    assert.deepEqual([['answer'], ['answer', 'note'], ['answer', 'correction'], ['answer', 'conflict']].map((l) => isCorrected(l.map((reason) => ({ reason })))), [false, false, true, true]);
  });
});

describe('answers on two devices', () => {
  const given = (id, x, at = '2026-01-10T08:10:00Z') => ({ id, answeredAt: at, ...x });
  const a = given('a', taken());
  const b = given('b', skipped());
  const c = given('c', taken('2026-01-10T08:20:00Z'));
  /** `ids`: the answers the server has, as versions 1, 2, … */
  const server = (x, ...ids) => ({ ...x, version: ids.length, history: ids.map((answerId, i) => ({ answerId, version: i + 1 })) });
  const judge = (basedOn, answers, copy) => judgeDose({ basedOn, answers }, copy);

  test('nothing there yet, or nothing new there: send', () => {
    assert.deepEqual(judge(null, [a], null), { is: 'send', expectedVersion: null, answers: [a] });
    assert.deepEqual(judge(1, [b], server(taken(), 'x')), { is: 'send', expectedVersion: 1, answers: [b] });
  });

  test('a lost response: what arrived isn’t sent again', () => {
    assert.deepEqual(judge(null, [a], server(taken(), 'a')), { is: 'confirmed' });
    assert.deepEqual(judge(null, [a, b], server(taken(), 'a')), { is: 'send', expectedVersion: 1, answers: [b] });
    assert.deepEqual(judge(2, [a, b, c], server(skipped(), 'x', 'y', 'a', 'b')), { is: 'send', expectedVersion: 4, answers: [c] });
  });

  test('another answer there is a question, whatever the two say', () => {
    assert.deepEqual(judge(null, [b], server(taken(), 'x')), { is: 'conflict', answers: [b] });
    assert.deepEqual(judge(null, [a], server(skipped(), 'x')), { is: 'conflict', answers: [a] });
    assert.deepEqual(judge(null, [c], server(taken(), 'x')).is, 'conflict'); // Taken twice, at other times.
    assert.deepEqual(judge(1, [b], server(takenBack, 'x', 'y')).is, 'conflict');
    assert.deepEqual(judge(null, [given('d', taken(undefined, 'note'))], server(taken(), 'x')).is, 'conflict');
  });

  test('ours arrived and was changed by someone else: no question', () => {
    assert.deepEqual(judge(null, [a], server(skipped(), 'a', 'x')), { is: 'confirmed' });
    assert.deepEqual(judge(null, [a, c], server(skipped(), 'a', 'x')), { is: 'conflict', answers: [c] });
  });

  test('the same answer there: no question, but earlier ones are still written down', () => {
    assert.deepEqual(judge(null, [a], server(taken('2026-01-10T08:05:00+00:00'), 'x')), { is: 'confirmed' });
    assert.deepEqual(judge(null, [a, b], server(skipped(), 'x')), { is: 'agree', notKept: [a] });
  });

  test('a server set back to an older state gets the answer as new', () => {
    assert.deepEqual(judge(3, [a], null), { is: 'send', expectedVersion: null, answers: [a] });
  });

  test('both decisions name the version they were made about and keep every answer', () => {
    const copy = server(taken(undefined, 'theirs'), 'x', 'y');
    assert.deepEqual(decideDose('mine', [a, b], copy, 'new', 'now'), {
      keep: 'mine', expectedVersion: 2, answer: { ...b, id: 'new', answeredAt: 'now' }, notKept: [a],
    });
    assert.deepEqual(decideDose('theirs', [a, b], copy, 'new', 'now'), {
      keep: 'theirs', expectedVersion: 2, answer: { id: 'new', ...taken(undefined, 'theirs'), answeredAt: 'now' }, notKept: [a, b],
    });
  });
});
