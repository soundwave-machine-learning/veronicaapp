import { useEffect, useState } from 'react';

/**
 * When a new version of Veronica is deployed, its service worker takes over open pages
 * (`controllerchange`). The page keeps working, but its files are from the old version.
 * Veronica says so and offers Reload. It NEVER reloads by itself: the owner may be halfway
 * through typing a client or a cleaning.
 */
export function UpdateBanner() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    // The very first install also takes control of the page; that is not an update.
    const hadController = Boolean(navigator.serviceWorker.controller);
    if (!hadController) return;
    const onChange = () => setReady(true);
    navigator.serviceWorker.addEventListener('controllerchange', onChange);
    return () => navigator.serviceWorker.removeEventListener('controllerchange', onChange);
  }, []);

  if (!ready) return null;
  return (
    <div className="update-banner no-print" role="status">
      <p>A new version of Veronica is ready.</p>
      <div className="update-banner-actions">
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          Reload
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => setReady(false)}>
          Later
        </button>
      </div>
    </div>
  );
}
