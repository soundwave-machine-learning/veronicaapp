import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { formatDateLong, formatTimeRange } from '../../shared/dates';
import { canCompleteOffline, viewSnapshot, type OfflineItem, type QueuedChange } from '../../shared/offline';
import { StatusBadge } from '../components/Badges';
import { Icon } from '../components/Icon';
import { deleteSnapshot, useOfflineState } from './store';
import { dismissChange, queueCompletion, undoChange } from './sync';
import { useOfflineSync } from './useOfflineSync';

function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function ago(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'} ago`;
}

function lastUpdated(syncedAt: number, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long', hour: 'numeric', minute: '2-digit' }).format(syncedAt);
  } catch {
    return new Date(syncedAt).toLocaleString();
  }
}

const STATE_LABEL: Record<QueuedChange['state'], string> = {
  pending: 'Pending',
  synced: 'Synced',
  conflict: 'Conflict',
  failed: 'Failed',
  blocked: 'Not sent',
};

function stateDetail(change: QueuedChange): string {
  if (change.state === 'pending') return 'marked complete on this device. It will be sent when you are back online.';
  if (change.state === 'synced') return 'saved to Veronica.';
  return change.message ?? 'not saved.';
}

function ChangeLine({ change }: { change: QueuedChange }) {
  const [busy, setBusy] = useState(false);
  const act = (fn: (c: QueuedChange) => Promise<void>) => async () => {
    setBusy(true);
    await fn(change).finally(() => setBusy(false));
  };
  return (
    <div className={`offline-change offline-change-${change.state}`} role="status">
      <p>
        <strong>{STATE_LABEL[change.state]}:</strong> {stateDetail(change)}
      </p>
      {change.state === 'pending' ? (
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={act(undoChange)}>
          Undo
        </button>
      ) : (
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={act(dismissChange)}>
          {change.state === 'synced' ? 'OK' : 'Dismiss'}
        </button>
      )}
    </div>
  );
}

