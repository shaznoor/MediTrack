/**
 * Opening, switching, leaving and repairing account data, on this computer's
 * SQLite. Fictional data only.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readFileSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, beforeEach, describe, test } from 'node:test';

import { loadTs } from './load-ts.mjs';
import { createNodeSqlite } from './node-sqlite.mjs';

const { createAccounts } = loadTs('src/data/account/accounts.ts');
const { databaseFileName, openLocalDatabase } = loadTs('src/data/local/database.ts');
const { MIGRATIONS } = loadTs('src/data/local/schema.ts');
const { createLocalRepositories } = loadTs('src/data/local/repositories.ts');
const { applyDownload } = loadTs('src/data/local/apply.ts');
const { readProfile, writeProfile } = loadTs('src/data/local/profile.ts');

const sqlite = createNodeSqlite();
after(sqlite.cleanUp);

const INPUT = {
  name: 'Testalin', genericName: null, dosageAmount: null, dosageUnit: null, form: null, route: null,
  instructions: null, notes: null, startDate: null, endDate: null,
};
const T0 = '2026-01-01T00:00:00+00:00';
const PROFILE = {
  id: '', displayName: 'Sam', avatarUrl: null, homeTimezone: 'Asia/Kolkata', timezoneMode: 'home', locale: 'en',
  showMedNameOnNotifications: true, graceWindowMinutes: 120, appRole: 'user', onboardingCompletedAt: T0,
  version: 3, deletedAt: null, createdAt: T0, updatedAt: T0,
};

let ana, ben, stored, attached, accounts, clock;
const start = (openDriver = sqlite.open) => {
  accounts = createAccounts({
    openDriver,
    remove: sqlite.remove,
    notes: {
      get: async (k) => stored.get(k) ?? null,
      set: async (k, v) => void (v === null ? stored.delete(k) : stored.set(k, v)),
    },
    now: () => new Date(clock),
    attach: ({ userId }) => {
      attached.push(`start ${userId}`);
      return { stop: async () => void attached.push(`stop ${userId}`) };
    },
  });
};
beforeEach(() => {
  [ana, ben] = [randomUUID(), randomUUID()];
  stored = new Map();
  attached = [];
  clock = Date.parse('2026-06-01T00:00:00Z');
  start();
});
afterEach(() => accounts.close());
/** The app ends without a goodbye. */
const restart = async () => {
  await accounts.close();
  attached.length = 0;
  start();
};
const path = (id, generation) => join(sqlite.dir, databaseFileName(id, generation));
const exists = (id, generation) => existsSync(path(id, generation));
const repositories = (a) => createLocalRepositories({ db: a.db, newId: randomUUID });
/** Opens the account, as after its first download, and adds medicines that aren't sent. */
const withChanges = async (id, names = ['Testalin']) => {
  const a = await accounts.open(id);
  await applyDownload(a.db, { user_id: id, server_time: T0, full: true, profile: null, medications: [], schedules: [] }, { at: T0, newId: randomUUID });
  const { medications } = repositories(a);
  for (const name of names) await medications.create(randomUUID(), { ...INPUT, name });
  return a;
};
const list = async () => (await repositories(accounts.current()).medications.list()).map((m) => m.name);
const signOut = async () => undefined;

describe('opening and switching', () => {
  test('each person has their own file; only one is open', async () => {
    await withChanges(ana, ['Of Ana']);
    await withChanges(ben, ['Of Ben']);
    assert.deepEqual(await list(), ['Of Ben']);
    assert.equal(sqlite.state.opened, 1);
    assert.deepEqual(attached, [`start ${ana}`, `stop ${ana}`, `start ${ben}`]);
    await accounts.open(ana);
    assert.deepEqual(await list(), ['Of Ana']);
    assert.equal(await accounts.unsent(), 1);
  });

  test('opening the same one again changes nothing', async () => {
    const a = await accounts.open(ana);
    assert.equal(await accounts.open(ana), a);
    assert.equal(attached.length, 1);
  });

  test('closing ends what runs on it and its requests, and keeps the file', async () => {
    const a = await withChanges(ana);
    await accounts.close();
    assert.equal(a.signal.aborted, true);
    assert.equal(accounts.current(), null);
    assert.equal(await accounts.unsent(), 0);
    assert.ok(exists(ana));
    await assert.rejects(a.db.read((r) => r.all('SELECT 1')), /closed/);
  });

  test('switches asked for at the same moment end with the last', async () => {
    await Promise.all([accounts.open(ana), accounts.open(ben), accounts.open(ana), accounts.open(ben)]);
    assert.equal(accounts.current().userId, ben);
    assert.equal(sqlite.state.opened, 1);
    await accounts.close();
    assert.equal(sqlite.state.opened, 0);
  });
});

