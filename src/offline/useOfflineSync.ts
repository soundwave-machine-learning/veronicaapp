import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { syncOffline } from './sync';
import { getOfflineState, useOfflineState } from './store';

/** How often an open, visible screen refreshes the stored offline schedule. */
export const OFFLINE_REFRESH_MS = 60_000;

/**
 * While offline mode is on: send waiting changes and refresh the stored schedule at start, every minute
 * while visible, when the connection comes back and when the window is shown again. Off: does nothing.
 */
export function useOfflineSync(): void {
  const { enabled } = useOfflineState();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    const tick = async () => {
      if (stopped || document.visibilityState === 'hidden' || !navigator.onLine) return;
      const hadPending = getOfflineState().queue.some((change) => change.state === 'pending');
      const outcome = await syncOffline();
      // Something made offline reached the server: let every screen read the latest.
      if (!stopped && hadPending && outcome !== 'busy') void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== 'session' });
    };
    void tick();
    const timer = window.setInterval(tick, OFFLINE_REFRESH_MS);
    const onVisible = () => document.visibilityState === 'visible' && void tick();
    window.addEventListener('online', tick);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener('online', tick);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [enabled, queryClient]);
}
