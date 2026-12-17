/**
 * The local database on this computer's SQLite: creating, upgrading, owners,
 * constraints and interrupted work. This is not the phone's SQLite library; the
 * developer check in Settings covers that. Fictional data only.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, beforeEach, describe, test } from 'node:test';

import { loadTs } from './load-ts.mjs';

const { databaseFileName, openLocalDatabase } = loadTs('src/data/local/database.ts');
const { MIGRATIONS } = loadTs('src/data/local/schema.ts');
const { checkLocalDatabase } = loadTs('src/data/local/self-check.ts');

const dir = mkdtempSync(join(tmpdir(), 'meditrack-local-'));
after(() => rmSync(dir, { recursive: true, force: true }));

let opened = 0;
/** Foreign keys start off, as on the phone, so turning them on is tested too. */
const open = async (name) => {
  const db = new DatabaseSync(join(dir, name), { enableForeignKeyConstraints: false });
  opened++;
  return {
    exec: async (sql) => db.exec(sql),
    run: async (sql, values) => ({ changes: Number(db.prepare(sql).run(...values).changes) }),
    all: async (sql, values) => db.prepare(sql).all(...values),
    close: async () => {
      db.close();
      opened--;
    },
  };
};
const remove = async (name) =>
  ['', '-wal', '-shm'].forEach((x) => rmSync(join(dir, name) + x, { force: true }));
const kind = (k) => (e) => e.name === 'LocalDatabaseError' && e.kind === k;

const AT = '2026-01-01T00:00:00.000Z';
const insert = (db, table, row) =>
  db.run(
    `INSERT INTO ${table} (${Object.keys(row).join()}) VALUES (${Object.keys(row).map(() => '?').join()})`,
    ...Object.values(row),
  );
const times = { created_at: AT, updated_at: AT };
let owner;
const medication = (x = {}) => ({ id: randomUUID(), user_id: owner, name: 'Testalin', changed_at: AT, ...times, ...x });
const schedule = (medicationId, x = {}) => ({
  id: randomUUID(),
  medication_id: medicationId,
  user_id: owner,
  frequency_type: 'daily',
  timezone_mode: 'home',
  timezone: 'UTC',
  start_date: '2026-01-01',
  effective_from: AT,
  changed_at: AT,
  ...times,
  ...x,
});
const slot = (scheduleId, time, x = {}) => ({
  id: randomUUID(),
  schedule_id: scheduleId,
  user_id: owner,
  local_time: time,
  effective_from: AT,
  ...times,
  ...x,
});
const outbox = (m, x = {}) => ({
  op_id: randomUUID(),
  owner_id: owner,
  entity_type: 'medication',
  entity_id: m,
  medication_id: m,
  operation: 'CREATE',
  ...times,
  ...x,
});
const sent = { sent_step: 'save', sent_revision: 1, sent_payload: '{}', sent_at: AT, ever_sent: 1 };

beforeEach(() => {
  owner = randomUUID();
});
/** Opens, runs, always closes: a leaked connection would hide problems. */
const using = async (job, options = {}) => {
  const db = await openLocalDatabase({ userId: owner, open, ...options });
  try {
    return await job(db);
  } finally {
    await db.close();
  }
};
const version = (name = databaseFileName(owner)) => {
  const db = new DatabaseSync(join(dir, name));
  const v = db.prepare('PRAGMA user_version').get().user_version;
  db.close();
  return v;
};

test('the checks that also run on the phone', async () => {
  const results = await checkLocalDatabase(open, remove, randomUUID(), randomUUID());
  assert.equal(results.length, 9);
  for (const r of results) assert.ok(r.ok, r.name);
  assert.equal(opened, 0);
});