describe('signing out', () => {
  test('everything sent: the file is deleted, after the sign-out', async () => {
    await accounts.open(ana);
    let there;
    assert.equal(await accounts.leave('if-synced', async () => void (there = exists(ana))), 'left');
    assert.equal(there, true);
    assert.equal(exists(ana), false);
    assert.equal(stored.size, 0);
  });

  test('changes waiting: nothing happens until the user has decided', async () => {
    await withChanges(ana);
    let called = false;
    assert.equal(await accounts.leave('if-synced', async () => void (called = true)), 'waiting');
    assert.equal(called, false);
    assert.deepEqual(await list(), ['Testalin']);
  });

  test('kept: hidden from the next person, back for the same one', async () => {
    await withChanges(ana, ['Of Ana']);
    assert.equal(await accounts.leave('keep', signOut), 'left');
    assert.equal(await accounts.hasKept(), true);
    await restart();
    await withChanges(ben, []);
    assert.deepEqual(await list(), []);
    assert.equal(await accounts.leave('if-synced', signOut), 'left');
    assert.ok(exists(ana) && !exists(ben));
    await accounts.open(ana);
    assert.deepEqual(await list(), ['Of Ana']);
    assert.equal(await accounts.hasKept(), false);
  });

  test('kept, but there was nothing to keep: deleted', async () => {
    await withChanges(ana, []);
    await accounts.leave('keep', signOut);
    assert.equal(exists(ana), false);
    assert.equal(await accounts.hasKept(), false);
  });

  test('discarded on the user’s word', async () => {
    await withChanges(ana);
    await accounts.leave('discard', signOut);
    assert.equal(exists(ana), false);
  });

  test('signing out fails: still signed in, nothing lost', async () => {
    for (const how of ['keep', 'discard']) {
      const id = randomUUID();
      await withChanges(id);
      await assert.rejects(accounts.leave(how, () => Promise.reject(new Error('no'))), /no/);
      assert.equal(accounts.current().userId, id);
      assert.deepEqual(await list(), ['Testalin']);
      assert.equal(await accounts.hasKept(), false);
    }
  });

  test('without open data, for example on a phone where it couldn’t be opened', async () => {
    let called = false;
    assert.equal(await accounts.leave('if-synced', async () => void (called = true)), 'left');
    assert.ok(called);
  });
});

describe('the stored profile', () => {
  test('comes back as it was; an older one never replaces it', async () => {
    const profile = { ...PROFILE, id: ana };
    const { db } = await accounts.open(ana);
    assert.equal(await readProfile(db), null);
    await db.write((w) => writeProfile(w, profile));
    await db.write((w) => writeProfile(w, { ...profile, version: 2, displayName: 'Old' }));
    assert.deepEqual(await readProfile(db), profile);
    await db.write((w) => writeProfile(w, { ...profile, version: 4, displayName: 'New' }));
    assert.equal((await readProfile(db)).displayName, 'New');
    await assert.rejects(db.write((w) => writeProfile(w, { ...profile, id: ben })));
  });
});

