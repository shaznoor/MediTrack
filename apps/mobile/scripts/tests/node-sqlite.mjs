/** This computer's SQLite behind the same driver interface as the phone's. Test files live in their own folder. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function createNodeSqlite() {
  const dir = mkdtempSync(join(tmpdir(), 'meditrack-local-'));
  const state = { opened: 0 };
  return {
    dir,
    state,
    /** Foreign keys start off, as on the phone, so turning them on is tested too. */
    open: async (name) => {
      const db = new DatabaseSync(join(dir, name), { enableForeignKeyConstraints: false });
      state.opened++;
      return {
        exec: async (sql) => db.exec(sql),
        run: async (sql, values) => ({ changes: Number(db.prepare(sql).run(...values).changes) }),
        all: async (sql, values) => db.prepare(sql).all(...values),
        close: async () => {
          db.close();
          state.opened--;
        },
      };
    },
    remove: async (name) =>
      ['', '-wal', '-shm'].forEach((x) => rmSync(join(dir, name) + x, { force: true })),
    cleanUp: () => rmSync(dir, { recursive: true, force: true }),
  };
}
