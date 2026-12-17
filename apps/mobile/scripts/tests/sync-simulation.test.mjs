/**
 * The sync rules under random use: one or two devices, random edits, requests
 * and answers that get lost, and edits made while an upload is running.
 *
 * Everything around the rules is a small model: the server below copies the
 * database's behaviour (tested for real in supabase/tests), and the device
 * stands in for the sync engine of step 5. Fictional data only.
 *
 * SEED=123 repeats one run; RUNS=5000 does more.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadTs } from './load-ts.mjs';

const { nextEntry, isOnlyPaused, currentSlots, underMedication, medicationRules, scheduleRules } = loadTs('src/domain/sync/records.ts');
const { nextStep } = loadTs('src/domain/sync/plan.ts');
const { judge, judgeAfterArchive, judgeOtherSchedule, decidePull, isWorkLost, wasArchived } = loadTs('src/domain/sync/judge.ts');
const { resolveMedication, resolveSchedule } = loadTs('src/domain/sync/resolve.ts');

const RUNS = Number(process.env.RUNS ?? 400);

/** Repeatable random numbers (mulberry32). */
const random = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

class Offline extends Error {}
class Refused extends Error {}

function world(seed) {
  const rnd = random(seed);
  const chance = (p) => rnd() < p;
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  let clock = Date.parse('2026-01-01T00:00:00Z');
  const now = () => new Date((clock += 60_000)).toISOString();
  let ids = 0;
  const user = { away: false };
  const newId = () => `${String(++ids).padStart(8, '0')}-0000-4000-8000-000000000000`;
  return { rnd, chance, pick, now, newId, user };
}

function createServer({ now }) {
  const medications = new Map();
  const schedules = new Map();
  const current = (medicationId) =>
    [...schedules.values()].find((s) => s.medicationId === medicationId && !s.deletedAt) ?? null;
  const copy = (r) => (r ? structuredClone(r) : null);
  const bump = (r, x, at) => ({ ...r, ...x, version: r.version + 1, updatedAt: at });

  return {
    medications,
    schedules,
    snapshot: () => structuredClone({ medications: [...medications.values()], schedules: [...schedules.values()] }),
    read: (entity, id) => copy((entity === 'medication' ? medications : schedules).get(id)),
    current: (id) => copy(current(id)),
    run(step) {
      const at = now();
      const { record, expectedVersion } = step;
      const table = step.entity === 'medication' ? medications : schedules;
      const old = table.get(record.id);
      if (expectedVersion === null ? old : !old || old.version !== expectedVersion || old.deletedAt) throw new Refused();

      if (step.entity === 'medication') {
        const x = step.do === 'delete' ? { deletedAt: at } : step.do === 'archive' ? { isActive: false } : record;
        const next = old
          ? { ...bump(old, x, at), version: old.version + 1, updatedAt: at }
          : { ...record, isActive: true, version: 1, deletedAt: null, updatedAt: at };
        medications.set(record.id, structuredClone(next));
        const s = current(record.id);
        if (s && next.deletedAt) schedules.set(s.id, bump(s, { deletedAt: at }, at));
        else if (s?.isActive && !next.isActive) schedules.set(s.id, bump(s, { isActive: false }, at));
        return copy(next);
      }
      if (step.do === 'delete') {
        schedules.set(record.id, bump(old, { deletedAt: at }, at));
        return copy(schedules.get(record.id));
      }
      const m = medications.get(record.medicationId);
      const other = current(record.medicationId);
      if (!old && other) throw new Refused();
      if (record.isActive && (!m || !m.isActive || m.deletedAt)) throw new Refused();
      if (!m || m.deletedAt) throw new Refused();
      const limit = (t, floor) => (t === undefined || t === null ? undefined : t > at ? at : t < floor ? floor : t);
      const floor = old?.updatedAt ?? '';
      const next = {
        ...record,
        version: (old?.version ?? 0) + 1,
        deletedAt: null,
        updatedAt: at,
        effectiveFrom: limit(step.changed.schedule, floor) ?? old?.effectiveFrom ?? at,
        slots: currentSlots(record).map((x, i) => ({
          ...x,
          sortOrder: i,
          effectiveFrom: limit(step.changed.slots[x.id], floor) ?? old?.slots.find((o) => o.id === x.id)?.effectiveFrom ?? at,
        })),
      };
      schedules.set(record.id, structuredClone(next));
      return copy(next);
    },
  };
}

