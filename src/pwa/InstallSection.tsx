import { useState } from 'react';
import { detectPlatform, isInstalled, promptInstall, useInstallPrompt, type InstallPlatform } from './install';

const STEPS: Record<InstallPlatform, { title: string; steps: string[] }> = {
  ios: {
    title: 'iPhone or iPad (Safari)',
    steps: [
      'Open Veronica in Safari.',
      'Tap the Share button (the square with an arrow pointing up).',
      'Scroll down and tap Add to Home Screen, then tap Add.',
    ],
  },
  android: {
    title: 'Android phone or tablet (Chrome)',
    steps: ['Open Veronica in Chrome.', 'Tap the ⋮ menu at the top right.', 'Tap Install app (or Add to Home screen), then Install.'],
  },
  desktop: {
    title: 'Windows or Mac computer (Chrome or Edge)',
    steps: [
      'Open Veronica in Chrome or Microsoft Edge.',
      'Click the install icon at the right end of the address bar, or open the browser menu and choose Install Veronica (in Edge: Apps, then Install this site as an app).',
      'Veronica opens in its own window and gets an icon in the Start menu or Dock.',
    ],
  },
};
const ORDER: InstallPlatform[] = ['ios', 'android', 'desktop'];

function Steps({ platform }: { platform: InstallPlatform }) {
  return (
    <ol className="install-steps">
      {STEPS[platform].steps.map((step) => (
        <li key={step}>{step}</li>
      ))}
    </ol>
  );
}

/**
 * Settings → Install Veronica. Installing is optional: it puts an icon on the home screen or
 * desktop and opens Veronica in its own window. The Install button appears only when the
 * browser has offered installation; otherwise the steps for this kind of device are shown.
 */
export function InstallSection() {
  const offer = useInstallPrompt();
  const [installed, setInstalled] = useState(isInstalled);
  const platform = detectPlatform(navigator.userAgent, navigator.maxTouchPoints ?? 0);

  const install = async () => {
    if ((await promptInstall()) === 'accepted') setInstalled(true);
  };

  return (
    <section className="card settings-section" aria-labelledby="install-heading">
      <h2 id="install-heading" className="section-label">
        Install Veronica
      </h2>
      {installed ? (
        <p className="install-done">Veronica is installed on this device. Open it from your home screen or app list.</p>
      ) : (
        <>
          <p className="muted">
            Put Veronica on your home screen or desktop so it opens like an app. It is optional: Veronica works the same
            in the browser.
          </p>
          {offer && (
            <button type="button" className="btn btn-primary btn-large" onClick={install}>
              Install Veronica
            </button>
          )}
          <h3 className="install-platform">{STEPS[platform].title}</h3>
          <Steps platform={platform} />
          <details className="install-other">
            <summary>Steps for other devices</summary>
            {ORDER.filter((other) => other !== platform).map((other) => (
              <div key={other}>
                <h3 className="install-platform">{STEPS[other].title}</h3>
                <Steps platform={other} />
              </div>
            ))}
          </details>
          <p className="muted">
            Updates install themselves. When a new version is ready, Veronica shows a Reload button. Your clients and
            cleanings are kept on the server, not in the app.
          </p>
        </>
      )}
    </section>
  );
}
