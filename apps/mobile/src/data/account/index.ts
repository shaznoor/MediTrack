/** The account data on this phone, with the phone's own database, storage and connection. */
import * as Crypto from 'expo-crypto';
import { Platform } from 'react-native';

import type { UserProfile, UUID } from '@meditrack/types';

import { getPublicEnv } from '../../lib/env';
import { logger } from '../../lib/logger';
import { notes } from '../../lib/session-storage';
import { getSupabaseClient } from '../../lib/supabase';
import { LocalDatabaseError } from '../local/database';
import { deleteExpoFile, openExpoDriver } from '../local/expo-driver';
import { readProfile, writeProfile } from '../local/profile';
import { getDeviceTimezone } from '../../lib/date';
import { createLocalRepositories, type LocalRepositories } from '../local/repositories';
import { createSyncEngine, type Connection, type SyncEngine } from '../sync/engine';
import { createServerGateway } from '../sync/gateway';
import { useSyncState } from '../sync/state';
import { createAccounts } from './accounts';

/** What works on the open account. */
export interface OpenData extends LocalRepositories {
  userId: UUID;
  engine: SyncEngine;
}
let data: OpenData | null = null;
export const openData = (): OpenData | null => data;

/** User id and token always come from the same session. */
async function connect(signal: AbortSignal, renew: boolean): Promise<Connection> {
  const client = getSupabaseClient();
  if (!client) return 'offline';
  const { data: answer, error } = renew
    ? await client.auth.refreshSession()
    : await client.auth.getSession();
  const session = answer.session;
  // Only the server can end a session; not reaching it says nothing.
  if (!session) return error?.name === 'AuthRetryableFetchError' ? 'offline' : 'auth';
  const env = getPublicEnv();
  return {
    userId: session.user.id,
    gateway: createServerGateway({
      url: env.supabaseUrl,
      key: env.supabaseAnonKey,
      userId: session.user.id,
      token: session.access_token,
      signal,
    }),
  };
}

/** Null in the web preview, which has no local data and keeps using the server directly. */
export const accounts =
  Platform.OS === 'web'
    ? null
    : createAccounts({
        openDriver: openExpoDriver,
        remove: deleteExpoFile,
        notes,
        report: (event, details) => logger.warn(event, details),
        attach: ({ userId, db, signal, repaired }) => {
          useSyncState.setState({ repaired });
          const engine = createSyncEngine({
            db,
            newId: Crypto.randomUUID,
            connect: (renew) => connect(signal, renew),
            report: (event, details) => logger.warn(event, details),
            onStatus: (status) =>
              useSyncState.setState(status.state === 'SYNCING' ? { status } : { status, settled: status }),
            onChanged: () => useSyncState.setState((s) => ({ changes: s.changes + 1 })),
          });
          data = {
            userId,
            engine,
            ...createLocalRepositories({
              db,
              newId: Crypto.randomUUID,
              zone: getDeviceTimezone,
              onSaved: () => void engine.request(),
              onError: (kind, op) => logger.warn('local_db_error', { kind, op }),
            }),
          };
          return {
            async stop() {
              data = null;
              useSyncState.setState({ status: null, settled: null, repaired: null });
              await engine.stop();
            },
          };
        },
      });

/**
 * Opens the account's data, starts a sync and returns the stored profile. Also
 * called when a new token arrives, which may be what a sync was waiting for.
 * Never fails: the caller goes on without.
 */
export async function openAccount(userId: UUID): Promise<UserProfile | null> {
  if (!accounts) return null;
  try {
    const { db } = await accounts.open(userId);
    void openData()?.engine.request({ now: true });
    return await readProfile(db);
  } catch (e) {
    logger.warn('local_db_unavailable', { kind: e instanceof LocalDatabaseError ? e.kind : 'unknown' });
    return null;
  }
}

/** Remembers the profile for the next start without a connection. */
export async function rememberProfile(profile: UserProfile): Promise<void> {
  if (!accounts) return;
  try {
    // Waits for an opening under way, but never opens: the person may have signed out by now.
    await accounts.settled();
    const account = accounts.current();
    if (account?.userId === profile.id) await account.db.write((w) => writeProfile(w, profile));
  } catch (e) {
    logger.warn('profile_not_stored', { kind: e instanceof LocalDatabaseError ? e.kind : 'unknown' });
  }
}

/** Whether the open data is complete enough to be used without the server. */
export async function isUsableOffline(userId: UUID): Promise<boolean> {
  const account = accounts?.current();
  if (account?.userId !== userId) return false;
  const meta = await account.db
    .read((r) => r.get<{ initial_sync_at: string | null }>('SELECT initial_sync_at FROM meta'))
    .catch(() => null);
  return !!meta?.initial_sync_at;
}
