/**
 * Links that come back from an email or a sign-in page.
 *
 * Any app or web page can open a `meditrack://` link, so nothing in one is
 * trusted. A link only ever carries a one-time code. It is worth something
 * together with the secret (PKCE verifier) this phone made and kept when the
 * user started that action, and with nothing else. The code is exchanged apart
 * from the signed-in session, so finding out whose account it is changes
 * nothing; the auth store then decides (docs/SECURITY.md §2.1).
 */
import type { Session } from '@supabase/supabase-js';
import * as AuthSession from 'expo-auth-session';

import { getPublicEnv } from '../../lib/env';
import { logger } from '../../lib/logger';
import { notes, sessionKey } from '../../lib/session-storage';
import { createSeparateClient, getSupabaseClient } from '../../lib/supabase';
import { hasSecurePkce } from '../../lib/web-crypto';
import { AuthServiceError } from './auth-error';
import { AUTH_REDIRECT_PATHS, callbackErrorKind, readAuthCallback, type AuthPath } from './auth-utils';

/** What the user started, and the secret that completes it. One of each kind: the newest counts. */
interface StartedFlow {
  verifier: string;
  at: number;
  /** Set when a sign-in method is being added to this account: only it may come back. */
  linkTo: string | null;
}

/** Longer than an email link lives; an abandoned one doesn't stay usable. */
const FLOW_LIFETIME = 24 * 3_600_000;
const PATHS = Object.values(AUTH_REDIRECT_PATHS);
const flowKey = (path: AuthPath) => `meditrack.auth-flow.${path}`;
/** The last code that was used. Android hands an app its old link again; that is not worth a message. */
const USED_KEY = 'meditrack.auth-link-used';

export const makeRedirectUri = (path: AuthPath): string => AuthSession.makeRedirectUri({ path });

const TROUBLE = {
  unusable:
    'That link can’t be used here. It may be old, or was asked for on another phone. If you were confirming your email, try signing in; otherwise ask for a new link.',
  otherAccount: 'That sign-in method belongs to another account. Nothing was changed.',
};
const unusable = (reason: string) => {
  // Fixed words only: never the link or anything in it.
  logger.warn('auth_link_refused', { reason });
  return new AuthServiceError('link', TROUBLE.unusable);
};

/** Before asking the server for a link. Refuses rather than using a weaker method. */
export function requireSecurePkce(): void {
  if (!hasSecurePkce()) {
    logger.warn('auth_pkce_unavailable');
    throw new AuthServiceError('unknown', 'Secure sign-in isn’t available on this device.');
  }
}

/** After the library has started a flow: keeps its secret under the path the answer will come to. */
export async function rememberFlow(path: AuthPath, linkTo: string | null = null): Promise<void> {
  const stored = await notes.get(`${sessionKey(getPublicEnv().supabaseUrl)}-code-verifier`);
  if (!stored) throw new AuthServiceError('unknown', 'Could not start sign-in. Please try again.');
  const flow: StartedFlow = { verifier: stored, at: Date.now(), linkTo };
  await notes.set(flowKey(path), JSON.stringify(flow));
}

/** When the user signs out: what they had started must not sign anyone in later. */
export const forgetFlows = async (): Promise<void> => {
  for (const path of PATHS) await notes.set(flowKey(path), null);
};

async function startedFlow(path: AuthPath): Promise<StartedFlow | null> {
  try {
    const flow = JSON.parse((await notes.get(flowKey(path))) ?? 'null') as StartedFlow | null;
    const age = Date.now() - (flow?.at ?? 0);
    return flow?.verifier && age >= 0 && age < FLOW_LIFETIME ? flow : null;
  } catch {
    return null;
  }
}

/** A sign-in that succeeded but isn't the phone's session (yet). */
export interface Arrival {
  session: Session;
  recovery: boolean;
  /** A fresh copy, after checking with the server that it still works. */
  confirm(): Promise<Session>;
  /** Not wanted: ends it on the server too. Never fails. */
  discard(): Promise<void>;
}

