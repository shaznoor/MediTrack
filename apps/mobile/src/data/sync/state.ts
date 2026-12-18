import { create } from 'zustand';

import type { SyncStatus } from './engine';

/** What the sync engine of the open account last said. */
export const useSyncState = create<{
  status: SyncStatus | null;
  /** The last status while nothing was running, so that a short sync doesn't make messages flicker. */
  settled: SyncStatus | null;
  /** Rises when the server's data changed something on this phone. */
  changes: number;
  /** The account's file was damaged and replaced, and the user hasn't confirmed that yet. */
  repaired: { rescued: number; lost: boolean } | null;
}>(() => ({ status: null, settled: null, changes: 0, repaired: null }));
