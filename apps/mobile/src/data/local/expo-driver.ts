import * as SQLite from 'expo-sqlite';

import type { OpenDriver } from './database';

/**
 * The phone's SQLite. `useNewConnection` gives a connection that nothing else
 * in the app can be handed; the library's own transaction helpers are not used
 * (docs/PHASE_6_GATE2_DESIGN.md §4.2).
 */
export const openExpoDriver: OpenDriver = async (fileName) => {
  const db = await SQLite.openDatabaseAsync(fileName, { useNewConnection: true });
  return {
    exec: (sql) => db.execAsync(sql),
    run: async (sql, values) => ({ changes: (await db.runAsync(sql, values)).changes }),
    all: (sql, values) => db.getAllAsync(sql, values),
    close: () => db.closeAsync(),
  };
};

/** Only for throwaway files of the developer check. */
export const deleteExpoFile = (fileName: string) => SQLite.deleteDatabaseAsync(fileName);
