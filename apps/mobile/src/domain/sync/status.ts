/** When to try again, and what to tell the user. Pure TypeScript. Design: docs/PHASE_6_GATE2_DESIGN.md §6. */

const FIRST_DELAY = 5_000;
const LONGEST_DELAY = 5 * 60_000;

/**
 * Wait before try number `attempts` + 1. `random` (0 to 1) spreads phones out
 * after an outage, so they don't all return at once.
 */
export function retryDelay(attempts: number, random: number): number {
  const full = Math.min(LONGEST_DELAY, FIRST_DELAY * 2 ** Math.min(Math.max(attempts, 1) - 1, 10));
  return Math.round(full * (0.5 + random / 2));
}

export type SyncState = 'IDLE' | 'SYNCING' | 'SUCCESS' | 'RETRY_PENDING' | 'CONFLICT' | 'FAILED';

export interface SyncFacts {
  running: boolean;
  /** Records with changes the server hasn't confirmed, conflicts and refusals included. */
  waiting: number;
  conflicts: number;
  /** Changes the server refused. */
  failed: number;
  /** Why the last run stopped early; null if it didn't. */
  stopped: 'offline' | 'server' | 'auth' | null;
  /** Whether a sync has ever finished on this phone. */
  everSynced: boolean;
}

const changes = (n: number) => (n === 1 ? '1 change' : `${n} changes`);

/**
 * One line for the top of a list, or null when there is nothing to say. Open
 * questions are shown on their own. "Synced" is never claimed here.
 */
export function syncMessage(
  s: Pick<SyncFacts, 'waiting' | 'conflicts' | 'failed' | 'stopped'>,
  guestSessionEnded: boolean,
): { text: string; needsUser: boolean } | null {
  const quiet = (text: string) => ({ text, needsUser: false });
  if (s.failed > 0) return { text: `${changes(s.failed)} couldn’t be synced`, needsUser: true };
  if (guestSessionEnded) {
    return quiet('This guest account can’t sync any more. Your data stays on this phone.');
  }
  const waiting = s.waiting - s.conflicts - s.failed;
  const rest = waiting > 0 ? ` · ${changes(waiting)} waiting to sync` : '';
  if (s.stopped === 'offline') return quiet(`Offline${rest}`);
  if (s.stopped) return quiet(`Can’t sync right now${rest}`);
  return waiting > 0 ? quiet(`${changes(waiting)} waiting to sync`) : null;
}

/** Worked out from what is stored, so restarting the app can't hide a problem. */
export function syncState(f: SyncFacts): SyncState {
  if (f.running) return 'SYNCING';
  if (f.failed > 0) return 'FAILED';
  if (f.conflicts > 0) return 'CONFLICT';
  if (f.stopped) return 'RETRY_PENDING';
  // Saved on this phone but not sent: never shown as synced.
  return f.waiting > 0 || !f.everSynced ? 'IDLE' : 'SUCCESS';
}
