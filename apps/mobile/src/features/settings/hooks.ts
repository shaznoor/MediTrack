import type { TimezoneMode } from '@meditrack/types';

import { authService } from '../auth/auth-service';
import { profileService } from '../auth/profile-service';
import { current, saveProfile } from '../auth/save-profile';
import { logger } from '../../lib/logger';

/**
 * What Settings changes about the signed-in account. Screens call these and
 * never reach the server themselves. Each one throws what the services throw.
 */
export function useProfileActions() {
  return {
    /** Done once the profile is saved; the sign-in account's copy of the name follows when it can. */
    async saveName(name: string) {
      const displayName = name.trim();
      await saveProfile({ displayName });
      try {
        await profileService.setSignInName(displayName);
      } catch {
        logger.warn('sign-in name not updated');
      }
    },

    /** False if nothing had to change. */
    async setTimezoneMode(mode: TimezoneMode): Promise<boolean> {
      if (mode === current().profile.timezoneMode) return false;
      await saveProfile({ timezoneMode: mode });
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
