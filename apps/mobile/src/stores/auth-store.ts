import type { Session, User } from '@supabase/supabase-js';
import * as Linking from 'expo-linking';
import { create } from 'zustand';

import type { UserProfile } from '@meditrack/types';

import { completeOAuthRedirect, isUserSigningOut } from '../features/auth/auth-service';
import { isEmailUnconfirmed, isRecoveryCallback, type AuthStatus } from '../features/auth/auth-utils';
import { profileService } from '../features/auth/profile-service';
import { getDeviceTimezone } from '../lib/date';
import { logger } from '../lib/logger';
import { readSavedSession, rememberSessionEnded, wasSessionEnded } from '../lib/session-storage';
import { getSupabaseClient } from '../lib/supabase';

interface AuthState {
  status: AuthStatus;
  session: Session | null;
  user: User | null;
  profile: UserProfile | null;
  profileLoaded: boolean;
  /** The profile couldn't be read, usually because there is no connection. */
  profileFailed: boolean;
  /** Signed out by the server, not by the user: reminders already set are kept. */
  sessionEnded: boolean;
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

  setProfile: (profile) => set({ profile, profileLoaded: true, profileFailed: false }),
  clearRecovery: () => set({ passwordRecovery: false }),
  retry: () => undefined, // Replaced by init.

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
      rememberSessionEnded(false).catch(() => logger.warn('session_note_failed'));
      await loadProfile(user);
    };

    /** `ended`: by the server. Noted first, so a restart can't mistake it for the user's choice. */
    const applySignedOut = async (ended: boolean) => {
      await rememberSessionEnded(ended).catch(() => logger.warn('session_note_failed'));
      set({ ...SIGNED_OUT, status: 'unauthenticated', sessionEnded: ended });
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
          set({ ...SIGNED_OUT, status: 'unauthenticated', sessionEnded: await wasSessionEnded() });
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
