/**
 * Deleting the account on the server (docs/ACCOUNT_DELETION_EXPORT_PLAN.md §4).
 * Nothing here touches the data on this phone: the auth store removes that, and
 * only once the server has said the account is gone.
 */
import type { User } from '@supabase/supabase-js';

import { getPublicEnv } from '../../lib/env';
import { limitedFetch } from '../../lib/limited-fetch';
import { logger } from '../../lib/logger';
import { notes } from '../../lib/session-storage';
import { createSeparateClient, getSupabaseClient } from '../../lib/supabase';
import { AuthServiceError, toAuthError } from './auth-error';
import { authService } from './auth-service';

/** How someone shows that it's really them. A guest has nothing to show. */
export type Proof = 'none' | 'password' | 'google';

export function proofFor(user: User): Proof {
  if (user.is_anonymous) return 'none';
  const ways = [
    ...(user.identities ?? []).map((i) => i.provider),
    ...((user.app_metadata?.providers as string[] | undefined) ?? []),
  ];
  return ways.includes('google') && !ways.includes('email') ? 'google' : 'password';
}

/** The server waits for the sign-in service itself, twice at most 10 seconds. */
const TIMEOUT = 30_000;
const UNSURE =
  'We couldn’t confirm that your account was deleted, so nothing was removed from this phone. Check your connection and try again.';

/** A new sign-in to exactly this account. Changes nothing on the server or this phone. */
async function prove(user: User, password: string): Promise<string> {
  const how = proofFor(user);
  if (how === 'google') {
    const session = await authService.confirmGoogle(user.id);
    if (session?.user.id !== user.id) throw new AuthServiceError('cancelled', 'Sign-in was cancelled.');
    return session.access_token;
  }
  if (how === 'none') {
    const { data, error } = await getSupabaseClient()!.auth.getSession();
    if (data.session?.user.id !== user.id) {
      if (error) throw toAuthError(error);
      throw new AuthServiceError('unknown', 'This guest account can’t be reached any more.');
    }
    // Also shows whether there is a connection, before anything is asked for.
    if ((await accountExists(data.session.access_token)) === null) {
      throw new AuthServiceError('network', 'Network problem. Check your connection and try again.');
    }
    return data.session.access_token;
  }
  // Apart from the phone's own session, which stays as it is if this goes no further.
  const { auth } = createSeparateClient();
  const { data, error } = await auth.signInWithPassword({ email: user.email ?? '', password });
  if (error) {
    const e = toAuthError(error);
    throw e.kind === 'invalid-credentials' ? new AuthServiceError(e.kind, 'That password isn’t right.') : e;
  }
  if (data.user.id !== user.id) {
    await auth.signOut({ scope: 'local' }).catch(() => undefined);
    throw new AuthServiceError('conflict', 'That sign-in belongs to another account. Nothing was changed.');
  }
  return data.session.access_token;
}

/** Whether a token's account is still there. Null: can't be told. */
export async function accountExists(token: string): Promise<boolean | null> {
  const { error } = await createSeparateClient().auth.getUser(token);
  if (!error) return true;
  return error.code === 'user_not_found' ? false : null;
}

async function ask(token: string): Promise<'deleted' | 'refused' | 'missing' | 'unsure'> {
  const { supabaseUrl, supabaseAnonKey } = getPublicEnv();
  try {
    const res = await limitedFetch({ timeout: TIMEOUT })(`${supabaseUrl}/functions/v1/delete-account`, {
      method: 'POST',
      headers: {
        apikey: supabaseAnonKey,
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ confirm: 'DELETE' }),
    });
    const body = (await res.json().catch(() => null)) as { deleted?: unknown } | null;
    if (res.status === 200 && body?.deleted === true) return 'deleted';
    if (res.status === 404) return 'missing';
    return [400, 401, 403].includes(res.status) ? 'refused' : 'unsure';
  } catch {
    return 'unsure';
  }
}

/** Asked for, but the answer never came. Asking again with the same token settles it. */
let open: { userId: string; token: string } | null = null;

/** Everything that can still be called off: who it is, and that the server can be reached. */
export async function prepareDeletion(user: User, password: string): Promise<string> {
  // After a lost answer the account may be gone, and then no password works any more.
  if (open?.userId === user.id) return open.token;
  return prove(user, password);
}

/** Resolves only if the server says it is done. */
export async function deleteOnServer(userId: string, token: string): Promise<void> {
  await rememberDeletion({ userId, gone: false });
  open = { userId, token };
  let result = await ask(token);
  if (result === 'unsure') result = await ask(token);
  if (result === 'unsure') {
    logger.warn('account_deletion_unsure');
    throw new AuthServiceError('network', UNSURE);
  }
  open = null;
  if (result === 'deleted') {
    // If this can't be written, the first note stays, and the next start asks the server.
    await rememberDeletion({ userId, gone: true }).catch(() => undefined);
    return;
  }
  await rememberDeletion(null).catch(() => undefined);
  logger.warn('account_deletion_refused', { reason: result });
  throw result === 'missing'
    ? new AuthServiceError('unknown', 'Account deletion isn’t available right now. Nothing was changed.')
    : new AuthServiceError('unknown', 'Please confirm that it’s you again. Nothing was changed.');
}

/** So that a deletion cut short is finished at the next start. The account's id, nothing else. */
export interface DeletionNote {
  userId: string;
  /** The server has confirmed it. */
  gone: boolean;
}
const NOTE = 'meditrack.account-deletion';
export const rememberDeletion = (n: DeletionNote | null) => notes.set(NOTE, n && JSON.stringify(n));
export const deletionNote = async () => JSON.parse((await notes.get(NOTE)) ?? 'null') as DeletionNote | null;
