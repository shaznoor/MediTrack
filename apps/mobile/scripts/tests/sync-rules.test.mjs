/**
 * The sync rules, case by case (docs/PHASE_6_GATE2_DESIGN.md §5 to §7).
 * Fictional data only.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { loadTs } from './load-ts.mjs';

const R = loadTs('src/domain/sync/records.ts');
const { nextStep } = loadTs('src/domain/sync/plan.ts');
const J = loadTs('src/domain/sync/judge.ts');
const { resolveMedication, resolveSchedule } = loadTs('src/domain/sync/resolve.ts');
const { retryDelay, syncMessage, syncState } = loadTs('src/domain/sync/status.ts');
const { generateOccurrences } = loadTs('src/domain/schedule.ts');

const T0 = '2026-01-01T00:00:00+00:00';
const T1 = '2026-01-02T00:00:00+00:00';
const T2 = '2026-01-03T00:00:00+00:00';
const uuid = (k, n) => `${k.repeat(8)}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const common = { userId: 'u', isActive: true, version: 1, deletedAt: null, createdAt: T0, updatedAt: T0 };
const med = (x = {}) => ({
  id: uuid('a', 1), name: 'Testalin', genericName: null, dosageAmount: 20, dosageUnit: 'mg', form: null, route: null,
  instructions: null, color: null, icon: null, notes: null, startDate: null, endDate: null, ...common, ...x,
});
const slot = (n, localTime, x = {}) => ({
  id: uuid('c', n), scheduleId: uuid('b', 1), localTime, label: null, sortOrder: n, effectiveFrom: T0, ...common, ...x,
});
const sch = (x = {}) => ({
  id: uuid('b', 1), medicationId: uuid('a', 1), frequencyType: 'daily', intervalDays: null, daysOfWeek: null,
  timezoneMode: 'home', timezone: 'UTC', startDate: '2026-01-01', endDate: null, effectiveFrom: T0,
  slots: [slot(1, '08:00'), slot(2, '20:00')], ...common, ...x,
});
const entry = (x = {}) => ({ state: 'pending', sent: null, everSent: false, ...x });
const sent = (record, revision = 1) => entry({ everSent: true, sent: { record, revision } });
/** `local` with a waiting entry if it differs. */
const tracked = (local, base, e) => ({ local, base, entry: e === undefined ? entry() : e });
const clean = (r) => tracked(r, r, null);
const group = (medication, ...schedules) => ({ medication, schedules });
const summary = (s) => s && [s.do, s.entity, 'expectedVersion' in s ? s.expectedVersion : s.id];

describe('what counts as the same', () => {
  test('server times, versions and owner don’t matter; content does', () => {
    const { same } = R.medicationRules;
    assert.ok(same(med(), med({ version: 9, updatedAt: T2, createdAt: T1 })));
    for (const x of [{ name: 'X' }, { notes: 'n' }, { dosageAmount: 2 }, { color: '#000000' }, { isActive: false }, { deletedAt: T1 }]) {
      assert.ok(!same(med(), med(x)), JSON.stringify(x));
    }
    assert.ok(same(med({ deletedAt: T1 }), med({ deletedAt: T2, name: 'X' })));
  });

  test('schedules: form of the time and day order don’t matter; slot ids do', () => {
    const { same } = R.scheduleRules;
    assert.ok(same(sch(), sch({ slots: [slot(2, '20:00:00'), slot(1, '08:00:00'), slot(3, '09:00', { deletedAt: T1 })] })));
    assert.ok(same(sch({ daysOfWeek: [1, 3] }), sch({ daysOfWeek: [3, 1] })));
    for (const x of [
      { slots: [slot(1, '08:00')] },
      { slots: [slot(7, '08:00'), slot(8, '20:00')] },
      { slots: [slot(1, '20:00'), slot(2, '08:00')] },
      { slots: [slot(1, '08:00', { label: 'Breakfast' }), slot(2, '20:00')] },
      { timezoneMode: 'device' },
      { endDate: '2026-02-01' },
    ]) {
      assert.ok(!same(sch(), sch(x)), JSON.stringify(x));
    }
  });

  test('the same content means the same occurrence ids', () => {
    const ids = (schedule) =>
      generateOccurrences({ schedule, medication: med(), zones: { home: 'UTC', device: 'UTC' }, from: '2026-01-01', to: '2026-01-31' }).occurrences.map((o) => o.occurrenceId);
    const roundTrip = sch({ version: 5, slots: [slot(2, '20:00:00'), slot(1, '08:00:00')] });
    assert.ok(R.scheduleRules.same(sch(), roundTrip));
    assert.deepEqual(ids(roundTrip), ids(sch()));
    assert.equal(ids(sch()).length, 62);
  });

  test('change times: only what the server doesn’t know', () => {
    assert.deepEqual(R.changeTimes(sch(), sch()), { schedule: null, slots: {} });
    const local = sch({ effectiveFrom: T1, slots: [slot(1, '08:30', { effectiveFrom: T1 }), slot(2, '20:00'), slot(3, '22:00', { effectiveFrom: T2 })] });
    assert.deepEqual(R.changeTimes(local, sch()), { schedule: T1, slots: { [uuid('c', 1)]: T1, [uuid('c', 3)]: T2 } });
    assert.deepEqual(R.changeTimes(sch(), null).schedule, T0);
  });
});