function createDevice(w, server) {
  /** id -> { entity, local, base, entry, revision, conflict } */
  const medications = new Map();
  const schedules = new Map();
  const stats = { conflicts: 0 };
  const rulesOf = (r) => (r.entity === 'medication' ? medicationRules : scheduleRules);
  const tableOf = (r) => (r.entity === 'medication' ? medications : schedules);
  const of = (medicationId) => [...schedules.values()].filter((s) => s.local.medicationId === medicationId);
  const live = (medicationId) => of(medicationId).find((s) => !s.local.deletedAt) ?? null;

  /** Recalculates the outbox entry, keeping what is known about earlier requests. */
  const settleEntry = (r) => {
    const next = nextEntry(r, rulesOf(r));
    if (next === 'forget') tableOf(r).delete(r.local.id);
    else if (next === 'nothing') Object.assign(r, { entry: null, conflict: null });
    else r.entry ??= { state: 'pending', sent: null, everSent: false };
  };
  const put = (entity, local, base) => {
    const r = { entity, local, base, entry: null, revision: 1, conflict: null };
    tableOf(r).set(local.id, r);
    return r;
  };
  const change = (r, x) => {
    r.local = { ...r.local, ...x };
    r.revision++;
    settleEntry(r);
  };
  const pauseWith = (medicationId) => {
    const s = live(medicationId);
    if (s?.local.isActive) change(s, { isActive: false });
  };

  // ---- What the user does (always allowed, online or not) ----------------------
  const acts = {
    add() {
      const id = w.newId();
      const blank = { genericName: null, dosageAmount: null, dosageUnit: null, form: null, route: null, instructions: null, color: null, icon: null, startDate: null, endDate: null };
      settleEntry(put('medication', { id, name: 'Testalin', notes: null, ...blank, isActive: true, version: 0, deletedAt: null, updatedAt: w.now() }, null));
    },
    edit: (m) => change(m, { notes: `note ${w.newId()}` }),
    archive(m) {
      pauseWith(m.local.id);
      change(m, { isActive: !m.local.isActive });
    },
    remove(m) {
      const at = w.now();
      for (const s of of(m.local.id)) {
        if (!s.base && !s.entry?.everSent) schedules.delete(s.local.id);
        else Object.assign(s, { local: { ...s.local, deletedAt: s.local.deletedAt ?? at }, entry: null, conflict: null, revision: s.revision + 1 });
      }
      m.conflict = null;
      if (m.entry?.state === 'conflict') m.entry.state = 'pending';
      change(m, { deletedAt: at });
    },
    schedule(m) {
      const at = w.now();
      const s = live(m.local.id);
      const slot = (localTime) => ({ id: w.newId(), localTime, label: null, sortOrder: 0, isActive: true, deletedAt: null, effectiveFrom: at });
      const time = () => `${String(Math.floor(w.rnd() * 24)).padStart(2, '0')}:00`;
      if (!s) {
        if (!m.local.isActive) return;
        const id = w.newId();
        settleEntry(put('schedule', { id, medicationId: m.local.id, frequencyType: 'daily', intervalDays: null, daysOfWeek: null, timezoneMode: 'home', startDate: '2026-01-01', endDate: null, effectiveFrom: at, slots: [slot(time())], isActive: true, version: 0, deletedAt: null, updatedAt: at }, null));
      } else if (w.chance(0.15)) {
        change(s, { deletedAt: at });
      } else if (w.chance(0.3)) {
        if (s.local.isActive) change(s, { isActive: false });
        else if (m.local.isActive) change(s, { isActive: true, effectiveFrom: at });
      } else {
        const times = new Map(currentSlots(s.local).map((x) => [x.localTime, x]));
        const t = time();
        if (!times.has(t)) {
          const kept = [...times.values()];
          const next = w.chance(0.5) ? [...kept, slot(t)] : [{ ...kept[0], localTime: t, effectiveFrom: at }, ...kept.slice(1)];
          change(s, { slots: next.sort((a, b) => a.localTime.localeCompare(b.localTime)).map((x, i) => ({ ...x, sortOrder: i })) });
        }
      }
    },
  };
  const act = () => {
    const mine = [...medications.values()].filter((m) => !m.local.deletedAt);
    if (mine.length === 0 || (mine.length < 3 && w.chance(0.15))) return acts.add();
    const m = w.pick(mine);
    const r = w.rnd();
    if (r < 0.3) acts.edit(m);
    else if (r < 0.45) acts.archive(m);
    else if (r < 0.52) acts.remove(m);
    else acts.schedule(m);
  };

  // ---- Server answers ------------------------------------------------------------
  const follow = (r, fromServer, verdict, other = null) => {
    if (verdict.is === 'missing') assert.fail('the server lost a record');
    if (verdict.is === 'unchanged') {
      if (r.entry) r.entry.sent = null;
      settleEntry(r);
    } else if (verdict.is === 'confirmed') {
      if (verdict.adopt) {
        // The one way a waiting change could be lost without asking.
        const agreed = rulesOf(r).same(r.local, fromServer);
        const onlyPause = r.entity === 'schedule' && r.base && !fromServer.isActive && (isOnlyPaused(r.local, r.base) || !scheduleRules.isChanged(r.local, r.base));
        assert.ok(agreed || onlyPause, `a waiting ${r.entity} change was overwritten`);
        r.local = fromServer;
        r.revision++;
      }
      r.base = fromServer;
      r.conflict = null;
      r.entry = null;
      settleEntry(r);
    } else {
      stats.conflicts++;
      if (process.env.TRACE) console.error('CONFLICT', JSON.stringify({ kind: verdict.kind, local: r.local, base: r.base, entry: r.entry, fromServer, other }, null, 1));
      r.entry = { state: 'conflict', sent: null, everSent: true };
      r.conflict = { kind: verdict.kind, server: fromServer, other };
    }
  };
  /** Judges a schedule, its replacement on the server included. */
  const judgeSchedule = (s, fromServer, other) => {
    const kind = other && judgeOtherSchedule(s, other);
    return kind ? { is: 'conflict', kind } : judge(s, s.revision, fromServer, scheduleRules);
  };

  /** The medication's answer, with what an archive did to its schedule. */
  const followMedication = (m, fromServer) => {
    const verdict = judge(m, m.revision, fromServer, medicationRules);
    const archived = verdict.is === 'confirmed' && wasArchived(m.base, fromServer);
    follow(m, fromServer, verdict);
    if (!archived || m.local.deletedAt) return;
    const s = of(m.local.id).find((x) => x.base && !x.base.deletedAt && x.entry?.state !== 'conflict');
    if (!s) return;
    const after = server.read('schedule', s.local.id);
    follow(s, after, judgeAfterArchive(s, s.revision, after, fromServer));
  };

  // ---- Sync ------------------------------------------------------------------------
  const push = (net) => {
    for (const id of [...medications.keys()]) {
      for (let guard = 0; medications.has(id); guard++) {
        assert.ok(guard < 60, 'sending never ends');
        const m = medications.get(id);
        const step = nextStep({ medication: m, schedules: of(id) });
        if (!step) break;
        const r = step.entity === 'medication' ? m : schedules.get(step.id ?? step.record.id);
        const look = () => {
          net();
          const fromServer = server.read(r.entity, r.local.id);
          if (r.entity === 'medication') followMedication(r, fromServer);
          else {
            const other = server.current(id);
            follow(r, fromServer, judgeSchedule(r, fromServer, other), other?.id === r.local.id ? null : other);
          }
        };
        if (step.do === 'settle') {
          look();
          continue;
        }
        r.entry ??= { state: 'pending', sent: null, everSent: false };
        r.entry.sent = { record: structuredClone(step.record), revision: r.revision };
        r.entry.everSent = true;
        net(); // The request may be lost…
        let fromServer;
        try {
          fromServer = server.run(step);
        } catch (e) {
          if (!(e instanceof Refused)) throw e;
          look();
          // Still refused with nothing to decide: another device archived or deleted the medication.
          if (r.entry?.state === 'pending') break;
          continue;
        }
        net(); // …or its answer…
        if (!w.user.away && w.chance(0.2)) act(); // …and the user doesn't wait for either.
        if (tableOf(r).get(r.local.id) !== r || !r.entry?.sent) continue;
        if (r.entity === 'medication') followMedication(r, fromServer);
        else follow(r, fromServer, judge(r, r.revision, fromServer, scheduleRules));
      }
    }
  };

  const pull = (net) => {
    net();
    const data = server.snapshot();
    net();
    const schedulesFor = (id) => data.schedules.filter((s) => s.medicationId === id);
    for (const fromServer of data.medications) {
      const m = medications.get(fromServer.id) ?? null;
      const action = decidePull(m, m?.revision ?? 0, fromServer, medicationRules);
      if (action.do === 'insert') put('medication', fromServer, fromServer);
      else if (action.do === 'refresh-conflict') m.conflict.server = fromServer;
      else if (action.do === 'judge') follow(m, fromServer, action.verdict);
      else if (action.do === 'delete-late-create') Object.assign(m, { base: fromServer }) && settleEntry(m);
      else if (action.do === 'replace') {
        if (isWorkLost(fromServer, of(m.local.id))) {
          follow(m, fromServer, { is: 'conflict', kind: 'edited_here_deleted_there' });
        } else {
          const archivedThere = m.local.isActive && !fromServer.isActive;
          Object.assign(m, { local: fromServer, base: fromServer, revision: m.revision + 1 });
          if (archivedThere) pauseWith(m.local.id);
        }
      }
    }
    for (const m of medications.values()) {
      const id = m.local.id;
      const all = schedulesFor(id);
      if (m.conflict?.server.deletedAt) continue; // That decision covers the schedule.
      // Deletions first: one current schedule per medication.
      for (const fromServer of [...all.filter((s) => s.deletedAt), ...all.filter((s) => !s.deletedAt)]) {
        const s = schedules.get(fromServer.id) ?? null;
        const other = all.find((x) => !x.deletedAt) ?? null;
        if (m.local.deletedAt) {
          // Deleted with its medication here; only the base follows.
          if (s) Object.assign(s, { base: fromServer, entry: null, conflict: null });
          else if (!fromServer.deletedAt) put('schedule', { ...fromServer, deletedAt: w.now() }, fromServer);
          continue;
        }
        if (s?.conflict) {
          s.conflict = { ...s.conflict, server: fromServer, other: other?.id === s.local.id ? null : other };
          continue;
        }
        if (s?.entry && !s.local.deletedAt && fromServer.deletedAt && other) {
          follow(s, fromServer, judgeSchedule(s, fromServer, other), other);
          continue;
        }
        const mine = live(id);
        if (!s && !fromServer.deletedAt && mine) {
          if (mine.conflict) mine.conflict.other = fromServer;
          else follow(mine, server.read('schedule', mine.local.id), judgeSchedule(mine, null, fromServer), fromServer);
          continue;
        }
        const action = decidePull(s, s?.revision ?? 0, fromServer, scheduleRules);
        const store = () => {
          const r = s ?? put('schedule', fromServer, fromServer);
          Object.assign(r, { base: fromServer, local: fromServer, revision: r.revision + 1 });
          if (!m.local.isActive && r.local.isActive && !r.local.deletedAt) change(r, { isActive: false });
        };
        if (action.do === 'insert' || action.do === 'replace') store();
        else if (action.do === 'delete-late-create') Object.assign(s, { base: fromServer }) && settleEntry(s);
        else if (action.do === 'judge') {
          const archive = !m.local.isActive && m.base && !m.base.isActive ? m.base : null;
          follow(s, fromServer, archive ? judgeAfterArchive(s, s.revision, fromServer, archive) : action.verdict);
        }
      }
    }
  };

  /** Returns how many decisions were made. A full download must follow, as in the design. */
  const decide = () => {
    let made = 0;
    for (const r of [...medications.values(), ...schedules.values()]) {
      if (!r.conflict || tableOf(r).get(r.local.id) !== r) continue;
      made++;
      const choice = w.pick(['theirs', 'mine']);
      const { server: theirs, other } = r.conflict;
      const s = r.entity === 'medication' ? (live(r.local.id) ?? of(r.local.id).find((x) => x.base && !x.base.deletedAt) ?? null) : null;
      const out =
        r.entity === 'medication'
          ? resolveMedication(choice, r.local, theirs, s, w.newId)
          : resolveSchedule(choice, r, theirs, other, live(r.local.medicationId)?.local ?? null, w.now(), w.newId);
      out.forget.forEach((id) => schedules.delete(id));
      for (const [entity, list] of [['medication', out.medications], ['schedule', out.schedules]]) {
        for (const x of list) {
          const old = (entity === 'medication' ? medications : schedules).get(x.local.id);
          const n = put(entity, x.local, x.base);
          if (old) n.revision = old.revision + 1;
          settleEntry(n);
        }
      }
      fit();
    }
    return made;
  };
  /** A schedule taken from the server still has to fit its medication as it is here. */
  const fit = () => {
    for (const s of schedules.values()) {
      const m = medications.get(s.local.medicationId);
      const fitted = underMedication(s.local, m.local);
      // Nothing is ever sent for the schedule of a deleted medication.
      if (m.local.deletedAt) Object.assign(s, { local: fitted, entry: null, conflict: null });
      else if (fitted !== s.local) change(s, fitted);
    }
  };

  const check = () => {
    for (const m of medications.values()) {
      const current = of(m.local.id).filter((s) => !s.local.deletedAt);
      assert.ok(current.length <= 1, `two current schedules of ${m.local.id.slice(5, 8)}`);
      if (m.local.deletedAt) assert.equal(current.length, 0, 'a schedule without its medication');
      for (const s of current) {
        assert.ok(m.local.isActive || !s.local.isActive, 'an active schedule under an archived medication');
        assert.equal(new Set(currentSlots(s.local).map((x) => x.localTime)).size, currentSlots(s.local).length);
      }
    }
  };
  return {
    stats,
    medications,
    schedules,
    act: () => (act(), check()),
    sync(net) {
      try {
        push(net);
        check();
        pull(net);
        fit();
      } catch (e) {
        if (!(e instanceof Offline)) throw e;
      }
      check();
    },
    decide() {
      const made = decide();
      check();
      return made;
    },
    idle: () => [...medications.values(), ...schedules.values()].every((r) => !r.entry),
  };
}

