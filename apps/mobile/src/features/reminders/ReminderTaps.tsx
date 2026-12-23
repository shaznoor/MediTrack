import { usePathname, useRouter, useSegments } from 'expo-router';
import { useEffect } from 'react';

import { forgetTappedNotification, useTappedNotification } from '../../data/notification-gateway';
import { parseReminderPayload } from '../../domain/reminder-plan';
import { useAuthStore } from '../../stores/auth-store';
import { isAppScreen, segmentsToPath } from '../auth/auth-utils';

/**
 * Opens the medication a tapped reminder belongs to. Tapping records nothing:
 * it is not a sign that a dose was taken. Renders nothing.
 */
export function ReminderTaps() {
  const router = useRouter();
  const pathname = usePathname();
  const inApp = isAppScreen(segmentsToPath(useSegments()));
  const status = useAuthStore((s) => s.status);
  const tapped = useTappedNotification();

  useEffect(() => {
    if (!tapped || status === 'loading') return;
    const payload = parseReminderPayload(tapped.data);
    if (payload?.kind !== 'dose' || status !== 'authenticated') {
      // Not ours, damaged, just "open the app", or signed out: nothing to open.
      forgetTappedNotification();
      return;
    }
    // After a cold start, wait until the sign-in gate has let the user into the app.
    if (!inApp) return;
    forgetTappedNotification();
    if (pathname !== `/medication/${payload.medicationId}`) {
      // A deleted medication, or another account's, shows "Medication not found" there.
      router.push({ pathname: '/medication/[id]', params: { id: payload.medicationId } });
    }
  }, [tapped, status, inApp, pathname, router]);

  return null;
}