describe('outbox entry after a change', () => {
  const next = (local, base, e = null) => R.nextEntry({ local, base, entry: e }, R.medicationRules);
  test('each kind of change', () => {
    assert.equal(next(med(), null), 'CREATE');
    assert.equal(next(med({ name: 'X' }), med()), 'UPDATE');
    assert.equal(next(med({ isActive: false }), med()), 'ARCHIVE');
    assert.equal(next(med(), med({ isActive: false })), 'RESTORE');
    assert.equal(next(med({ name: 'X', isActive: false }), med()), 'UPDATE');
    assert.equal(next(med({ deletedAt: T1 }), med()), 'DELETE');
    assert.equal(next(med({ name: 'X', deletedAt: T1 }), med()), 'DELETE');
  });
  test('create, edit twice: still one create', () => assert.equal(next(med({ name: 'Third' }), null, entry()), 'CREATE'));
  test('create then delete, never sent: nothing remains', () =>
    assert.equal(next(med({ deletedAt: T1 }), null, entry()), 'forget'));
  test('create then delete while the create is unanswered: kept until it is settled', () => {
    assert.equal(next(med({ deletedAt: T1 }), null, sent(med())), 'DELETE');
    assert.equal(next(med({ deletedAt: T1 }), null, entry({ everSent: true })), 'nothing');
  });
  test('archive then restore, or an edit undone: nothing to send', () => assert.equal(next(med(), med({ version: 4 }), entry()), 'nothing'));
  test('undone while an upload is unanswered or a decision is open: the entry stays', () => {
    assert.equal(next(med(), med(), sent(med({ name: 'X' }))), 'UPDATE');
    assert.equal(next(med(), med(), entry({ state: 'conflict' })), 'UPDATE');
  });
  test('paused and resumed: the gap is still sent', () =>
    assert.equal(R.nextEntry({ local: sch({ effectiveFrom: T1 }), base: sch(), entry: null }, R.scheduleRules), 'UPDATE'));
});

