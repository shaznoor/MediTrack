/**
 * Checks the local database on whatever SQLite it is given: Node's in the
 * automated tests, the phone's from Settings in development builds. Uses a
 * throwaway file and fictional data, never an account's own file.
 */
import type { UUID } from '@meditrack/types';

import { databaseFileName, openLocalDatabase, type OpenDriver, type Writer } from './database';
import { MIGRATIONS } from './schema';

const MED = 'aaaaaaaa-0000-4000-8000-000000000001';
const AT = '2026-01-01T00:00:00.000Z';

const addMedication = (db: Writer, owner: UUID, id: UUID, name: string) =>
  db.run(
    'INSERT INTO medications (id, user_id, name, created_at, updated_at, changed_at) VALUES (?, ?, ?, ?, ?, ?)',
    id, owner, name, AT, AT, AT,
  );
const refused = (work: Promise<unknown>) => work.then(() => false, () => true);

/** Returns the name of every check and whether it passed. `owner` and `other` must be unused ids. */
export async function checkLocalDatabase(
  open: OpenDriver,
  remove: (fileName: string) => Promise<void>,
  owner: UUID,
  other: UUID,
): Promise<{ name: string; ok: boolean }[]> {
  const results: { name: string; ok: boolean }[] = [];
  const check = (name: string, ok: boolean) => void results.push({ name, ok });
  const file = databaseFileName(owner);
  let db = await openLocalDatabase({ userId: owner, open });
  const nameOf = () =>
    db.read(async (r) => (await r.get<{ name: string }>('SELECT name FROM medications WHERE id = ?', MED))?.name);
  try {
    await db.write((w) => addMedication(w, owner, MED, 'Testalin'));
    check('a save can be read back', (await nameOf()) === 'Testalin');

    const undone = await refused(
      db.write(async (w) => {
        await w.run("UPDATE medications SET name = 'Half done' WHERE id = ?", MED);
        throw new Error('stop');
      }),
    );
    check('a failed save is undone', undone && (await nameOf()) === 'Testalin');

    check(
      'foreign keys are enforced',
      await refused(
        db.write((w) =>
          w.run(
            `INSERT INTO schedule_slots (id, schedule_id, user_id, local_time, effective_from, created_at, updated_at)
             VALUES ('cccccccc-0000-4000-8000-000000000001', 'missing', ?, '08:00', ?, ?, ?)`,
            owner, AT, AT, AT,
          ),
        ),
      ),
    );
    check('another account’s row is refused', await refused(db.write((w) => addMedication(w, other, other, 'X'))));

    // Started together; each reads, waits and writes. Any overlap would lose a step.
    await db.write((w) => w.run('UPDATE medications SET local_revision = 1 WHERE id = ?', MED));
    const step = () =>
      db.write(async (w) => {
        const row = await w.get<{ n: number }>('SELECT local_revision AS n FROM medications WHERE id = ?', MED);
        await new Promise((done) => setTimeout(done, 2));
        await w.run('UPDATE medications SET local_revision = ? WHERE id = ?', row!.n + 1, MED);
      });
    await Promise.all(Array.from({ length: 10 }, step));
    const revision = await db.read((r) => r.get<{ n: number }>('SELECT local_revision AS n FROM medications WHERE id = ?', MED));
    check('ten saves at once stay separate', revision?.n === 11);

    let late: Writer | null = null;
    await db.write(async (w) => void (late = w));
    check('a finished save can’t be added to', await refused((late as Writer | null)!.run('DELETE FROM medications')));

    await db.close();
    db = await openLocalDatabase({ userId: owner, open });
    check('data is there after reopening', (await nameOf()) === 'Testalin');
    check(
      'foreign keys are still enforced after reopening',
      await refused(db.write((w) => w.run("INSERT INTO conflicts SELECT 'medication', 'x', ?, 'missing', 'both_edited', NULL, '{}', '{}', 1, ?, ?", owner, AT, AT))),
    );

    await db.close();
    const broken = [...MIGRATIONS, 'ALTER TABLE medications ADD COLUMN extra TEXT; SELECT no_such_function();'];
    const stopped = await refused(openLocalDatabase({ userId: owner, open, migrations: broken }));
    const good = [...MIGRATIONS, 'ALTER TABLE medications ADD COLUMN extra TEXT;'];
    db = await openLocalDatabase({ userId: owner, open, migrations: good });
    check('a failed upgrade is undone and can be repeated', stopped && (await nameOf()) === 'Testalin');
  } finally {
    await db.close();
    await remove(file);
  }
  return results;
}