describe('saving', () => {
  test('a change and its outbox entry are saved together or not at all', () =>
    using(async (db) => {
      const m = medication();
      await db.write(async (w) => {
        await insert(w, 'medications', m);
        await insert(w, 'outbox', outbox(m.id));
      });
      await assert.rejects(
        db.write(async (w) => {
          await w.run("UPDATE medications SET name = 'Changed'");
          await insert(w, 'outbox', outbox(m.id)); // A second entry for the same record.
        }),
      );
      assert.equal((await db.read((r) => r.get('SELECT name FROM medications'))).name, 'Testalin');
    }));

  test('a read waits for the save asked for before it', () =>
    using(async (db) => {
      const saving = db.write(async (w) => {
        await new Promise((done) => setTimeout(done, 20));
        await insert(w, 'medications', medication());
      });
      assert.equal((await db.read((r) => r.all('SELECT 1 FROM medications'))).length, 1);
      await saving;
    }));

  test('a failed job doesn’t stop the next one', () =>
    using(async (db) => {
      const bad = db.write(() => Promise.reject(new Error('stop')));
      const good = db.write((w) => insert(w, 'medications', medication()));
      await assert.rejects(bad, /stop/);
      assert.equal(await good, 1);
    }));

  test('closing finishes what was asked for and refuses the rest', async () => {
    const db = await openLocalDatabase({ userId: owner, open });
    const saving = db.write((w) => insert(w, 'medications', medication()));
    const closing = db.close();
    await assert.rejects(db.read((r) => r.all('SELECT 1')), kind('closed'));
    await assert.rejects(db.write((w) => w.run('DELETE FROM medications')), kind('closed'));
    assert.equal(await saving, 1);
    await Promise.all([closing, db.close()]);
    assert.equal(opened, 0);
  });

  test('the app killed inside a save: nothing of it remains', async () => {
    await using((db) => db.write((w) => insert(w, 'medications', medication())));
    const path = JSON.stringify(join(dir, databaseFileName(owner)));
    const child = spawnSync(process.execPath, [
      '-e',
      `const { DatabaseSync } = require('node:sqlite');
       const db = new DatabaseSync(${path});
       db.exec("BEGIN IMMEDIATE; UPDATE medications SET name = 'Half done'");
       process.stdout.write(db.prepare('SELECT name FROM medications').get().name);
       process.kill(process.pid, 'SIGKILL');`,
    ]);
    assert.equal(child.stdout.toString(), 'Half done'); // It really got that far.
    await using(async (db) => {
      const row = await db.read((r) => r.get('SELECT name FROM medications'));
      assert.equal(row.name, 'Testalin');
    });
  });
});

