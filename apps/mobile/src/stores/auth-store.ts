import type { Session, User } from '@supabase/supabase-js';
import * as Linking from 'expo-linking';
import { create } from 'zustand';

import type { UserProfile } from '@meditrack/types';

import { accounts, isUsableOffline, openAccount, rememberProfile } from '../data/account';
import type { LeaveHow } from '../data/account/accounts';
import { completeAuthCallback, endReplacedSession, onArrival, type Arrival } from '../features/auth/auth-callback';
import { authService, AuthServiceError, isUserSigningOut } from '../features/auth/auth-service';
import {
  accountExists,
  deleteOnServer,
  deletionNote,
  prepareDeletion,
  rememberDeletion,
} from '../features/auth/delete-account';
import { AUTH_REDIRECT_PATHS, isEmailUnconfirmed, type AuthStatus } from '../features/auth/auth-utils';
import { profileService } from '../features/auth/profile-service';
import { getDeviceTimezone } from '../lib/date';
import { logger } from '../lib/logger';
import { endedSession, forgetSavedSession, readSavedSession, rememberSessionEnded } from '../lib/session-storage';
import { getSupabaseClient } from '../lib/supabase';

interface AuthState {
  status: AuthStatus;
  session: Session | null;
  user: User | null;
  profile: UserProfile | null;
  profileLoaded: boolean;
  /** The profile couldn't be read, usually because there is no connection. */
  profileFailed: boolean;
  /**
   * The server ended the session, not the user: reminders already set are kept.
   * A guest, who can't sign in again, goes on using the data on this phone and
   * stays 'authenticated' with no session.
   */
  sessionEnded: boolean;
  /** Changes of someone who signed out are kept on this phone for them. */
  hasKeptChanges: boolean;
  passwordRecovery: boolean;
  /** A link signed in to another account. Nothing has changed; the user has to choose. */
  accountChange: { email: string | null } | null;
  /** Why a link couldn't be used, to be shown once. */
  linkProblem: string | null;
  isAnonymous: boolean;
  emailConfirmed: boolean;
}

interface AuthStore extends AuthState {
  init: () => Promise<void>;
  /** Tries again to open the app after a failed start. */
  retry: () => void;
  setProfile: (p: UserProfile) => void;
  clearRecovery: () => void;
  /** The user's choice about `accountChange`. False keeps everything as it is. */
  answerAccountChange: (go: boolean) => Promise<void>;
  /** Signs out on this phone. 'waiting': there are changes to send after all, so nothing was done. */
  signOut: (how: LeaveHow) => Promise<'left' | 'waiting'>;
  /** Deletes the account for good, then everything of it on this phone. If it rejects, all is as before. */
  deleteAccount: (password: string) => Promise<void>;
}

let initialized = false;

const SIGNED_OUT = {
  session: null,
  user: null,
  profile: null,
  profileLoaded: false,
  profileFailed: false,
  passwordRecovery: false,
  isAnonymous: false,
  emailConfirmed: false,
} as const;

