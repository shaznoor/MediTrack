import type { Session, User } from '@supabase/supabase-js';
import * as Linking from 'expo-linking';
import { create } from 'zustand';

import type { UserProfile } from '@meditrack/types';

import { accounts, isUsableOffline, openAccount, rememberProfile } from '../data/account';
import type { LeaveHow } from '../data/account/accounts';
import { authService, completeOAuthRedirect, isUserSigningOut } from '../features/auth/auth-service';
import { isEmailUnconfirmed, isRecoveryCallback, type AuthStatus } from '../features/auth/auth-utils';
import { profileService } from '../features/auth/profile-service';
import { getDeviceTimezone } from '../lib/date';
import { logger } from '../lib/logger';
import { endedSession, readSavedSession, rememberSessionEnded } from '../lib/session-storage';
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
  isAnonymous: boolean;
  emailConfirmed: boolean;
}

interface AuthStore extends AuthState {
  init: () => Promise<void>;
  /** Tries again to open the app after a failed start. */
  retry: () => void;
  setProfile: (p: UserProfile) => void;
  clearRecovery: () => void;
  /** Signs out on this phone. 'waiting': there are changes to send after all, so nothing was done. */
  signOut: (how: LeaveHow) => Promise<'left' | 'waiting'>;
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

  setProfile: (profile) => {
    set({ profile, profileLoaded: true, profileFailed: false });
    void rememberProfile(profile);
  },
  clearRecovery: () => set({ passwordRecovery: false }),
  retry: () => undefined, // Replaced by init.
  signOut: async () => 'left', // Replaced by init.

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
    });

    client.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        void applySignedOut(!isUserSigningOut());
      } else if (
        session &&
        ['PASSWORD_RECOVERY', 'SIGNED_IN', 'TOKEN_REFRESHED', 'USER_UPDATED'].includes(event)
      ) {
        void applySession(session, event === 'PASSWORD_RECOVERY');
      }
    });
    await restore();

    const isAuthLink = (url: string) => url.includes('code=') || url.includes('access_token=');

    /**
     * Completes an auth redirect. Implicit-flow recovery links arrive as
     * tokens + `type=recovery`; `setSession` then emits SIGNED_IN (not
     * PASSWORD_RECOVERY), so flag recovery BEFORE the session lands —
     * applySession preserves the flag and the gate forces reset-password.
     */
    const handleAuthLink = async (url: string) => {
      const recovery = isRecoveryCallback(url);
      const previous = get().passwordRecovery;
      if (recovery) set({ passwordRecovery: true });
      try {
        await completeOAuthRedirect(url);
      } catch {
        if (recovery) set({ passwordRecovery: previous });
        logger.warn('auth_link_failed');
      }
    };

    // Cold-start deep link (app opened from email/OAuth redirect).
    const initialUrl = await Linking.getInitialURL();
    if (initialUrl && isAuthLink(initialUrl)) {
      await handleAuthLink(initialUrl);
      const refreshed = await client.auth.getSession();
      if (refreshed.data.session) await applySession(refreshed.data.session);
    }

    // Deep links arriving while the app is running (email confirm, recovery, OAuth).
    Linking.addEventListener('url', ({ url }) => {
      if (isAuthLink(url)) void handleAuthLink(url);
    });
  },
}));
