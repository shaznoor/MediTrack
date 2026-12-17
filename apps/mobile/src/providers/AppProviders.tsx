import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import React, { useEffect, useState } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ToastProvider } from '../components/ui/Toast';
import { useAuthStore } from '../stores/auth-store';

/** Drops all cached server data when the signed-in user changes or signs out (SECURITY.md §4). */
function ClearCacheOnUserChange() {
  const client = useQueryClient();
  const userId = useAuthStore((s) => s.user?.id);
  useEffect(() => {
    if (!userId) return undefined;
    return () => client.clear();
  }, [client, userId]);
  return null;
}

/**
 * Root providers: React Query (server state), safe-area, toast.
 * (GestureHandlerRootView is added when gesture-driven UI lands; no gesture
 * components are used yet, and gesture-handler v3's types reject the wrapper
 * under this SDK's TS config.)
 */
export function AppProviders({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          // Medicines are on the phone: being offline is no reason to wait.
          queries: { retry: 1, staleTime: 30_000, networkMode: 'always' },
          mutations: { networkMode: 'always' },
        },
      }),
  );
  return (
    <SafeAreaProvider>
      <QueryClientProvider client={queryClient}>
        <ClearCacheOnUserChange />
        <ToastProvider>{children}</ToastProvider>
      </QueryClientProvider>
    </SafeAreaProvider>
  );
}
