import { Poppins_400Regular } from '@expo-google-fonts/poppins/400Regular';
import { Poppins_500Medium } from '@expo-google-fonts/poppins/500Medium';
import { Poppins_600SemiBold } from '@expo-google-fonts/poppins/600SemiBold';
import { useFonts } from 'expo-font';
import { Stack, useRouter, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import React, { useEffect } from 'react';

import { showRemindersWhileOpen } from '../src/data/notification-gateway';
import { AccountChange } from '../src/features/auth/AccountChange';
import { resolveAuthRoute, segmentsToPath } from '../src/features/auth/auth-utils';
import { ReminderSync } from '../src/features/reminders/ReminderSync';
import { ReminderTaps } from '../src/features/reminders/ReminderTaps';
import { SyncRunner } from '../src/features/sync/SyncRunner';
import { AppProviders } from '../src/providers/AppProviders';
import { useAuthStore } from '../src/stores/auth-store';
import { useTheme } from '../src/theme/useTheme';

showRemindersWhileOpen();

function ThemedStatusBar() {
  const theme = useTheme();
  return <StatusBar style={theme.scheme === 'dark' ? 'light' : 'dark'} />;
}

/** Protected-navigation gate (Phase 2): redirects by auth state. Pure decision in auth-utils. */
function AuthGate({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  // Segments keep route groups ("(auth)", "(tabs)"); usePathname() strips them.
  const segments = useSegments();
  const segmentPath = segmentsToPath(segments);
  const status = useAuthStore((s) => s.status);
  const isAnonymous = useAuthStore((s) => s.isAnonymous);
  const emailConfirmed = useAuthStore((s) => s.emailConfirmed);
  const profileLoaded = useAuthStore((s) => s.profileLoaded);
  const onboardingCompleted = useAuthStore((s) => s.profile?.onboardingCompletedAt != null);
  const passwordRecovery = useAuthStore((s) => s.passwordRecovery);

  useEffect(() => {
    const route = resolveAuthRoute({
      status,
      isAnonymous,
      emailConfirmed,
      profileLoaded,
      onboardingCompleted,
      passwordRecovery,
      segmentPath,
    });
    if (route) router.replace(route);
  }, [status, isAnonymous, emailConfirmed, profileLoaded, onboardingCompleted, passwordRecovery, segmentPath, router]);

  return <>{children}</>;
}

function InnerLayout() {
  const init = useAuthStore((s) => s.init);
  useEffect(() => {
    void init();
  }, [init]);
  return (
    <AuthGate>
      <ThemedStatusBar />
      <SyncRunner />
      <ReminderSync />
      <ReminderTaps />
      <AccountChange />
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen name="index" />
        <Stack.Screen name="welcome" />
        <Stack.Screen name="(auth)/login" />
        <Stack.Screen name="(auth)/register" />
        <Stack.Screen name="(auth)/forgot-password" />
        <Stack.Screen name="(auth)/verify-email" />
        <Stack.Screen name="(auth)/reset-password" />
        <Stack.Screen name="onboarding" />
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="+not-found" />
      </Stack>
    </AuthGate>
  );
}

export default function RootLayout() {
  // Bundled with the app. If they can't be read, carry on in the phone's own font.
  const [loaded, error] = useFonts({ Poppins_400Regular, Poppins_500Medium, Poppins_600SemiBold });
  if (!loaded && !error) return null;
  return (
    <AppProviders>
      <InnerLayout />
    </AppProviders>
  );
}