describe('sending order', () => {
  test('create: the medication, its schedule, then the archive', () => {
    const m = med({ isActive: false });
    const s = sch({ isActive: false });
    let step = nextStep(group(tracked(m, null), tracked(s, null)));
    assert.deepEqual(summary(step), ['save', 'medication', null]);
    assert.equal(step.record.isActive, true); // The server can only create active ones.
    step = nextStep(group(tracked(m, med()), tracked(s, null)));
    assert.deepEqual(summary(step), ['save', 'schedule', null]);
    assert.equal(step.record.isActive, false);
    step = nextStep(group(tracked(m, med()), clean(s)));
    assert.deepEqual(summary(step), ['archive', 'medication', 1]);
    assert.equal(nextStep(group(clean(m), clean(s))), null);
  });

  test('edit and archive: the edit goes first, without the archive', () => {
    const step = nextStep(group(tracked(med({ name: 'X', isActive: false }), med({ version: 3 }))));
    assert.deepEqual(summary(step), ['save', 'medication', 3]);
    assert.deepEqual([step.record.name, step.record.isActive], ['X', true]);
  });

  test('restore goes before resuming the schedule', () => {
    const g = group(tracked(med(), med({ isActive: false })), tracked(sch({ effectiveFrom: T1 }), sch({ isActive: false })));
    assert.deepEqual(summary(nextStep(g)), ['save', 'medication', 1]);
    assert.equal(nextStep(g).record.isActive, true);
  });

  test('a pause that only comes from archiving is left to the archive', () => {
    const s = tracked(sch({ isActive: false }), sch());
    assert.deepEqual(summary(nextStep(group(tracked(med({ isActive: false }), med()), s))), ['archive', 'medication', 1]);
    // Without the archive it is the user's own pause.
    assert.deepEqual(summary(nextStep(group(clean(med()), s))), ['save', 'schedule', 1]);
  });

  test('a schedule edited and then archived is sent paused first', () => {
    const s = tracked(sch({ isActive: false, endDate: '2026-03-01', effectiveFrom: T1 }), sch());
    const step = nextStep(group(tracked(med({ isActive: false }), med()), s));
    assert.deepEqual(summary(step), ['save', 'schedule', 1]);
    assert.deepEqual([step.record.isActive, step.changed.schedule], [false, T1]);
  });

  test('archive then restore before syncing: only the pause is sent', () =>
    assert.deepEqual(summary(nextStep(group(clean(med()), tracked(sch({ isActive: false }), sch())))), ['save', 'schedule', 1]));

  test('schedule deleted and another added: delete first', () => {
    const old = tracked(sch({ deletedAt: T1 }), sch({ version: 4 }));
    const fresh = tracked(sch({ id: uuid('b', 2) }), null);
    assert.deepEqual(summary(nextStep(group(clean(med()), fresh, old))), ['delete', 'schedule', 4]);
    assert.deepEqual(summary(nextStep(group(clean(med()), fresh, clean(old.local)))), ['save', 'schedule', null]);
    // Still unanswered: the new one waits.
    const unsure = { ...old, entry: sent(old.local) };
    assert.deepEqual(nextStep(group(clean(med()), fresh, unsure)), { do: 'settle', entity: 'schedule', id: old.local.id });
  });

  test('medication deleted: one delete, whatever else was waiting', () => {
    const g = group(tracked(med({ name: 'X', deletedAt: T1 }), med({ version: 2 })), tracked(sch({ endDate: '2026-03-01' }), sch()));
    assert.deepEqual(summary(nextStep(g)), ['delete', 'medication', 2]);
    assert.equal(nextStep(group(tracked(med({ deletedAt: T1 }), null, entry({ everSent: true })))), null);
  });

  test('an unanswered request is settled before anything else is sent', () =>
    assert.deepEqual(nextStep(group(tracked(med({ name: 'Newer' }), med(), sent(med({ name: 'Older' }))))), { do: 'settle', entity: 'medication', id: med().id }));

  test('a decision or refusal holds back what follows it, not what comes before', () => {
    const edited = tracked(med({ name: 'X' }), med());
    for (const state of ['conflict', 'failed']) {
      const stuck = entry({ state });
      assert.equal(nextStep(group({ ...edited, entry: stuck }, tracked(sch(), null))), null);
      const s = { ...tracked(sch({ endDate: '2026-03-01' }), sch()), entry: stuck };
      assert.equal(nextStep(group(tracked(med({ isActive: false }), med()), s)), null);
      assert.deepEqual(summary(nextStep(group(edited, s))), ['save', 'medication', 1]);
    }
  });
});

