/**
 * The local database on this computer's SQLite: creating, upgrading, owners,
 * constraints and interrupted work. This is not the phone's SQLite library; the
 * developer check in Settings covers that. Fictional data only.
 */
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, beforeEach, describe, test } from 'node:test';

import { loadTs } from './load-ts.mjs';
import { createNodeSqlite } from './node-sqlite.mjs';

const { databaseFileName, openLocalDatabase } = loadTs('src/data/local/database.ts');
const { MIGRATIONS } = loadTs('src/data/local/schema.ts');
const { checkLocalDatabase } = loadTs('src/data/local/self-check.ts');

const { dir, state, open, remove, cleanUp } = createNodeSqlite();
after(cleanUp);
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
  assert.equal(state.opened, 0);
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
    assert.equal(state.opened, 0);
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
      assert.equal(state.opened, 0);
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
    assert.equal(state.opened, 0);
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

describe('upgrade to version 2: plan history and doses', () => {
  const OLD = MIGRATIONS.slice(0, 1);
  const V2 = MIGRATIONS[1];
  /** The upgrade's own statements, to stop after each of them. */
  const statements = V2.split(/(?<=;)[^\S\n]*(?:--[^\n]*)?\n/).filter((s) => /;\s*$/.test(s));
  const raw = (query) => {
    const db = new DatabaseSync(join(dir, databaseFileName(owner)));
    try {
      return db.prepare(query).all().map((r) => ({ ...r }));
    } finally {
      db.close();
    }
  };
  const TABLES = ['meta', 'medications', 'medication_schedules', 'schedule_slots', 'outbox', 'conflicts'];
  const everything = () => JSON.stringify(TABLES.map((t) => raw(`SELECT * FROM ${t} ORDER BY 1, 2`)));

  /** A version 1 file with everything that can be waiting. Returns the medications' ids. */
  const makeOld = async () => {
    const ids = {};
    await using(
      (db) =>
        db.write(async (w) => {
          for (const [what, x] of Object.entries({
            fresh: {},
            sent: { state: 'in_flight', ...sent, sent_payload: '{"name":"Testalin"}', expected_version: 3, operation: 'UPDATE' },
            asked: { state: 'conflict', last_error: 'conflict', ever_sent: 1 },
            refused: { state: 'failed', last_error: 'invalid', attempts: 2, next_attempt_at: AT },
          })) {
            const m = medication({ name: what });
            ids[what] = m.id;
            await insert(w, 'medications', m);
            await insert(w, 'outbox', outbox(m.id, x));
          }
          const s = schedule(ids.fresh);
          await insert(w, 'medication_schedules', s);
          await insert(w, 'schedule_slots', slot(s.id, '08:00'));
          await insert(w, 'outbox', outbox(ids.fresh, { entity_type: 'schedule', entity_id: s.id }));
          await insert(w, 'conflicts', {
            entity_type: 'medication', entity_id: ids.asked, owner_id: owner, medication_id: ids.asked, kind: 'both_edited',
            base_json: '{"a":1}', local_json: '{"b":2}', server_json: '{"c":3}', server_version: 4, detected_at: AT, updated_at: AT,
          });
        }),
      { migrations: OLD },
    );
    return ids;
  };

  test('nothing that waits is lost or changed, column by column', async () => {
    const ids = await makeOld();
    // Opening version 1 again puts the unanswered request back, as every start does.
    const before = raw('SELECT * FROM outbox ORDER BY op_id').map((r) => ({ ...r, state: r.state === 'in_flight' ? 'pending' : r.state, sent_plans: null }));
    const asked = raw('SELECT * FROM conflicts');
    assert.equal(before.length, 5);
    await using(async (db) => {
      const all = async (q) => (await db.read((r) => r.all(q))).map((r) => ({ ...r }));
      assert.deepEqual(await all('SELECT * FROM outbox ORDER BY op_id'), before);
      assert.deepEqual(await all('SELECT * FROM conflicts'), asked);
      const [unanswered] = await all(`SELECT * FROM outbox WHERE entity_id = '${ids.sent}'`);
      assert.deepEqual([unanswered.state, unanswered.sent_payload, unanswered.sent_revision], ['pending', '{"name":"Testalin"}', 1]);
      assert.deepEqual(await all('PRAGMA foreign_keys'), [{ foreign_keys: 1 }]);
      assert.deepEqual(await all('PRAGMA foreign_key_check'), []);
      assert.equal((await all('SELECT owner_id FROM meta'))[0].owner_id, owner);
      assert.deepEqual(await all('SELECT dose_position, doses_loaded_at, tracking_from FROM meta'), [
        { dose_position: 0, doses_loaded_at: null, tracking_from: null },
      ]);
    });
    assert.equal(version(), 2);
  });

  test('stopped after each statement: the file is as it was, and the next start upgrades it', async () => {
    assert.ok(statements.length > 25, String(statements.length));
    await makeOld();
    const before = everything();
    for (let i = 1; i <= statements.length; i++) {
      const broken = `${statements.slice(0, i).join('\n')}\nSELECT no_such_function();`;
      await assert.rejects(using(() => undefined, { migrations: [...OLD, broken] }), kind('failed'));
      assert.equal(version(), 1);
      assert.equal(everything(), before, `after statement ${i}`);
    }
    await using(async (db) => assert.equal((await db.read((r) => r.all('SELECT 1 FROM outbox'))).length, 5));
  });

  test('the app killed during the upgrade', async () => {
    await makeOld();
    const before = everything();
    for (const i of [1, 8, 16, 22, 27, statements.length]) {
      const child = spawnSync(process.execPath, [
        '-e',
        `const { DatabaseSync } = require('node:sqlite');
         const db = new DatabaseSync(process.argv[1]);
         db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA cache_size = 1; BEGIN IMMEDIATE');
         db.exec(Buffer.from(process.argv[2], 'base64').toString());
         process.stdout.write('ready');
         process.kill(process.pid, 'SIGKILL');`,
        join(dir, databaseFileName(owner)),
        Buffer.from(statements.slice(0, i).join('\n')).toString('base64'),
      ]);
      assert.equal(child.stdout.toString(), 'ready'); // It really got that far.
      assert.equal(version(), 1);
      assert.equal(everything(), before, `killed after statement ${i}`);
    }
    await using(async (db) => assert.equal((await db.read((r) => r.all('SELECT 1 FROM conflicts'))).length, 1));
  });

  test('a waiting change left behind would stop it', async () => {
    await makeOld();
    const before = everything();
    for (const table of ['outbox', 'conflicts']) {
      const lossy = V2.replace(`FROM ${table};\n`, `FROM ${table} WHERE entity_id IS NULL;\n`);
      assert.notEqual(lossy, V2);
      await assert.rejects(using(() => undefined, { migrations: [...OLD, lossy] }), kind('failed'));
      assert.equal(everything(), before);
    }
  });

  test('an app without it refuses the newer file and leaves every byte alone', async () => {
    await makeOld();
    await using(() => undefined);
    const bytes = () => readFileSync(join(dir, databaseFileName(owner)));
    const before = bytes();
    await assert.rejects(using(() => undefined, { migrations: OLD }), kind('newer'));
    assert.ok(before.equals(bytes()));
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

  const dose = (x = {}) => ({
    occurrence_id: randomUUID(), user_id: owner, medication_id: randomUUID(), schedule_slot_id: randomUUID(), scheduled_local_date: '2026-01-10',
    scheduled_local_time: '08:00', timezone: 'UTC', scheduled_at: AT, medication_name: 'Testalin', status: 'taken', taken_at: AT, answered_at: AT, ...x,
  });

  test('doses', () =>
    refuses((m) => [
      ...Object.entries({
        'another owner': { user_id: randomUUID() },
        'a missed dose': { status: 'missed', taken_at: null },
        'taken without a time': { taken_at: null },
        'skipped with a time': { status: 'skipped' },
        'impossible date': { scheduled_local_date: '2026-02-30' },
        'time with seconds': { scheduled_local_time: '08:00:00' },
        'long note': { note: 'x'.repeat(501) },
        'version 0': { version: 0 },
      }).map(([label, x]) => [label, 'dose_logs', dose(x)]),
      ['history without its dose', 'dose_status_history', { answer_id: randomUUID(), occurrence_id: randomUUID(), to_status: 'taken', reason: 'answer', answered_at: AT, made_here: 1 }],
      ['a medication entry without a medication', 'outbox', outbox(null, { entity_id: m.id })],
      ['a dose entry with one', 'outbox', outbox(m.id, { entity_type: 'dose', entity_id: randomUUID() })],
    ]));

  test('a dose needs no medication, and its history one row per version and answer', () =>
    using(async (db) => {
      const d = dose();
      const row = (x) => ({ answer_id: randomUUID(), occurrence_id: d.occurrence_id, to_status: 'taken', reason: 'answer', answered_at: AT, made_here: 1, ...x });
      const one = row({ version: 1 });
      await db.write(async (w) => {
        await insert(w, 'dose_logs', d);
        await insert(w, 'dose_status_history', one);
        await insert(w, 'dose_status_history', row({ version: null })); // Any number may wait.
        await insert(w, 'dose_status_history', row({ version: null }));
        await insert(w, 'outbox', outbox(null, { entity_type: 'dose', entity_id: d.occurrence_id }));
      });
      await assert.rejects(db.write((w) => insert(w, 'dose_logs', dose({ occurrence_id: d.occurrence_id }))));
      await assert.rejects(db.write((w) => insert(w, 'dose_status_history', row({ version: 1 }))));
      await assert.rejects(db.write((w) => insert(w, 'dose_status_history', { ...one, version: 2 })));
    }));

  test('a plan from the server is stored once; any number can wait here', () =>
    using(async (db) => {
      const plan = (x) => ({ user_id: owner, entity: 'medication', entity_id: 'm', medication_id: 'm', valid_from: AT, zone: 'UTC', content: '{}', ...x });
      await db.write(async (w) => {
        for (const x of [{ version: 1 }, { version: 2, part: 1 }, { version: 2 }, {}, {}]) await insert(w, 'plan_revisions', plan(x));
      });
      await assert.rejects(db.write((w) => insert(w, 'plan_revisions', plan({ version: 2, part: 1 }))));
      await assert.rejects(db.write((w) => insert(w, 'plan_revisions', plan({ content: 'not json' }))));
    }));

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