const content = (d) => {
  const strip = (r, rules) => (r.local.deletedAt ? [] : [[r.local.id, r.local, rules]]);
  return new Map([...d.medications.values()].flatMap((m) => strip(m, medicationRules)).concat([...d.schedules.values()].flatMap((s) => strip(s, scheduleRules))));
};

function simulate(seed, count) {
  const w = world(seed);
  const server = createServer(w);
  const devices = Array.from({ length: count }, () => createDevice(w, server));
  const good = () => undefined;
  const bad = () => {
    if (w.chance(0.12)) throw new Offline();
  };
  for (let i = 0; i < 60; i++) {
    const d = w.pick(devices);
    if (w.chance(0.7)) d.act();
    else d.sync(w.chance(0.5) ? bad : good);
    if (w.chance(0.1)) d.decide();
  }
  w.user.away = true;
  if (count === 1) devices[0].expected = content(devices[0]);
  for (let i = 0; ; i++) {
    assert.ok(i < 60, 'the devices never agree');
    const before = JSON.stringify(server.snapshot());
    let decided = 0;
    for (const d of devices) {
      d.sync(good);
      decided += d.decide();
    }
    // A whole round in which nobody had anything to send or decide.
    if (decided === 0 && devices.every((d) => d.idle()) && JSON.stringify(server.snapshot()) === before) break;
  }
  for (const d of devices) {
    const here = content(d);
    const there = [...server.medications.values(), ...server.schedules.values()].filter((r) => !r.deletedAt);
    const short = (r) => `${r.slots ? 's' : 'm'}${r.id.slice(5, 8)}${r.slots ? `<m${r.medicationId.slice(5, 8)}` : ''}${r.isActive ? '' : ' off'}`;
    assert.equal(here.size, there.length, `phone and server differ: ${[...here.values()].map(short)} / ${there.map(short)}`);
    for (const r of there) {
      const [, local, rules] = [r.id, here.get(r.id), r.slots ? scheduleRules : medicationRules];
      assert.ok(local && rules.same(local, r), `phone and server differ:\n${JSON.stringify(local)}\n${JSON.stringify(r)}`);
    }
  }
  return devices;
}