describe('settling and conflicts', () => {
  const judge = (t, server, revision = 1) => J.judge(t, revision, server, R.medicationRules);
  const mine = med({ name: 'Mine' });

  test('answer lost, request arrived: confirmed', () => {
    const t = tracked(mine, med(), sent(mine));
    assert.deepEqual(judge(t, med({ name: 'Mine', version: 2 })), { is: 'confirmed', adopt: true });
  });
  test('an edit and an archive: confirming the edit keeps the archive waiting', () => {
    const t = tracked(med({ name: 'Mine', isActive: false }), med(), sent(mine));
    assert.deepEqual(judge(t, med({ name: 'Mine', version: 2 })), { is: 'confirmed', adopt: false });
  });
  test('the same, but edited since: confirmed without touching the newer edit', () => {
    const t = tracked(med({ name: 'Newest' }), med(), sent(mine, 1));
    assert.deepEqual(judge(t, med({ name: 'Mine', version: 2 }), 2), { is: 'confirmed', adopt: false });
  });
  test('request never arrived: unchanged', () => {
    assert.deepEqual(judge(tracked(mine, med(), sent(mine)), med()), { is: 'unchanged' });
    assert.deepEqual(judge(tracked(mine, null, sent(mine)), null), { is: 'unchanged' });
  });
  test('an older answer is never a conflict', () =>
    assert.deepEqual(judge(tracked(mine, med({ version: 5 })), med({ name: 'Old', version: 4 })), { is: 'unchanged' }));
  test('both devices ended up with the same: no question', () =>
    assert.deepEqual(judge(tracked(mine, med()), med({ name: 'Mine', version: 7 })), { is: 'confirmed', adopt: true }));
  test('each kind of conflict', () => {
    const kind = (local, server) => judge(tracked(local, med()), server).kind;
    assert.equal(kind(mine, med({ name: 'Theirs', version: 2 })), 'both_edited');
    assert.equal(kind(med({ isActive: false }), med({ name: 'Theirs', version: 2 })), 'both_edited');
    assert.equal(kind(mine, med({ deletedAt: T1, version: 2 })), 'edited_here_deleted_there');
    assert.equal(kind(med({ deletedAt: T1 }), med({ name: 'Theirs', version: 2 })), 'deleted_here_edited_there');
  });
  test('a record the server lost is not a deletion', () => assert.deepEqual(judge(tracked(mine, med()), null), { is: 'missing' }));

  test('another current schedule on the server', () => {
    const other = sch({ id: uuid('b', 2) });
    assert.equal(J.judgeOtherSchedule(tracked(sch(), null), other), 'second_schedule');
    assert.equal(J.judgeOtherSchedule(tracked(sch({ endDate: '2026-03-01' }), sch()), other), 'both_edited');
    assert.equal(J.judgeOtherSchedule(tracked(sch({ deletedAt: T1 }), sch()), other), null);
    assert.equal(J.judgeOtherSchedule(clean(sch()), sch()), null);
  });
});

describe('after archiving', () => {
  const archived = med({ isActive: false, version: 2, updatedAt: T1 });
  const paused = (x) => sch({ isActive: false, version: 2, updatedAt: T1, ...x });
  const after = (t, server) => J.judgeAfterArchive(t, 1, server, archived);

  test('the pause it caused is not a conflict', () =>
    assert.deepEqual(after(tracked(sch({ isActive: false }), sch()), paused()), { is: 'confirmed', adopt: true }));
  test('edited on another device before: their edit stays, paused', () =>
    assert.deepEqual(after(tracked(sch({ isActive: false }), sch()), paused({ version: 3, endDate: '2026-05-01' })), { is: 'confirmed', adopt: true }));
  test('restored and edited here meanwhile: the base moves, the edit stays', () =>
    assert.deepEqual(after(tracked(sch({ endDate: '2026-03-01' }), sch()), paused()), { is: 'confirmed', adopt: false }));
  test('the same, but someone else paused it: a conflict', () => {
    const t = tracked(sch({ endDate: '2026-03-01' }), sch());
    assert.equal(after(t, paused({ updatedAt: T2 })).is, 'conflict'); // Another moment.
    assert.equal(after(t, paused({ version: 3 })).is, 'conflict'); // More than one change.
    assert.equal(after(t, paused({ endDate: '2026-05-01' })).is, 'conflict'); // Not only paused.
  });
});

test('an archive of ours is recognised however it became known', () => {
  assert.ok(J.wasArchived(med(), med({ isActive: false })) && J.wasArchived(null, med({ isActive: false })));
  assert.ok(!J.wasArchived(med({ isActive: false }), med({ isActive: false })) && !J.wasArchived(med(), med()));
  assert.ok(!J.wasArchived(med(), med({ isActive: false, deletedAt: T1 })));
});

