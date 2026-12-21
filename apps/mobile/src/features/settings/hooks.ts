import type { TimezoneMode } from '@meditrack/types';

import { authService } from '../auth/auth-service';
import { profileService } from '../auth/profile-service';
import { useAuthStore } from '../../stores/auth-store';

/**
 * What Settings changes about the signed-in account. Screens call these and
 * never reach the server themselves. Each one throws what the services throw.
 */
export function useProfileActions() {
  const setProfile = useAuthStore((s) => s.setProfile);

  const current = () => {
    const { user, profile } = useAuthStore.getState();
    if (!user || !profile) throw new Error('profile_missing');
    return { user, profile };
  };

  return {
    async saveName(name: string) {
      const { user, profile } = current();
      const displayName = name.trim();
      setProfile(await profileService.updateProfile(user.id, profile.version, { displayName }));
      await profileService.setSignInName(displayName);
    },

    /** False if nothing had to change. */
    async setTimezoneMode(mode: TimezoneMode): Promise<boolean> {
      const { user, profile } = current();
      if (mode === profile.timezoneMode) return false;
      setProfile(await profileService.updateProfile(user.id, profile.version, { timezoneMode: mode }));
      return true;
    },

    linkEmail(email: string, password: string) {
      const { profile } = current();
      return authService.linkEmail(email.trim(), password, profile.displayName ?? undefined);
    },

    linkSocial(provider: 'google' | 'apple') {
      return provider === 'google' ? authService.linkGoogle() : authService.linkApple();
    },
  };
}
