import { useEffect, useState } from 'react';

/**
 * When a new version of Veronica is deployed, its service worker takes over open pages
 * (`controllerchange`). A page that was already open keeps working, but its files are from the
 * old version: Veronica says so and offers Reload. It NEVER reloads by itself: the owner may be
 * halfway through typing a client or a cleaning.
 *
 * The takeover also happens just after the first load following a deployment, when the page
 * already IS the new version (pages are fetched network-first). So the banner only appears when
 * the server's app page names different app files than the ones this page is running.
 */
export function runningAppScript(): string | null {
  return document.querySelector('script[type="module"][src*="/assets/"]')?.getAttribute('src') ?? null;
}

async function serverHasNewerApp(): Promise<boolean> {
  const running = runningAppScript();
  if (!running) return false; // development server: no built files to compare
  try {
    const response = await fetch('/', { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) return false;
    return !(await response.text()).includes(running);
  } catch {
    return false; // offline: nothing new can be loaded anyway
  }
}
export function UpdateBanner() {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    // The very first install also takes control of the page; that is not an update.
    const hadController = Boolean(navigator.serviceWorker.controller);
    if (!hadController) return;
    let active = true;
    const onChange = () => {
      void serverHasNewerApp().then((newer) => {
        if (active && newer) setReady(true);
      });
    };
    navigator.serviceWorker.addEventListener('controllerchange', onChange);
    return () => {
      active = false;
      navigator.serviceWorker.removeEventListener('controllerchange', onChange);
    };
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