test('a schedule follows its medication', () => {
  assert.equal(R.underMedication(sch(), med({ isActive: false })).isActive, false);
  assert.equal(R.underMedication(sch(), med({ deletedAt: T1 })).deletedAt, T1);
  const paused = sch({ isActive: false });
  assert.equal(R.underMedication(paused, med()), paused); // Restoring never resumes it.
});

describe('downloads', () => {
  const pull = (t, server, revision = 1) => J.decidePull(t, revision, server, R.medicationRules);
  const newer = med({ name: 'Theirs', version: 2 });
  test('nothing waiting here', () => {
    assert.deepEqual(pull(null, newer), { do: 'insert' });
    assert.deepEqual(pull(null, med({ deletedAt: T1 })), { do: 'ignore' });
    assert.deepEqual(pull(clean(med()), newer), { do: 'replace' });
    assert.deepEqual(pull(clean(med()), med({ deletedAt: T1, version: 2 })), { do: 'replace' });
    assert.deepEqual(pull(clean(med()), med()), { do: 'ignore' });
    assert.deepEqual(pull(clean(med({ version: 3 })), newer), { do: 'ignore' });
  });
  test('something waiting here is never replaced', () => {
    const t = tracked(med({ name: 'Mine' }), med());
    assert.deepEqual(pull(t, med()), { do: 'ignore' });
    assert.deepEqual(pull(t, newer), { do: 'judge', verdict: { is: 'conflict', kind: 'both_edited' } });
  });
  test('already in conflict: keep the newest server copy; agreement ends it', () => {
    const t = tracked(med({ name: 'Mine' }), med(), entry({ state: 'conflict' }));
    assert.deepEqual(pull(t, med({ name: 'Again', version: 3 })), { do: 'refresh-conflict' });
    assert.deepEqual(pull(t, med({ name: 'Mine', version: 3 })), { do: 'judge', verdict: { is: 'confirmed', adopt: true } });
  });
  test('medication deleted there while only its schedule was changed here: ask', () => {
    const gone = med({ deletedAt: T1, version: 2 });
    const edited = tracked(sch({ endDate: '2026-03-01' }), sch());
    assert.equal(J.isWorkLost(gone, [edited]), true);
    assert.equal(J.isWorkLost(gone, [tracked(sch(), null)]), true);
    assert.equal(J.isWorkLost(gone, [clean(sch()), tracked(sch({ deletedAt: T1 }), sch())]), false);
    assert.equal(J.isWorkLost(med({ version: 2 }), [edited]), false);
  });
  test('our create arriving after we deleted it', () => {
    const gone = tracked(med({ deletedAt: T1 }), null, null);
    assert.deepEqual(pull(gone, med()), { do: 'delete-late-create' });
    assert.equal(pull(gone, newer).verdict.kind, 'deleted_here_edited_there');
    assert.deepEqual(pull(gone, med({ deletedAt: T2, version: 2 })), { do: 'replace' });
  });
});

