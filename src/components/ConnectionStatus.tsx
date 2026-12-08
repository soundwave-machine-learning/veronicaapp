import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';
import { ApiError } from '../api';
import { useOfflineState } from '../offline/store';

function useOnline(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener('online', onChange);
      window.addEventListener('offline', onChange);
      return () => {
        window.removeEventListener('online', onChange);
        window.removeEventListener('offline', onChange);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}

/** True while the latest refresh of any screen data failed because the server could not be reached. */
function useServerUnreachable(): boolean {
  const queryClient = useQueryClient();
  const [unreachable, setUnreachable] = useState(false);
  useEffect(() => {
    const cache = queryClient.getQueryCache();
    const check = () =>
      setUnreachable(
        cache.getAll().some((query) => query.state.status === 'error' && query.state.error instanceof ApiError && query.state.error.status === 0),
      );
    check();
    return cache.subscribe(check);
  }, [queryClient]);
  return unreachable;
}

/**
 * Says so, in words, when the screen may be out of date (SY06-4). Shown only when something is wrong:
 * offline, or the server cannot be reached. What is on screen is the last version the server confirmed;
 * nothing is shown as saved until the server has answered.
 */
export function ConnectionStatus() {
  const online = useOnline();
  const unreachable = useServerUnreachable();
  const { enabled: offlineMode } = useOfflineState();
  const onOfflinePage = useLocation().pathname === '/offline';
  if ((online && !unreachable) || onOfflinePage) return null;
  return (
    <div className="connection-status no-print" role="status">
      {!online ? (
        <p>
          <strong>You're offline.</strong> Changes can't be saved until the connection is back. Veronica will update
          by itself then.
        </p>
      ) : (
        <p>
          <strong>Can't reach Veronica right now.</strong> Trying again… What you see may be out of date.
        </p>
      )}
      {offlineMode && (
        <Link to="/offline" className="btn btn-secondary">
          Open Offline Schedule
        </Link>
      )}
    </div>
  );
}
