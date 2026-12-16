import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { notificationGateway } from '../../data/notification-gateway';
import type { NotificationAccess } from '../../data/reminder-reconciler';
import { logger } from '../../lib/logger';
import { useAuthStore } from '../../stores/auth-store';
import { profileService } from '../auth/profile-service';

const accessKey = (userId: string | undefined) => ['notification-access', userId] as const;

/** Whether this phone currently lets the app show reminders. Re-read whenever the app is reopened. */
export function useNotificationAccess() {
  const userId = useAuthStore((s) => s.user?.id);
  return useQuery({
    queryKey: accessKey(userId),
    queryFn: () => notificationGateway.getAccess(),
    enabled: notificationGateway.supported && !!userId,
    staleTime: 0,
    networkMode: 'always',
    retry: false,
  });
}

export function useRequestReminders() {
  const userId = useAuthStore((s) => s.user?.id);
  const client = useQueryClient();
  return useMutation({
    networkMode: 'always',
    mutationFn: (): Promise<NotificationAccess> => notificationGateway.requestAccess(),
    onSuccess: (access) => client.setQueryData(accessKey(userId), access),
    onError: (e) =>
      logger.warn('notification_request_failed', { code: (e as { code?: string }).code ?? e.name }),
    onSettled: () => void client.invalidateQueries({ queryKey: accessKey(userId) }),
  });
}

/** Saves whether reminders show medication names. Off by default (SECURITY.md §6). */
export function useSetShowNames() {
  const profile = useAuthStore((s) => s.profile);
  const setProfile = useAuthStore((s) => s.setProfile);
  return useMutation({
    mutationFn: async (show: boolean) => {
      if (!profile) throw new Error('profile_missing');
      return profileService.updateProfile(profile.id, profile.version, {
        showMedNameOnNotifications: show,
      });
    },
    onSuccess: setProfile,
  });
}
