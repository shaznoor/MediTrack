import type { UserProfile } from '@meditrack/types';

import { useAuthStore } from '../../stores/auth-store';
import { AuthServiceError } from './auth-service';
import { profileService } from './profile-service';

type ProfilePatch = Parameters<typeof profileService.updateProfile>[2];

/** The signed-in user and profile; throws if there are none. */
export const current = () => {
  const { user, profile } = useAuthStore.getState();
  if (!user || !profile) throw new Error('profile_missing');
  return { user, profile };
};

/**
 * Saves a change to the signed-in profile. If it was changed on another device
 * meanwhile, nothing is saved, the latest profile is loaded, and the 'stale'
 * error is passed on so the screen can say so.
 */
export async function saveProfile(patch: ProfilePatch): Promise<UserProfile> {
  const { user, profile } = current();
  const { setProfile } = useAuthStore.getState();
  try {
    const updated = await profileService.updateProfile(user.id, profile.version, patch);
    setProfile(updated);
    return updated;
  } catch (e) {
    if (e instanceof AuthServiceError && e.kind === 'stale') {
      const fresh = await profileService.fetchProfile(user.id).catch(() => null);
      if (fresh) setProfile(fresh);
    }
    throw e;
  }
}
