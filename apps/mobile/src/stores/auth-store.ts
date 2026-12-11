import type { Session, User } from '@supabase/supabase-js';
import * as Linking from 'expo-linking';
import { create } from 'zustand';

import type { UserProfile } from '@meditrack/types';

import { completeOAuthRedirect } from '../features/auth/auth-service';
import { isEmailUnconfirmed, isRecoveryCallback, type AuthStatus } from '../features/auth/auth-utils';
import { profileService } from '../features/auth/profile-service';
import { getDeviceTimezone } from '../lib/date';
import { logger } from '../lib/logger';
import { getSupabaseClient } from '../lib/supabase';

interface AuthState {
  status: AuthStatus;
  session: Session | null;
  user: User | null;
  profile: UserProfile | null;
  profileLoaded: boolean;
  passwordRecovery: boolean;
  isAnonymous: boolean;
  emailConfirmed: boolean;
}

interface AuthStore extends AuthState {
  init: () => Promise<void>;
  setProfile: (p: UserProfile) => void;
  clearRecovery: () => void;
}

let initialized = false;

async function loadProfile(user: User): Promise<UserProfile | null> {
  try {
    return await profileService.ensureProfile(user, getDeviceTimezone());
  } catch {
    logger.warn('profile_load_failed');
    return null;
  }
}

export const useAuthStore = create<AuthStore>((set, get) => ({
  status: 'loading',
  session: null,
  user: null,
  profile: null,
  profileLoaded: false,
  passwordRecovery: false,
  isAnonymous: false,
  emailConfirmed: false,

  setProfile: (profile) => set({ profile, profileLoaded: true }),
  clearRecovery: () => set({ passwordRecovery: false }),

  init: async () => {
    if (initialized) return;
    initialized = true;
    const client = getSupabaseClient();
    if (!client) {
      set({ status: 'unconfigured' });
      return;
    }

    const applySession = async (session: Session | null, recovery = false) => {
      if (!session) {
        set({
          status: 'unauthenticated',
          session: null,
          user: null,
          profile: null,
          profileLoaded: false,
          passwordRecovery: false,
          isAnonymous: false,
          emailConfirmed: false,
        });
        return;
      }
      const user = session.user;
      set({
        status: 'authenticated',
        session,
        user,
        isAnonymous: Boolean(user.is_anonymous),
        emailConfirmed: !isEmailUnconfirmed(user),
        passwordRecovery: recovery || get().passwordRecovery,
        profileLoaded: false,
      });
      const profile = await loadProfile(user);
      // Ignore stale completions if the user changed meanwhile.
      if (get().user?.id !== user.id) return;
      set({ profile, profileLoaded: profile !== null });
    };

    const { data } = await client.auth.getSession();
    await applySession(data.session);

    client.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        void applySession(session, true);
      } else if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') {
        void applySession(session);
      } else if (event === 'SIGNED_OUT') {
        void applySession(null);
      }
    });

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
      await applySession(refreshed.data.session);
    }

    // Deep links arriving while the app is running (email confirm, recovery, OAuth).
    Linking.addEventListener('url', ({ url }) => {
      if (isAuthLink(url)) void handleAuthLink(url);
    });
  },
}));