/** Names the run that failed, so it can be repeated. */
const runs = (count, after) => {
  const seeds = process.env.SEED ? [Number(process.env.SEED)] : Array.from({ length: RUNS }, (_, i) => i + 1);
  let conflicts = 0;
  for (const seed of seeds) {
    try {
      const devices = simulate(seed, count);
      conflicts += devices.reduce((n, d) => n + d.stats.conflicts, 0);
      after?.(devices);
    } catch (e) {
      console.error(`SEED=${seed}`);
      throw e;
    }
  }
  return conflicts;
};

test('one device: never a conflict, and the server ends up with exactly what the user last saw', () => {
  runs(1, ([d]) => {
    assert.equal(d.stats.conflicts, 0, 'a conflict with itself');
    const here = content(d);
    assert.deepEqual([...here.keys()].sort(), [...d.expected.keys()].sort());
    for (const [id, before] of d.expected) {
      assert.ok((before.slots ? scheduleRules : medicationRules).same(before, here.get(id)), 'an edit was lost');
    }
  });
});

test('two devices: they always agree in the end, and nothing waiting is overwritten unasked', () => {
  const conflicts = runs(2);
  if (!process.env.SEED) assert.ok(conflicts > RUNS / 4, `too few conflicts to prove anything: ${conflicts}`);
});