describe('upgrades', () => {
  const NEXT = [...MIGRATIONS, 'ALTER TABLE medications ADD COLUMN extra TEXT;'];

  test('a new file gets every version and its owner', () =>
    using(async (db) => {
      const meta = await db.read((r) => r.get('SELECT * FROM meta'));
      assert.equal(meta.owner_id, owner);
      assert.equal(meta.initial_sync_at, null); // "Not loaded yet", which is not the same as empty.
    }).then(() => assert.equal(version(), MIGRATIONS.length)));

  test('an upgrade keeps medicines and waiting changes', async () => {
    const m = medication();
    await using((db) =>
      db.write(async (w) => {
        await insert(w, 'medications', m);
        await insert(w, 'outbox', outbox(m.id));
      }),
    );
    await using(
      async (db) => {
        assert.equal((await db.read((r) => r.get('SELECT name, extra FROM medications'))).extra, null);
        assert.equal((await db.read((r) => r.all('SELECT 1 FROM outbox'))).length, 1);
      },
      { migrations: NEXT },
    );
    assert.equal(version(), NEXT.length);
  });

  test('creating is interrupted at each call: the next opening starts clean', async () => {
    for (let stopAt = 1; ; stopAt++) {
      owner = randomUUID();
      let calls = 0;
      const failing = async (name) => {
        const d = await open(name);
        const count = (f) => async (...args) => {
          if (++calls === stopAt) throw new Error('stopped');
          return f(...args);
        };
        return { ...d, exec: count(d.exec), run: count(d.run), all: count(d.all) };
      };
      const finished = await openLocalDatabase({ userId: owner, open: failing }).then(
        (db) => db.close().then(() => true),
        (e) => {
          assert.ok(kind('failed')(e), e);
          return false;
        },
      );
      assert.equal(opened, 0);
      await using((db) => db.write((w) => insert(w, 'medications', medication())));
      if (finished) {
        assert.ok(stopAt > 10); // Every call was covered, not just the first few.
        break;
      }
    }
  });

  test('an upgrade that breaks references is refused', async () => {
    const m = medication();
    await using((db) =>
      db.write(async (w) => {
        await insert(w, 'medications', m);
        await insert(w, 'medication_schedules', schedule(m.id));
      }),
    );
    const breaking = [...MIGRATIONS, 'PRAGMA defer_foreign_keys = ON; DELETE FROM medications;'];
    await assert.rejects(using(() => undefined, { migrations: breaking }), kind('failed'));
    assert.equal(version(), MIGRATIONS.length);
    await using(async (db) => assert.equal((await db.read((r) => r.all('SELECT 1 FROM medications'))).length, 1));
  });

  test('an upgrade stops if references were already broken', async () => {
    await using(() => undefined);
    const raw = new DatabaseSync(join(dir, databaseFileName(owner)), { enableForeignKeyConstraints: false });
    const s = schedule(randomUUID());
    raw
      .prepare(`INSERT INTO medication_schedules (${Object.keys(s).join()}) VALUES (${Object.keys(s).map(() => '?').join()})`)
      .run(...Object.values(s));
    raw.close();
    await assert.rejects(using(() => undefined, { migrations: NEXT }), kind('failed'));
    assert.equal(version(), MIGRATIONS.length);
  });

  test('a file from a newer app is refused and left alone', async () => {
    await using((db) => db.write((w) => insert(w, 'medications', medication())), { migrations: NEXT });
    await assert.rejects(using(() => undefined), kind('newer'));
    await using(async (db) => assert.equal((await db.read((r) => r.all('SELECT 1 FROM medications'))).length, 1), {
      migrations: NEXT,
    });
  });

  test('a damaged or foreign file is reported and kept', async () => {
    const path = join(dir, databaseFileName(owner));
    writeFileSync(path, 'This is not a database. '.repeat(100));
    await assert.rejects(using(() => undefined), kind('damaged'));
    assert.ok(readFileSync(path, 'utf8').startsWith('This is not a database.'));

    owner = randomUUID();
    const foreign = new DatabaseSync(join(dir, databaseFileName(owner)));
    foreign.exec('CREATE TABLE something (x)');
    foreign.close();
    await assert.rejects(using(() => undefined), kind('damaged'));
    assert.equal(opened, 0);
  });

  test('what was being sent is looked into again, with its frozen copy', async () => {
    const m = medication();
    await using((db) =>
      db.write(async (w) => {
        await insert(w, 'medications', m);
        await insert(w, 'outbox', outbox(m.id, { state: 'in_flight', ...sent }));
      }),
    );
    await using(async (db) => {
      const row = await db.read((r) => r.get('SELECT state, sent_payload FROM outbox'));
      assert.deepEqual({ ...row }, { state: 'pending', sent_payload: '{}' });
    });
  });
});

describe('accounts', () => {
  test('another account’s file is refused before anything is changed', async () => {
    await using((db) => db.write((w) => insert(w, 'medications', medication())));
    const mine = owner;
    const name = databaseFileName(mine);
    owner = randomUUID();
    await assert.rejects(
      using(() => undefined, { open: () => open(name), migrations: [...MIGRATIONS, 'DROP TABLE outbox;'] }),
      kind('wrong-owner'),
    );
    assert.equal(version(name), MIGRATIONS.length);
    owner = mine;
    await using(async (db) => assert.equal((await db.read((r) => r.all('SELECT 1 FROM medications'))).length, 1));
  });

  test('two accounts never see each other', async () => {
    await using((db) => db.write((w) => insert(w, 'medications', medication())));
    owner = randomUUID();
    await using(async (db) => assert.equal((await db.read((r) => r.all('SELECT 1 FROM medications'))).length, 0));
  });

  test('an id that isn’t one never becomes a file name', async () => {
    for (const id of ['', '../x', `${randomUUID()}/../x`, randomUUID().toUpperCase(), `${randomUUID()}\n`]) {
      assert.throws(() => databaseFileName(id), kind('invalid-user'));
    }
    assert.ok(!existsSync(join(dir, '..', 'x')));
  });

  test('the owner can’t change, and there is only one', () =>
    using(async (db) => {
      await assert.rejects(db.write((w) => w.run('UPDATE meta SET owner_id = ?', randomUUID())));
      await assert.rejects(db.write((w) => insert(w, 'meta', { id: 2, owner_id: randomUUID(), created_at: AT })));
    }));
});

