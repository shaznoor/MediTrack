import * as Network from 'expo-network';

/**
 * Calls back when a connection returns. Only a hint to try now instead of
 * later: whether the server can be reached shows in the request itself.
 */
export function onReconnect(callback: () => void): () => void {
  let online: boolean | null = null;
  const subscription = Network.addNetworkStateListener((state) => {
    const next = state.isConnected === true && state.isInternetReachable !== false;
    if (next && online === false) callback();
    online = next;
  });
  return () => subscription.remove();
}
