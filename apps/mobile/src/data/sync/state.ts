import { create } from 'zustand';

import type { SyncStatus } from './engine';

/** What the sync engine of the open account last said. */
export const useSyncState = create<{
  status: SyncStatus | null;
  /** Rises when the server's data changed something on this phone. */
  changes: number;
}>(() => ({ status: null, changes: 0 }));