describe('rules', () => {
  /** Adds a medication and a schedule, then expects every given row to be refused. */
  const refuses = (rows) =>
    using(async (db) => {
      const m = medication();
      const s = schedule(m.id);
      await db.write(async (w) => {
        await insert(w, 'medications', m);
        await insert(w, 'medication_schedules', s);
        await insert(w, 'schedule_slots', slot(s.id, '08:00'));
      });
      for (const [label, table, row] of rows(m, s)) {
        await assert.rejects(db.write((w) => insert(w, table, row)), undefined, label);
      }
    });

  test('medications', () =>
    refuses(() =>
      Object.entries({
        'another owner': { user_id: randomUUID() },
        'blank name': { name: '  ' },
        'long name': { name: 'a'.repeat(121) },
        'zero strength': { dosage_amount: 0 },
        'unknown form': { form: 'potion' },
        'unknown route': { route: 'telepathy' },
        'impossible date': { start_date: '2026-02-30' },
        'end before start': { start_date: '2026-02-02', end_date: '2026-02-01' },
        'upper-case id': { id: randomUUID().toUpperCase() },
        'wrong type': { local_revision: 'many' },
        'a version without its content': { base_version: 1 },
      }).map(([label, x]) => [label, 'medications', medication(x)]),
    ));

  test('schedules', () =>
    refuses((m) => [
      ['second current one', 'medication_schedules', schedule(m.id)],
      ['second, paused', 'medication_schedules', schedule(m.id, { is_active: 0 })],
      ['missing medication', 'medication_schedules', schedule(randomUUID())],
      ...Object.entries({
        'weekly without days': { frequency_type: 'weekly' },
        'daily with days': { days_of_week: '[1]' },
        'interval missing': { frequency_type: 'interval_days' },
        'interval 91': { frequency_type: 'interval_days', interval_days: 91 },
        'end before start': { end_date: '2025-12-31' },
      }).map(([label, x]) => [label, 'medication_schedules', schedule(m.id, { deleted_at: AT, ...x })]),
    ]));

  test('slots', () =>
    refuses((_, s) => [
      ['same time twice', 'schedule_slots', slot(s.id, '08:00')],
      ['24:00', 'schedule_slots', slot(s.id, '24:00')],
      ['with seconds', 'schedule_slots', slot(s.id, '09:00:00')],
      ['missing schedule', 'schedule_slots', slot(randomUUID(), '09:00')],
    ]));

  test('outbox', () =>
    refuses((m) => [
      ['in flight without a frozen copy', 'outbox', outbox(m.id, { state: 'in_flight' })],
      ['half a frozen copy', 'outbox', outbox(m.id, { sent_at: AT })],
      ['free-text error', 'outbox', outbox(m.id, { last_error: 'Testalin failed' })],
    ]));

  test('a new schedule can follow a deleted one, and nothing is removed by cascade', () =>
    using(async (db) => {
      const m = medication();
      await db.write(async (w) => {
        await insert(w, 'medications', m);
        await insert(w, 'medication_schedules', schedule(m.id, { deleted_at: AT }));
        await insert(w, 'medication_schedules', schedule(m.id));
      });
      await assert.rejects(db.write((w) => w.run('DELETE FROM medications')));
    }));
});
