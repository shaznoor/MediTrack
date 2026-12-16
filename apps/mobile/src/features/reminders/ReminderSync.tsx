import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { notificationGateway } from '../../data/notification-gateway';
import { createReminderReconciler } from '../../data/reminder-reconciler';
import { planReminders } from '../../domain/reminder-plan';
import { getDeviceTimezone } from '../../lib/date';
import { logger } from '../../lib/logger';
import { useAuthStore } from '../../stores/auth-store';
import { activeSchedulesKey, scheduleRepository } from '../schedules/hooks';
import { useNotificationAccess } from './hooks';

const reconciler = createReminderReconciler(notificationGateway, (event, r) => {
  if (event === 'reminders_synced') logger.info(event, r);
  else logger.warn(event, r);
});

/**
 * Keeps this phone's reminders in step with the schedules: at launch, when the
 * app is reopened, and after any change (the schedule and medication hooks
 * mark the query below as out of date). Renders nothing.
 */
export function ReminderSync() {
  const client = useQueryClient();
  const status = useAuthStore((s) => s.status);
  const userId = useAuthStore((s) => s.user?.id);
  const home = useAuthStore((s) => s.profile?.homeTimezone);
  const showNames = useAuthStore((s) => s.profile?.showMedNameOnNotifications);
  const access = useNotificationAccess();
  const active = useQuery({
    queryKey: activeSchedulesKey(userId),
    queryFn: () => scheduleRepository.listActive(),
    enabled: notificationGateway.supported && !!userId,
    staleTime: 0,
    retry: false,
  });
  // Moves on every reopening, so the window, device timezone and passed doses are worked out again.
  const [opened, setOpened] = useState(() => ({ now: Date.now(), device: getDeviceTimezone() }));

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') return;
      setOpened({ now: Date.now(), device: getDeviceTimezone() });
      void client.invalidateQueries({ queryKey: ['notification-access'] });
      void client.invalidateQueries({ queryKey: activeSchedulesKey(userId) });
    });
    return () => sub.remove();
  }, [client, userId]);

  const sources = active.data;
  const allowed = access.data;
  useEffect(() => {
    if (!notificationGateway.supported) return;
    // Only a real sign-out clears. While loading, or when schedules can't be
    // read (offline), reminders already set on the phone are left alone.
    if (status === 'unauthenticated') {
      void reconciler.submit('clear');
      return;
    }
    if (status !== 'authenticated' || !sources || !allowed || !home) return;
    const plan = planReminders({
      sources,
      zones: { home, device: opened.device },
      now: Math.max(opened.now, Date.now()),
      showNames: showNames ?? false,
      limit: notificationGateway.limit,
    });
    if (plan.failed > 0) logger.warn('reminder_plan_failed', { count: plan.failed });
    void reconciler.submit({ plan, access: allowed });
  }, [status, sources, allowed, home, showNames, opened]);

  return null;
}
