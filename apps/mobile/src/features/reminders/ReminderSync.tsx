import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { notificationGateway } from '../../data/notification-gateway';
import { createReminderReconciler } from '../../data/reminder-reconciler';
import { ScheduleError } from '../../data/schedule-repository';
import { planReminders } from '../../domain/reminder-plan';
import { getDeviceTimezone } from '../../lib/date';
import { logger } from '../../lib/logger';
import { useAuthStore } from '../../stores/auth-store';
import { recordsDoses, schedulesOf } from '../../data/repositories';
import { useAnsweredDoses } from '../doses/hooks';
import { activeSchedulesKey } from '../schedules/hooks';
import { useReminderHealth } from './health';
import { useNotificationAccess } from './hooks';

/** Schedules left out of the newest plan; the phone can't make up for those. */
let unplanned = 0;
const reconciler = createReminderReconciler(notificationGateway, (event, r) => {
  useReminderHealth.setState({ incomplete: event === 'reminders_incomplete' || unplanned > 0 });
  if (event === 'reminders_synced') logger.info(event, r);
  else logger.warn(event, r);
});

/**
 * Keeps this phone's reminders in step with the schedules: at launch, when the
 * app is reopened, when the user tries again, and after any change (the
 * schedule and medication hooks mark the query below as out of date). Renders nothing.
 */
export function ReminderSync() {
  const client = useQueryClient();
  const status = useAuthStore((s) => s.status);
  const sessionEnded = useAuthStore((s) => s.sessionEnded);
  const userId = useAuthStore((s) => s.user?.id);
  const home = useAuthStore((s) => s.profile?.homeTimezone);
  const showNames = useAuthStore((s) => s.profile?.showMedNameOnNotifications);
  const access = useNotificationAccess();
  const active = useQuery({
    queryKey: activeSchedulesKey(userId),
    queryFn: () => schedulesOf(userId).listActive(),
    enabled: notificationGateway.supported && !!userId,
    staleTime: 0,
    retry: false,
  });
  const answers = useAnsweredDoses(notificationGateway.supported);
  // Moves on every reopening, so the window, device timezone and passed doses are worked out again.
  const [opened, setOpened] = useState(() => ({ now: Date.now(), device: getDeviceTimezone() }));

  const refresh = useCallback(() => {
    setOpened({ now: Date.now(), device: getDeviceTimezone() });
    void client.invalidateQueries({ queryKey: ['notification-access'] });
    void client.invalidateQueries({ queryKey: activeSchedulesKey(userId) });
  }, [client, userId]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    const stop = useReminderHealth.subscribe((now, before) => {
      if (now.attempt !== before.attempt) refresh();
    });
    return () => {
      sub.remove();
      stop();
    };
  }, [refresh]);

  // No connection, or nothing downloaded yet, is no trouble: reminders already set stay as they are.
  const unread =
    !!active.error &&
    !(active.error instanceof ScheduleError && ['network', 'not-ready'].includes(active.error.kind));
  useEffect(() => {
    useReminderHealth.setState({ unread });
  }, [unread]);

  const sources = active.data;
  const allowed = access.data;
  // If they can't be read, every dose is reminded of: one too many is better than one missing.
  const answered = answers.data;
  const waitForAnswers = recordsDoses && !answered && !answers.error;
  useEffect(() => {
    if (!notificationGateway.supported) return;
    // Only the user's own sign-out clears. While loading, when schedules can't be
    // read (offline), or when the server ended the session, reminders already
    // set on the phone are left alone.
    if (status === 'unauthenticated') {
      if (!sessionEnded) void reconciler.submit('clear');
      return;
    }
    if (status !== 'authenticated' || !sources || !allowed || !home || waitForAnswers) return;
    const plan = planReminders({
      sources,
      zones: { home, device: opened.device },
      now: Math.max(opened.now, Date.now()),
      showNames: showNames ?? false,
      limit: notificationGateway.limit,
      answered,
    });
    unplanned = plan.failed.length;
    if (unplanned > 0) logger.warn('reminder_plan_failed', { count: unplanned });
    void reconciler.submit({ plan, access: allowed });
  }, [status, sessionEnded, sources, allowed, home, showNames, opened, answered, waitForAnswers]);

  return null;
}
