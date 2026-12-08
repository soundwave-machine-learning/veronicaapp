import { useState } from 'react';
import { useConfirm } from '../components/Confirm';
import { clearOffline, enableOffline, useOfflineState } from './store';
import { syncOffline } from './sync';

/** Ask before deleting changes that were made offline and not sent yet. True = go ahead. */
export function useConfirmDiscardPending() {
  const confirm = useConfirm();
  const { queue } = useOfflineState();
  return async (action: string): Promise<boolean> => {
    const pending = queue.filter((c) => c.state === 'pending').length;
    if (!pending) return true;
    return confirm({
      title: pending === 1 ? '1 change not sent yet' : `${pending} changes not sent yet`,
      message: `${pending === 1 ? 'A cleaning you marked complete offline has' : 'Cleanings you marked complete offline have'} not reached Veronica yet. ${action} deletes ${pending === 1 ? 'it' : 'them'} from this device, and ${pending === 1 ? 'it' : 'they'} will not be saved.`,
      confirmLabel: `${action} Anyway`,
      cancelLabel: 'Keep Them',
      danger: true,
    });
  };
}

/**
 * Settings → "Offline schedule on this device" (Sprint-07). Off by default; the owner turns it on per
 * device after reading exactly what is kept, for how long, and that browser storage is not encrypted.
 */
export function OfflineSettingsSection() {
  const offline = useOfflineState();
  const confirmDiscard = useConfirmDiscardPending();
  const [trusted, setTrusted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const turnOn = async () => {
    setBusy(true);
    setError(null);
    try {
      await enableOffline();
      const outcome = await syncOffline();
      if (outcome === 'offline') setError('Offline schedule is on, but it could not be updated just now. It will be saved when the connection is back.');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setTrusted(false);
    }
  };
  const turnOff = async () => {
    if (!(await confirmDiscard('Turning Off'))) return;
    setBusy(true);
    await clearOffline();
    setBusy(false);
  };

  return (
    <section className="card settings-section" aria-labelledby="offline-heading">
      <h2 id="offline-heading" className="section-label">
        Offline schedule on this device
      </h2>
      {offline.enabled ? (
        <>
          <p>
            <strong>On.</strong>{' '}
            {offline.snapshot
              ? `Today's and tomorrow's schedule is saved on this device (last updated ${new Date(offline.snapshot.syncedAt).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}).`
              : 'The schedule will be saved the next time Veronica is open with a connection.'}
          </p>
          <p className="muted">
            Turning this off deletes the saved schedule and any changes made offline from this device. Signing out does
            the same.
          </p>
          <button type="button" className="btn btn-secondary btn-large" disabled={busy} onClick={turnOff}>
            Turn Off and Delete
          </button>
        </>
      ) : (
        <>
          <p>
            Keep today's and tomorrow's schedule on this phone or computer, so you can see it and mark cleanings complete
            when there is no connection.
          </p>
          <ul className="offline-facts">
            <li>Saved: times, how long, status and a short client name (like "Maria G.").</li>
            <li>Never saved: addresses, phone numbers, notes, gate codes or key details, prices and payments.</li>
            <li>Kept for at most 24 hours after the last update, then deleted.</li>
            <li>
              It is not encrypted by Veronica. While offline, anyone who can open this device can see it without the
              password, so use your device's screen lock.
            </li>
          </ul>
          <label className="checkbox">
            <input type="checkbox" checked={trusted} onChange={(e) => setTrusted(e.target.checked)} />
            <span>This is my own device. It is not shared or borrowed.</span>
          </label>
          <button type="button" className="btn btn-secondary btn-large" disabled={!trusted || busy} onClick={turnOn}>
            Turn On Offline Schedule
          </button>
        </>
      )}
      {(error || offline.storageError) && (
        <p className="field-error" role="alert">
          {error ?? offline.storageError}
        </p>
      )}
    </section>
  );
}