describe('decisions', () => {
  let n = 100;
  const newId = () => uuid('d', n++);
  const mine = med({ name: 'Mine' });
  const theirs = med({ name: 'Theirs', version: 4 });
  /** What would be sent after storing one resolved record. */
  const then = (s, rules) => R.nextEntry({ ...s, entry: null }, rules);

  test('medication edited in both places', () => {
    let r = resolveMedication('theirs', mine, theirs, null, newId);
    assert.deepEqual(r, { medications: [{ local: theirs, base: theirs }], schedules: [], forget: [] });
    r = resolveMedication('mine', mine, theirs, null, newId);
    assert.equal(r.medications[0].local.name, 'Mine');
    assert.deepEqual(summary(nextStep(group({ ...r.medications[0], entry: entry() }))), ['save', 'medication', 4]);
    assert.equal(J.judge({ ...r.medications[0], entry: entry() }, 1, med({ name: 'Third', version: 5 }), R.medicationRules).is, 'conflict');
  });

  test('edited here, deleted there', () => {
    const gone = med({ deletedAt: T1, version: 4 });
    const s = { local: sch(), base: sch() };
    let r = resolveMedication('theirs', mine, gone, s, newId);
    assert.ok(r.medications[0].local.deletedAt && r.schedules[0].local.deletedAt);
    assert.equal(then(r.schedules[0], R.scheduleRules), 'nothing');
    r = resolveMedication('theirs', mine, gone, { local: sch(), base: null }, newId);
    assert.deepEqual(r.forget, [sch().id]);

    r = resolveMedication('mine', mine, gone, s, newId);
    const [old, copy] = r.medications;
    const [oldSchedule, newSchedule] = r.schedules;
    assert.ok(old.local.deletedAt && oldSchedule.local.deletedAt);
    assert.deepEqual([copy.local.name, copy.local.deletedAt, copy.base], ['Mine', null, null]);
    assert.equal(newSchedule.local.medicationId, copy.local.id);
    const ids = [mine.id, sch().id, ...sch().slots.map((x) => x.id)];
    const fresh = [copy.local.id, newSchedule.local.id, ...newSchedule.local.slots.map((x) => x.id)];
    assert.equal(new Set([...ids, ...fresh]).size, 8); // Every id is new.
    assert.ok(newSchedule.local.slots.every((x) => x.scheduleId === newSchedule.local.id));
    assert.equal(then(copy, R.medicationRules), 'CREATE');
  });

  test('deleted here, edited there', () => {
    const removed = med({ deletedAt: T1 });
    let r = resolveMedication('theirs', removed, theirs, { local: sch({ deletedAt: T1 }), base: sch() }, newId);
    assert.equal(r.medications[0].local.deletedAt, null);
    assert.equal(r.schedules[0].local.deletedAt, null); // Its schedule comes back too.
    r = resolveMedication('mine', removed, theirs, null, newId);
    assert.deepEqual(summary(nextStep(group({ ...r.medications[0], entry: entry() }))), ['delete', 'medication', 4]);
  });

  test('archived here, edited there, theirs chosen: the schedule runs again too', () => {
    const s = { local: sch({ isActive: false }), base: sch() };
    const r = resolveMedication('theirs', med({ isActive: false }), theirs, s, newId);
    assert.equal(r.schedules[0].local.isActive, true);
    // A schedule the user had changed as well keeps its change.
    const edited = { ...s, local: sch({ isActive: false, endDate: '2026-03-01' }) };
    assert.deepEqual(resolveMedication('theirs', med({ isActive: false }), theirs, edited, newId).schedules, []);
  });

  test('schedule edited in both places keeps one side whole', () => {
    const a = sch({ slots: [slot(1, '07:00')] });
    const b = sch({ version: 3, slots: [slot(2, '21:00')] });
    assert.deepEqual(resolveSchedule('theirs', { local: a, base: sch() }, b, null, null, T2, newId).schedules, [{ local: b, base: b }]);
    assert.deepEqual(resolveSchedule('mine', { local: a, base: sch() }, b, null, null, T2, newId).schedules, [{ local: a, base: b }]);
  });

  test('mine still has a time that was removed there: it gets a new id, the others keep theirs', () => {
    const b = sch({ version: 3, slots: [slot(1, '08:00'), slot(2, '20:00', { deletedAt: T1 })] });
    const [{ local }] = resolveSchedule('mine', { local: sch({ endDate: '2026-03-01' }), base: sch() }, b, null, null, T2, newId).schedules;
    assert.deepEqual(local.slots.map((x) => x.localTime), ['08:00', '20:00']);
    assert.equal(local.slots[0].id, uuid('c', 1));
    assert.notEqual(local.slots[1].id, uuid('c', 2));
  });

  test('deleted and replaced here, edited there', () => {
    const removed = { local: sch({ deletedAt: T1 }), base: sch() };
    const b = sch({ version: 3, endDate: '2026-03-01' });
    const added = sch({ id: uuid('b', 2) });
    let r = resolveSchedule('theirs', removed, b, null, added, T2, newId);
    assert.deepEqual(r, { medications: [], schedules: [{ local: b, base: b }], forget: [added.id] });
    r = resolveSchedule('mine', removed, b, null, added, T2, newId);
    assert.deepEqual(r, { medications: [], schedules: [{ local: removed.local, base: b }], forget: [] });
  });

  test('two devices added a schedule', () => {
    const a = { local: sch(), base: null };
    const other = sch({ id: uuid('b', 2), version: 2 });
    let r = resolveSchedule('theirs', a, null, other, null, T2, newId);
    assert.deepEqual([r.forget, r.schedules], [[sch().id], [{ local: other, base: other }]]);
    r = resolveSchedule('mine', a, null, other, null, T2, newId);
    assert.deepEqual(r.forget, []);
    const g = group(clean(med()), ...r.schedules.map((s) => ({ ...s, entry: entry() })));
    assert.deepEqual(summary(nextStep(g)), ['delete', 'schedule', 2]);
    assert.equal(r.schedules[1].local.id, sch().id); // Never known to the server, so its ids can stay.
  });

  test('schedule replaced there while edited here', () => {
    const gone = sch({ deletedAt: T1, version: 3 });
    const other = sch({ id: uuid('b', 2) });
    let r = resolveSchedule('theirs', { local: sch({ endDate: '2026-03-01' }), base: sch() }, gone, other, null, T2, newId);
    assert.deepEqual(r.schedules.map((s) => [s.local.id, !!s.local.deletedAt]), [[gone.id, true], [other.id, false]]);
    r = resolveSchedule('mine', { local: sch({ endDate: '2026-03-01' }), base: sch() }, gone, other, null, T2, newId);
    const current = r.schedules.filter((s) => !s.local.deletedAt);
    assert.equal(current.length, 1);
    assert.equal(current[0].local.endDate, '2026-03-01');
    assert.ok(![gone.id, other.id].includes(current[0].local.id));
  });
});