async function exchange(path: AuthPath, code: string): Promise<Arrival | null> {
  if ((await notes.get(USED_KEY)) === code) return null;
  const flow = await startedFlow(path);
  if (!flow) throw unusable('not_started');

  const client = createSeparateClient(flow.verifier);
  const { data, error } = await client.auth.exchangeCodeForSession(code);
  if (error) {
    // The secret stays: a made-up code must not spoil the real link that is still to come.
    if (error.name === 'AuthRetryableFetchError') {
      throw new AuthServiceError('network', 'Network problem. Check your connection and open the link again.');
    }
    throw unusable('not_accepted');
  }
  await notes.set(USED_KEY, code);
  await notes.set(flowKey(path), null);

  const { session } = data;
  const arrival: Arrival = {
    session,
    recovery: path === AUTH_REDIRECT_PATHS.resetPassword,
    async confirm() {
      const { error: gone } = await client.auth.getUser();
      const { data: latest } = await client.auth.getSession();
      if (gone || !latest.session) {
        throw new AuthServiceError('link', 'Couldn’t switch accounts, so nothing was changed. Please try again.');
      }
      return latest.session;
    },
    async discard() {
      const { data: latest } = await client.auth.getSession();
      await client.auth.admin
        .signOut(latest.session?.access_token ?? session.access_token, 'local')
        .catch(() => undefined);
    },
  };
  if (flow.linkTo && flow.linkTo !== session.user.id) {
    logger.warn('auth_link_refused', { reason: 'other_account' });
    await arrival.discard();
    throw new AuthServiceError('conflict', TROUBLE.otherAccount);
  }
  return arrival;
}

/**
 * Ends a session this phone no longer uses, after a new one of the same account
 * took its place. Otherwise it would stay open on the server. Never fails;
 * without a connection it stays, though its tokens are no longer on the phone.
 */
export async function endReplacedSession(old: Session): Promise<void> {
  try {
    const { auth } = createSeparateClient();
    // Renews it first if it has expired: the server ends only a session that is proven.
    const { error } = await auth.setSession(old);
    if (!error) await auth.signOut({ scope: 'local' });
  } catch {
    logger.warn('old_session_not_ended');
  }
}

/** Decides what an arrival means for whoever is signed in. Set once, by the auth store. */
type Receive = (arrival: Arrival) => Promise<Session | null>;
let receive: Receive | null = null;
export const onArrival = (f: Receive) => {
  receive = f;
};

let last: { url: string; done: Promise<Session | null> } | null = null;

/**
 * Handles one link. Null: it isn't ours, was used already, or the user has to
 * choose first. Rejects with a message for the user. On Android the same link
 * arrives twice, through the app and through the sign-in page's own result;
 * both get the one answer.
 */
export function completeAuthCallback(url: string): Promise<Session | null> {
  if (last?.url === url) return last.done;
  const run = async () => {
    const link = readAuthCallback(url, (path) => makeRedirectUri(path));
    switch (link.is) {
      case 'other':
        return null;
      case 'refused':
        throw unusable(link.reason);
      case 'failed': {
        // Only worth a word if something was started; anyone can send an "error".
        if (!(await startedFlow(link.path))) throw unusable('not_started');
        const kind = callbackErrorKind(link.code);
        logger.warn('auth_link_failed', { kind });
        if (kind === 'conflict') throw new AuthServiceError('conflict', TROUBLE.otherAccount);
        if (kind === 'cancelled') throw new AuthServiceError('cancelled', 'Sign-in was cancelled.');
        throw new AuthServiceError('link', TROUBLE.unusable);
      }
    }
    if (!getSupabaseClient() || !receive) {
      throw new AuthServiceError('not-configured', 'Backend is not configured for this build.');
    }
    const arrival = await exchange(link.path, link.code);
    return arrival && receive(arrival);
  };
  const done = run();
  last = { url, done };
  // Without an answer from the server, the same link may be tried again.
  done.catch((e: unknown) => {
    if (e instanceof AuthServiceError && e.kind === 'network' && last?.done === done) last = null;
  });
  return done;
}