describe('a damaged file', () => {
  /** Overwrites part of the file, as failing storage would. */
  const damage = (id, from, to) => {
    const size = statSync(path(id)).size;
    const start = Math.floor((size * from) / 4096) * 4096;
    const f = openSync(path(id), 'r+');
    writeSync(f, new Uint8Array(Math.floor(size * (to - from))).fill(0x5a), 0, undefined, start);
    closeSync(f);
  };

  test('unreadable from the start: a new file, and the user is told that changes may be lost', async () => {
    await withChanges(ana);
    await restart();
    writeFileSync(path(ana), 'Not a database. '.repeat(1000));
    const a = await accounts.open(ana);
    assert.deepEqual(a.repaired, { rescued: 0, lost: true });
    assert.ok(readFileSync(path(ana), 'utf8').startsWith('Not a database.')); // Kept until they know.
    await restart();
    const again = await accounts.open(ana);
    assert.deepEqual(again.repaired, { rescued: 0, lost: true }); // Still not confirmed.
    await accounts.confirmRepair();
    assert.ok(!exists(ana) && exists(ana, 2));
    await restart();
    assert.equal((await accounts.open(ana)).repaired, null);
  });

  test('damaged in one place: whatever can be read is saved, and it never claims more', async () => {
    let some = 0;
    let complete = 0;
    for (let part = 0.1; part < 0.95; part += 0.08) {
      const id = randomUUID();
      const names = Array.from({ length: 30 }, (_, i) => `Medicine ${i}`);
      const a = await withChanges(id, names);
      const { medications, schedules } = repositories(a);
      for (const m of (await medications.list()).slice(0, 10)) {
        await schedules.save({
          id: randomUUID(), medicationId: m.id, expectedVersion: null, timezone: 'UTC',
          input: { frequencyType: 'daily', intervalDays: null, daysOfWeek: null, timezoneMode: 'home', startDate: '2026-01-01', endDate: null, slots: [{ slotId: null, localTime: '08:00', label: null }] },
          slots: [{ id: randomUUID(), localTime: '08:00', label: null }],
        });
      }
      const before = await accounts.unsent();
      assert.equal(before, 40);
      await restart();
      stored.clear(); // Due for a check.
      damage(id, part, part + 0.04);
      const { repaired, db } = await accounts.open(id);
      if (!repaired) continue; // The damage hit nothing in use.
      const saved = await accounts.unsent();
      assert.equal(repaired.rescued, saved);
      if (saved < before) assert.equal(repaired.lost, true, `${saved} of ${before}`);
      // Never a schedule that has lost its times.
      assert.deepEqual(await db.read((r) => r.all('SELECT id FROM medication_schedules WHERE deleted_at IS NULL AND id NOT IN (SELECT schedule_id FROM schedule_slots)')), []);
      assert.deepEqual(await db.read((r) => r.all('PRAGMA quick_check(1)')).then((x) => x[0].quick_check), 'ok');
      // Not loaded yet: nobody may take the gaps for "no medicines".
      await assert.rejects(repositories(accounts.current()).medications.list(), { kind: 'not-ready' });
      some += saved > 0 && saved < before ? 1 : 0;
      complete += saved === before ? 1 : 0;
      await accounts.close();
    }
    assert.ok(some + complete >= 6, `too little was rescued: ${some}, ${complete}`);
  });

  test('rescued changes are the same ones, with their question or answer still open', async () => {
    const id = randomUUID();
    const a = await accounts.open(ana);
    const row = { id, user_id: ana, name: 'Placebex', generic_name: null, dosage_amount: null, dosage_unit: null, form: null, route: null, instructions: null, color: null, icon: null, notes: null, start_date: null, end_date: null, is_active: true, version: 4, deleted_at: null, created_at: T0, updated_at: T0 };
    const download = (db, m) => applyDownload(db, { user_id: ana, server_time: T0, full: true, profile: null, medications: [m], schedules: [] }, { at: T0, newId: randomUUID });
    await download(a.db, row);
    let { medications } = repositories(a);
    await medications.update(id, (await medications.get(id)).version, { ...INPUT, name: 'Placebex', notes: 'mine' });
    await download(a.db, { ...row, version: 5, notes: 'theirs' }); // A conflict.
    await restart();
    const { rescueWaitingChanges } = loadTs('src/data/local/rescue.ts');
    const { openLocalDatabase } = loadTs('src/data/local/database.ts');
    const db = await openLocalDatabase({ userId: ana, open: sqlite.open, generation: 9 });
    assert.deepEqual(await rescueWaitingChanges(sqlite.open, databaseFileName(ana), db, T0), { rescued: 1, lost: false });
    await download(db, { ...row, version: 5, notes: 'theirs' });
    ({ medications } = createLocalRepositories({ db, newId: randomUUID }));
    assert.equal((await medications.get(id)).notes, 'mine');
    const conflicts = await db.read((r) => r.all('SELECT kind FROM conflicts'));
    assert.deepEqual(conflicts.map((c) => c.kind), ['both_edited']); // Asked again.
    await db.close();
  });

  describe('with recorded doses', () => {
    const { rescueWaitingChanges } = loadTs('src/data/local/rescue.ts');
    const START = Date.parse('2026-05-01T06:00:00Z');
    const DAY = 86_400_000;
    /** One medicine with a schedule since 1 May, and a dose recorded on each of `days` days. None of it is sent. */
    const withDoses = async (id, days) => {
      const a = await withChanges(id, []);
      let moment = START;
      const repos = createLocalRepositories({ db: a.db, newId: randomUUID, zone: () => 'UTC', now: () => new Date(moment) });
      const m = await repos.medications.create(randomUUID(), INPUT);
      const slot = randomUUID();
      const input = { frequencyType: 'daily', intervalDays: null, daysOfWeek: null, timezoneMode: 'home', startDate: '2026-05-01', endDate: null };
      const plan = (time, expectedVersion, scheduleId) =>
        repos.schedules.save({
          id: scheduleId, medicationId: m.id, expectedVersion, timezone: 'UTC',
          input: { ...input, slots: [{ slotId: expectedVersion === null ? null : slot, localTime: time, label: null }] },
          slots: [{ id: slot, localTime: time, label: null }],
        });
      const s = await plan('08:00', null, randomUUID());
      await repos.doses.today();
      for (let day = 0; day < days; day++) {
        moment = START + day * DAY + 4 * 3_600_000;
        const [d] = (await repos.doses.day(new Date(moment).toISOString().slice(0, 10))).doses;
        await repos.doses.answer(d.occurrenceId, null, { status: 'skipped', takenAt: null, note: 'private' });
        if (day === 0) await repos.doses.answer(d.occurrenceId, { status: 'skipped', takenAt: null, note: 'private' }, { status: 'taken', takenAt: new Date(moment).toISOString(), note: null });
      }
      await plan('09:00', s.version, s.id);
      return { ...a, repos, medication: m };
    };
    const read = (db, sql) => db.read((r) => r.all(sql)).then((rows) => rows.map((r) => ({ ...r })));
    const rescueInto = async (id) => {
      await restart();
      const db = await openLocalDatabase({ userId: id, open: sqlite.open, generation: 9 });
      return { db, result: await rescueWaitingChanges(sqlite.open, databaseFileName(id), db, T0) };
    };

    test('every answer in its order, the plans with their times, and the start of tracking', async () => {
      const a = await withDoses(ana, 3);
      const queries = [
        'SELECT * FROM dose_logs ORDER BY occurrence_id',
        'SELECT answer_id, occurrence_id, version, to_status, to_taken_at, reason, keep, note, answered_at FROM dose_status_history ORDER BY row_id',
        'SELECT entity, entity_id, valid_from, zone, content FROM plan_revisions ORDER BY entity, row_id',
        'SELECT tracking_from, tracking_zone FROM meta',
        'SELECT entity_type, entity_id, operation, expected_version, state FROM outbox ORDER BY entity_id',
      ];
      const before = await Promise.all(queries.map((q) => read(a.db, q)));
      assert.deepEqual([before[0].length, before[1].length], [3, 4]);
      assert.ok(before[2].filter((x) => x.entity === 'schedule').length === 2);
      const { db, result } = await rescueInto(ana);
      assert.deepEqual(result, { rescued: 5, lost: false });
      assert.deepEqual(await Promise.all(queries.map((q) => read(db, q))), before);
      await db.close();
    });

    test('a dose whose place in the queue is gone is sent as new: the server compares, nothing is overwritten', async () => {
      const a = await withDoses(ana, 1);
      await a.db.write(async (w) => {
        await w.run('UPDATE dose_logs SET version = 4');
        await w.run("DELETE FROM outbox WHERE entity_type = 'dose'");
      });
      const { db } = await rescueInto(ana);
      assert.deepEqual(await read(db, "SELECT operation, expected_version AS v FROM outbox WHERE entity_type = 'dose'"), [{ operation: 'CREATE', v: null }]);
      await db.close();
    });

    test('confirmed doses aren’t sent again', async () => {
      const a = await withDoses(ana, 1);
      await a.db.write(async (w) => {
        await w.run('UPDATE dose_logs SET version = 2');
        await w.run('UPDATE dose_status_history SET version = row_id');
        await w.run("DELETE FROM outbox WHERE entity_type = 'dose'");
      });
      const { db, result } = await rescueInto(ana);
      assert.deepEqual(result, { rescued: 2, lost: false });
      assert.deepEqual(await read(db, 'SELECT 1 FROM dose_logs'), []);
      await db.close();
    });

    test('a medicine deleted before it was sent comes along, because its doses need it', async () => {
      const a = await withDoses(ana, 2);
      await a.repos.medications.remove(a.medication.id, (await a.repos.medications.get(a.medication.id)).version);
      const { db, result } = await rescueInto(ana);
      assert.equal(result.lost, false);
      const rows = await read(db, 'SELECT entity_type AS t, operation AS op FROM outbox ORDER BY entity_type, entity_id');
      assert.deepEqual(rows, [{ t: 'dose', op: 'CREATE' }, { t: 'dose', op: 'CREATE' }, { t: 'medication', op: 'CREATE' }]);
      await db.close();
    });

    test('a file from before dose tracking has none, and nothing is missing', async () => {
      const old = await openLocalDatabase({ userId: ana, open: sqlite.open, migrations: MIGRATIONS.slice(0, 1) });
      await old.close();
      const { db, result } = await rescueInto(ana);
      assert.deepEqual(result, { rescued: 0, lost: false });
      await db.close();
    });

    test('damaged in one place: it never claims more than it saved', async () => {
      let saved = 0;
      let told = 0;
      for (let part = 0.1; part < 0.95; part += 0.06) {
        const id = randomUUID();
        await withDoses(id, 28);
        const before = await accounts.unsent();
        assert.equal(before, 30);
        await restart();
        stored.clear();
        damage(id, part, part + 0.04);
        const { repaired, db } = await accounts.open(id);
        if (!repaired) continue;
        const now = await accounts.unsent();
        assert.equal(repaired.rescued, now);
        if (now < before) assert.equal(repaired.lost, true, `${now} of ${before}`);
        told += repaired.lost ? 1 : 0;
        saved += now > 0 ? 1 : 0;
        // Each dose came with an answer, and shows the last of them.
        assert.deepEqual(
          await read(db, `SELECT 1 FROM dose_logs l WHERE status IS NOT (SELECT to_status FROM dose_status_history h WHERE h.occurrence_id = l.occurrence_id ORDER BY row_id DESC LIMIT 1)`),
          [],
        );
        await accounts.close();
      }
      assert.ok(saved >= 5 && told >= 2, `too little was tried: ${saved}, ${told}`);
    });
  });

  test('a file of another account is never rescued into this one', async () => {
    const { rescueWaitingChanges } = loadTs('src/data/local/rescue.ts');
    await withChanges(ben, ['Of Ben']);
    await accounts.close();
    const { db } = await accounts.open(ana);
    assert.deepEqual(await rescueWaitingChanges(sqlite.open, databaseFileName(ben), db, T0), { rescued: 0, lost: true });
    assert.equal(await accounts.unsent(), 0);
  });

  test('interrupted repair: the next start does it again', async () => {
    await withChanges(ana);
    await restart();
    writeFileSync(path(ana), 'x'.repeat(5000));
    writeFileSync(path(ana, 2), 'half a file'); // Left over; nothing points to it.
    assert.deepEqual((await accounts.open(ana)).repaired, { rescued: 0, lost: true });
  });

  test('a file from a newer app isn’t damage: refused and untouched', async () => {
    const a = await withChanges(ana);
    await a.db.write((w) => w.run('PRAGMA user_version = 99'));
    await restart();
    await assert.rejects(accounts.open(ana), { kind: 'newer' });
    assert.ok(exists(ana) && !exists(ana, 2));
  });

  test('an upgrade that fails isn’t damage either: nothing is replaced, and the next start does it', async () => {
    const old = await openLocalDatabase({ userId: ana, open: sqlite.open, migrations: MIGRATIONS.slice(0, 1) });
    // Written directly: the app's own code expects the newer file.
    await old.write(async (w) => {
      const id = randomUUID();
      await w.run("UPDATE meta SET initial_sync_at = 'x'");
      await w.run("INSERT INTO medications (id, user_id, name, created_at, updated_at, changed_at) VALUES (?, ?, 'Testalin', ?, ?, ?)", id, ana, T0, T0, T0);
      await w.run(
        `INSERT INTO outbox (op_id, owner_id, entity_type, entity_id, medication_id, operation, created_at, updated_at)
         VALUES (?, ?, 'medication', ?, ?, 'CREATE', ?, ?)`,
        id, ana, id, id, T0, T0,
      );
    });
    await old.close();
    const bytes = readFileSync(path(ana));
    start(async (name) => {
      const driver = await sqlite.open(name);
      return { ...driver, exec: async (sql) => (sql.includes('outbox_2') ? Promise.reject(new Error('disk I/O error')) : driver.exec(sql)) };
    });
    await assert.rejects(accounts.open(ana), { kind: 'failed' });
    assert.ok(exists(ana) && !exists(ana, 2));
    assert.ok(bytes.equals(readFileSync(path(ana))));
    start();
    const a = await accounts.open(ana);
    assert.equal(a.repaired, null);
    assert.equal(await accounts.unsent(), 1);
    assert.deepEqual(await list(), ['Testalin']);
  });

  test('checked as a whole once a week, and at the next start after trouble', async () => {
    const note = () => JSON.parse(stored.get(`meditrack.file.${ana}`)).checkedAt;
    await accounts.open(ana);
    const first = note();
    await restart();
    clock += 86_400_000;
    await accounts.open(ana);
    assert.equal(note(), first);
    await restart();
    clock += 7 * 86_400_000;
    const { db } = await accounts.open(ana);
    assert.notEqual(note(), first);
    await db.read(() => Promise.reject(new Error('database disk image is malformed'))).catch(() => undefined);
    await new Promise((done) => setTimeout(done, 5));
    assert.equal(note(), null);
  });

  test('an account that no longer exists: all its files go, open or not, and nobody else’s', async () => {
    await withChanges(ben);
    await accounts.leave('keep', signOut);
    await withChanges(ana);
    await accounts.forget(ana);
    assert.equal(accounts.current(), null);
    assert.equal(exists(ana), false);
    assert.equal(await accounts.hasKept(), true);
    await accounts.forget(ana); // Again, as after an interruption.
    assert.equal(exists(ben), true);
    await accounts.forget(ben);
    assert.equal(exists(ben), false);
    assert.equal(await accounts.hasKept(), false);
  });

  test('signing out removes every file the account had', async () => {
    await withChanges(ana);
    await restart();
    writeFileSync(path(ana), 'x'.repeat(5000));
    await accounts.open(ana);
    await accounts.leave('discard', signOut);
    assert.deepEqual(readdirSync(sqlite.dir).filter((f) => f.includes(ana)), []);
  });
});