describe('retries and status', () => {
  test('one line, only when there is something to say, and never "synced"', () => {
    const f = { waiting: 0, conflicts: 0, failed: 0, stopped: null };
    const say = (x, guestEnded = false) => syncMessage({ ...f, ...x }, guestEnded)?.text ?? null;
    assert.equal(say({}), null);
    assert.equal(say({ waiting: 1 }), '1 change waiting to sync');
    assert.equal(say({ stopped: 'offline' }), 'Offline');
    assert.equal(say({ stopped: 'offline', waiting: 3 }), 'Offline · 3 changes waiting to sync');
    assert.equal(say({ stopped: 'server', waiting: 1 }), 'Can’t sync right now · 1 change waiting to sync');
    // Questions have their own notice and aren't counted as waiting.
    assert.equal(say({ waiting: 2, conflicts: 2 }), null);
    assert.equal(say({ waiting: 3, conflicts: 1, failed: 1, stopped: 'offline' }), '1 change couldn’t be synced');
    assert.equal(syncMessage({ ...f, waiting: 1, failed: 1 }, false).needsUser, true);
    assert.match(say({ stopped: 'auth', waiting: 4 }, true), /can’t sync any more/);
  });

  test('waits 5 s, doubling to 5 minutes, shortened by up to half', () => {
    assert.deepEqual([1, 2, 3, 7, 99].map((a) => retryDelay(a, 1)), [5_000, 10_000, 20_000, 300_000, 300_000]);
    assert.equal(retryDelay(1, 0), 2_500);
    assert.equal(retryDelay(0, 1), 5_000);
  });
  test('the most important thing is shown, and a local save is never called synced', () => {
    const f = { running: false, waiting: 0, conflicts: 0, failed: 0, stopped: null, everSynced: true };
    assert.equal(syncState(f), 'SUCCESS');
    assert.equal(syncState({ ...f, everSynced: false }), 'IDLE');
    assert.equal(syncState({ ...f, waiting: 1 }), 'IDLE');
    assert.equal(syncState({ ...f, waiting: 1, stopped: 'offline' }), 'RETRY_PENDING');
    assert.equal(syncState({ ...f, waiting: 1, conflicts: 1, stopped: 'offline' }), 'CONFLICT');
    assert.equal(syncState({ ...f, waiting: 2, conflicts: 1, failed: 1 }), 'FAILED');
    assert.equal(syncState({ ...f, running: true, failed: 1 }), 'SYNCING');
  });
});