export const useAuthStore = create<AuthStore>((set, get) => ({
  status: 'loading',
  ...SIGNED_OUT,
  sessionEnded: false,
  hasKeptChanges: false,
  accountChange: null,
  linkProblem: null,

  setProfile: (profile) => {
    set({ profile, profileLoaded: true, profileFailed: false });
    void rememberProfile(profile);
  },
  clearRecovery: () => set({ passwordRecovery: false }),
  retry: () => undefined, // Replaced by init.
  signOut: async () => 'left', // Replaced by init.
  deleteAccount: async () => undefined, // Replaced by init.
  answerAccountChange: async () => undefined, // Replaced by init.

  init: async () => {
    if (initialized) return;
    initialized = true;
    const client = getSupabaseClient();
    if (!client) {
      set({ status: 'unconfigured' });
      return;
    }

    let loading: { id: string; done: Promise<void> } | null = null;
    /** One at a time per user: a start without a connection can keep one waiting for half a minute. */
    const loadProfile = (user: User): Promise<void> => {
      if (loading?.id === user.id) return loading.done;
      const run = async () => {
        let profile: UserProfile | null = null;
        try {
          profile = await profileService.ensureProfile(user, getDeviceTimezone());
        } catch {
          logger.warn('profile_load_failed');
        }
        if (loading === mine) loading = null;
        // Ignore stale completions if the user changed meanwhile.
        if (get().user?.id !== user.id) return;
        if (profile) get().setProfile(profile);
        else if (!get().profileLoaded) set({ profileFailed: true });
      };
      const mine = { id: user.id, done: Promise.resolve() };
      loading = mine;
      mine.done = run();
      return mine.done;
    };

    const applySession = async (session: Session, recovery = false) => {
      const user = session.user;
      const sameUser = get().user?.id === user.id;
      set({
        // A new token for the same person keeps the profile that is already loaded.
        ...(sameUser ? {} : { profile: null, profileLoaded: false, profileFailed: false }),
        status: 'authenticated',
        sessionEnded: false,
        session,
        user,
        isAnonymous: Boolean(user.is_anonymous),
        emailConfirmed: !isEmailUnconfirmed(user),
        passwordRecovery: recovery || get().passwordRecovery,
      });
      rememberSessionEnded(null).catch(() => logger.warn('session_note_failed'));
      await Promise.all([loadProfile(user), openData(user.id)]);
    };

    /** The account's data on this phone. Its profile lets the app start without waiting for the server. */
    const openData = async (userId: string) => {
      const profile = await openAccount(userId);
      if (profile && get().user?.id === userId && !get().profileLoaded) {
        set({ profile, profileLoaded: true, profileFailed: false });
      }
    };

    const showSignedOut = async (ended: boolean) => {
      const hasKeptChanges = (await accounts?.hasKept().catch(() => false)) ?? false;
      set({ ...SIGNED_OUT, status: 'unauthenticated', sessionEnded: ended, hasKeptChanges });
    };

    /** `ended`: by the server. Noted first, so a restart can't mistake it for the user's choice. */
    const applySignedOut = async (ended: boolean) => {
      const { user, isAnonymous } = get();
      const guestId = ended && isAnonymous && user ? user.id : null;
      await rememberSessionEnded(ended ? { guestId } : null).catch(() =>
        logger.warn('session_note_failed'),
      );
      if (guestId && (await isUsableOffline(guestId))) {
        set({ session: null, sessionEnded: true });
        return;
      }
      // Closed, not deleted: it opens again for the same person only.
      if (ended) await accounts?.close();
      await showSignedOut(ended);
    };

    /** A guest whose session ended, after a restart. */
    const restoreGuest = async (guestId: string): Promise<boolean> => {
      const profile = await openAccount(guestId);
      if (!profile || !(await isUsableOffline(guestId))) {
        await accounts?.close();
        return false;
      }
      set({
        status: 'authenticated',
        session: null,
        user: { id: guestId, is_anonymous: true, app_metadata: {}, user_metadata: {}, aud: '', created_at: '' },
        isAnonymous: true,
        emailConfirmed: true,
        profile,
        profileLoaded: true,
        sessionEnded: true,
      });
      return true;
    };

    /**
     * Opens the app from the session saved on the phone, without waiting for the
     * network. The library reports "no session" when an expired token can't be
     * renewed offline, so its answer alone never means signed out: only an
     * empty store does.
     */
    const restore = async () => {
      try {
        const saved = await readSavedSession();
        if (saved) void applySession(saved);
        else if (get().status === 'loading') {
          const ended = await endedSession();
          const guestId = ended && ended !== '1' ? ended : null;
          if (!(guestId && (await restoreGuest(guestId)))) await showSignedOut(ended !== null);
        }
      } catch {
        // Unknown, so nothing is decided: the splash screen offers to try again.
        logger.warn('session_read_failed');
      }
    };
    set({
      retry: () => {
        const { user } = get();
        void (user ? loadProfile(user) : restore());
      },
      signOut: async (how) => {
        const signOut = () => authService.signOut();
        const result = accounts ? await accounts.leave(how, signOut) : (await signOut(), 'left');
        // The library says nothing if there was no session to end.
        if (result === 'left') await applySignedOut(false);
        return result as 'left' | 'waiting';
      },
      deleteAccount: async (password) => {
        const { user } = get();
        if (!user || deleting) return;
        const token = await prepareDeletion(user, password);
        deleting = true;
        try {
          // Syncing stops first. If the server doesn't delete it, the account opens again.
          const run = async () => {
            await deleteOnServer(user.id, token);
            deletedId = user.id;
            await leaveDeleted();
          };
          await (accounts ? accounts.leave('discard', run) : run());
          await removeDeleted(user.id);
          await applySignedOut(false);
        } finally {
          deleting = false;
        }
      },
    });

    let deleting = false;
    let deletedId: string | null = null;
    /** There is no going back from here, so nothing may stop it. */
    const leaveDeleted = async () => {
      try {
        await authService.signOut();
      } catch {
        await forgetSavedSession().catch(() => logger.warn('session_not_removed'));
      }
    };
    /** The note goes last: until then, the next start does this again. */
    const removeDeleted = async (userId: string) => {
      try {
        await accounts?.forget(userId);
        if ((await readSavedSession())?.user.id !== userId) await rememberDeletion(null);
      } catch {
        logger.warn('account_data_not_removed');
      }
    };
    /** A deletion that was cut short by the app closing, or whose answer was lost. */
    const finishDeletion = async () => {
      try {
        const note = await deletionNote();
        if (!note) return;
        const saved = await readSavedSession();
        const mine = saved?.user.id === note.userId ? saved : null;
        const exists = note.gone ? false : mine ? await accountExists(mine.access_token) : true;
        if (exists === null) return; // Can't be told now; the next start asks again.
        if (exists) return await rememberDeletion(null);
        if (mine) await leaveDeleted();
        await rememberSessionEnded(null);
        await removeDeleted(note.userId);
      } catch {
        logger.warn('deletion_not_finished');
      }
    };
    await finishDeletion();

    client.auth.onAuthStateChange((event, session) => {
      if (session && session.user.id === deletedId) {
        // A renewal that was under way: the library has just saved it again.
        void leaveDeleted();
      } else if (event === 'SIGNED_OUT') {
        void applySignedOut(!isUserSigningOut());
      } else if (
        session &&
        ['PASSWORD_RECOVERY', 'SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED'].includes(event)
      ) {
        void applySession(session, event === 'PASSWORD_RECOVERY');
      }
    });
    /** Marked first, so that the session opens on the new password and nowhere else. */
    const adopt = async (session: Session, recovery: boolean) => {
      const before = get().passwordRecovery;
      if (recovery) set({ passwordRecovery: true });
      try {
        return await authService.adopt(session);
      } catch (e) {
        if (recovery) set({ passwordRecovery: before });
        throw e;
      }
    };

    /** Whoever this phone belongs to now. Throws if that can't be read: unknown isn't nobody. */
    const currentUserId = async () => get().user?.id ?? (await readSavedSession())?.user.id ?? null;

    /** An arrival for someone else, waiting for the user. Kept apart from the state, as it holds tokens. */
    let waiting: { arrival: Arrival; from: string } | null = null;

    onArrival(async (arrival) => {
      let from: string | null;
      try {
        from = await currentUserId();
      } catch {
        await arrival.discard();
        throw new AuthServiceError('unknown', 'Something went wrong. Please try again.');
      }
      if (!from) return adopt(arrival.session, arrival.recovery);
      if (from === arrival.session.user.id) {
        const old = await readSavedSession().catch(() => null);
        const session = await adopt(arrival.session, arrival.recovery);
        // Only now that the new one is in use, and without making the user wait.
        if (old) void endReplacedSession(old);
        return session;
      }
      if (waiting) {
        await arrival.discard();
        return null;
      }
      waiting = { arrival, from };
      set({ accountChange: { email: arrival.session.user.email || null } });
      return null;
    });

    set({
      answerAccountChange: async (go) => {
        const asked = waiting;
        if (!asked) return;
        waiting = null;
        const { arrival, from } = asked;
        try {
          // Someone else by now: the question was about another account.
          if (!go || get().user?.id !== from) {
            await arrival.discard();
            return;
          }
          // Checked before leaving, so a sign-in that no longer works costs nothing.
          const session = await arrival.confirm();
          // Unsent changes stay in the account's own file. A guest agreed to lose theirs.
          await get().signOut(get().isAnonymous ? 'discard' : 'keep');
          await adopt(session, arrival.recovery);
        } catch (e) {
          await arrival.discard();
          set({ linkProblem: e instanceof AuthServiceError ? e.message : 'Couldn’t switch accounts. Please try again.' });
        } finally {
          set({ accountChange: null });
        }
      },
    });

    await restore();

    const handleLink = async (url: string) => {
      try {
        await completeAuthCallback(url);
      } catch (e) {
        // The sign-in page's own answer is reported by the screen that opened it.
        const reported = url.includes(AUTH_REDIRECT_PATHS.callback) || (e as AuthServiceError).kind === 'cancelled';
        if (!reported) {
          set({ linkProblem: e instanceof AuthServiceError ? e.message : 'Something went wrong. Please try again.' });
        }
      }
    };
    // Links arriving while the app is running, then the one that may have started it.
    Linking.addEventListener('url', ({ url }) => void handleLink(url));
    const initialUrl = await Linking.getInitialURL();
    if (initialUrl) await handleLink(initialUrl);
  },
}));
