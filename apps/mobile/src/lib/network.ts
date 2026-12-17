import * as Network from 'expo-network';

/**
 * Calls back when a connection returns. Only a hint to try now instead of
 * later: whether the server can be reached shows in the request itself.
 */
export function onReconnect(callback: () => void): () => void {
  // Not "online" until told so: after a start without a connection, the first
  // thing heard is its return. At worst this tries once more than needed.
  let online = false;
  const subscription = Network.addNetworkStateListener((state) => {
    const next = state.isConnected === true && state.isInternetReachable !== false;
    if (next && !online) callback();
    online = next;
  });
  return () => subscription.remove();
}