function OfflineRow({ item, today, change }: { item: OfflineItem; today: string; change?: QueuedChange }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The badge shows what Veronica has saved. A completion still waiting to be sent is shown only as Pending.
  const shownStatus = change?.state === 'synced' ? 'completed' : item.status;
  const canComplete = canCompleteOffline(item, today) && !change;
  const complete = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await queueCompletion(item, today);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <li className="offline-item">
      <div className="offline-item-main">
        <span className="offline-item-time">{formatTimeRange(item.time, item.durationMinutes)}</span>
        <span className="offline-item-label">{item.label}</span>
        <StatusBadge status={shownStatus} />
      </div>
      {change && <ChangeLine change={change} />}
      {canComplete && (
        <button type="button" className="btn btn-primary btn-large offline-complete" disabled={busy} onClick={complete}>
          <Icon name="check" />
          Mark Complete
        </button>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </li>
  );
}

/**
 * The offline schedule (Sprint-07): today and tomorrow as last received from Veronica, on a device where
 * the owner turned offline mode on. Read-only, except "Mark Complete" for today's cleanings, which is
 * queued and sent when the connection is back.
 */
export function OfflineSchedule({ standalone = false, onRetry }: { standalone?: boolean; onRetry?: () => void }) {
  useOfflineSync();
  const offline = useOfflineState();
  const now = useNow();
  const view = viewSnapshot(offline.snapshot, now);

  // Too old, or the clock can't be trusted: delete it rather than keep it around unseen.
  const purge = !view.usable && view.reason !== 'none' ? view.reason : null;
  useEffect(() => {
    if (purge) void deleteSnapshot(purge);
  }, [purge]);
  const hiddenBecause = !view.usable ? (view.reason !== 'none' ? view.reason : offline.purged ?? 'none') : null;

  const changes = offline.queue;
  const changeFor = (id: number) =>
    changes.find((c) => c.appointmentId === id && c.state === 'pending') ?? [...changes].reverse().find((c) => c.appointmentId === id);
  const shownIds = new Set(view.usable ? [...view.todayItems, ...view.tomorrowItems].map((i) => i.id) : []);
  const otherChanges = changes.filter((c) => !shownIds.has(c.appointmentId));
  const pending = changes.filter((c) => c.state === 'pending').length;

  return (
    <div className={standalone ? 'offline-standalone' : undefined}>
      <div className="page offline-page">
        <header className="page-header">
          <h1 className="page-title">Offline Schedule</h1>
          {standalone && onRetry && (
            <button type="button" className="btn btn-secondary" onClick={onRetry}>
              Try Again
            </button>
          )}
        </header>

        <div className="connection-status" role="status">
          <p>
            <strong>Offline: this may be out of date.</strong>{' '}
            {offline.snapshot && view.usable
              ? `Last updated from Veronica ${lastUpdated(offline.snapshot.syncedAt, offline.snapshot.timeZone)} (${ago(view.ageMs)}).`
              : 'Veronica will update by itself when the connection is back.'}
          </p>
        </div>

        {!offline.loaded ? null : !offline.enabled ? (
          <section className="card">
            <p>Offline schedule is turned off on this device. Veronica needs a connection to show your schedule.</p>
          </section>
        ) : !view.usable ? (
          <section className="card">
            <p>
              {hiddenBecause === 'expired'
                ? 'The offline schedule has expired: it was last updated more than 24 hours ago, so it was deleted from this device.'
                : hiddenBecause === 'clock'
                  ? "This device's clock changed, so the offline schedule can't be trusted and was deleted from this device."
                  : 'No offline schedule is saved on this device yet. It is saved the next time Veronica is open with a connection.'}{' '}
              Connect to the internet to see your schedule.
            </p>
          </section>
        ) : (
          <>
            {pending > 0 && (
              <p className="offline-pending-count" role="status">
                {pending === 1 ? '1 change is waiting to be sent.' : `${pending} changes are waiting to be sent.`}
              </p>
            )}
            <section className="card" aria-labelledby="offline-today">
              <h2 id="offline-today" className="section-label">
                Today · {formatDateLong(view.today)}
              </h2>
              {view.todayItems.length ? (
                <ul className="offline-list">
                  {view.todayItems.map((item) => (
                    <OfflineRow key={item.id} item={item} today={view.today} change={changeFor(item.id)} />
                  ))}
                </ul>
              ) : (
                <p className="empty-inline">No cleanings today.</p>
              )}
            </section>
            <section className="card" aria-labelledby="offline-tomorrow">
              <h2 id="offline-tomorrow" className="section-label">
                Tomorrow · {formatDateLong(view.tomorrow)}
              </h2>
              {view.tomorrowItems.length ? (
                <ul className="offline-list">
                  {view.tomorrowItems.map((item) => (
                    <OfflineRow key={item.id} item={item} today={view.today} change={changeFor(item.id)} />
                  ))}
                </ul>
              ) : (
                <p className="empty-inline">No cleanings tomorrow.</p>
              )}
            </section>
          </>
        )}

        {offline.enabled && otherChanges.length > 0 && (
          <section className="card" aria-labelledby="offline-other">
            <h2 id="offline-other" className="section-label">
              Changes made offline
            </h2>
            {otherChanges.map((change) => (
              <ChangeLine key={change.requestId} change={change} />
            ))}
          </section>
        )}

        <p className="muted offline-limits">
          While offline you can only mark today's cleanings complete. Booking, changes, canceling, payments and client
          details need a connection. Addresses, phone numbers, notes and access details are never saved for offline
          use.
        </p>
        {!standalone && (
          <p>
            <Link to="/">Back to Today</Link>
          </p>
        )}
      </div>
    </div>
  );
}

/** In the signed-in app: changes made offline that are waiting, saved, or need attention. */
export function OfflineQueueNotice() {
  const { enabled, queue } = useOfflineState();
  if (!enabled || !queue.length) return null;
  const pending = queue.filter((c) => c.state === 'pending').length;
  const attention = queue.filter((c) => c.state === 'conflict' || c.state === 'failed' || c.state === 'blocked').length;
  const synced = queue.filter((c) => c.state === 'synced').length;
  const parts: string[] = [];
  if (pending) parts.push(pending === 1 ? '1 change made offline is waiting to be sent.' : `${pending} changes made offline are waiting to be sent.`);
  if (attention) parts.push(attention === 1 ? '1 change made offline was not saved.' : `${attention} changes made offline were not saved.`);
  if (synced) parts.push(synced === 1 ? '1 change made offline was saved.' : `${synced} changes made offline were saved.`);
  return (
    <div className={`offline-queue-notice no-print${attention ? ' needs-attention' : ''}`} role="status">
      <p>{parts.join(' ')}</p>
      <Link to="/offline" className="btn btn-secondary">
        Review
      </Link>
    </div>
  );
}
