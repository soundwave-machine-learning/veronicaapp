/**
 * Offline queue and refresh (Sprint-07).
 *
 * Reconnect order, every time:
 *   1. Ask the server who it is (session + identity fingerprint). Not signed in → stop; keep the queue.
 *   2. A stored schedule or queued change from a different identity (the password changed) is never
 *      sent: the schedule is deleted, the changes are marked "Not sent".
 *   3. Send waiting completions one at a time, each with its own stable request id (the server applies
 *      it at most once) and the revision the owner saw (a newer server record is a Conflict, never
 *      overwritten). Nothing is shown as saved until the server says so.
 *   4. Fetch a fresh offline schedule.
 * Only one tab does this at a time (Web Locks); the server's request ids are the backstop.
 */
import { newRequestId, UNAUTHORIZED_EVENT } from '../api';
import {
  canCompleteOffline,
  classifyReplay,
  OFFLINE_TTL_MS,
  openChangeFor,
  sanitizeSnapshot,
  type OfflineItem,
  type QueuedChange,
} from '../../shared/offline';
import {
  deleteChange,
  deleteSnapshot,
  getOfflineState,
  isOfflineEnabled,
  putChange,
  readQueue,
  reloadOfflineState,
  saveSnapshot,
} from './store';

export type SyncOutcome = 'done' | 'off' | 'offline' | 'signed-out' | 'busy';

const BLOCKED_MESSAGE =
  "Not sent: Veronica's password was changed after this was made offline. Please check this cleaning and mark it again.";

async function withLock<T>(name: string, work: () => Promise<T>, busy: T): Promise<T> {
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks) return work();
  let ran = false;
  const result = await locks.request(name, { ifAvailable: true }, async (lock) => {
    if (!lock) return busy;
    ran = true;
    return work();
  });
  return ran ? (result as T) : busy;
}

async function getJson(path: string): Promise<{ status: number; body: unknown }> {
  try {
    const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store' });
    return { status: response.status, body: await response.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

async function sendCompletion(change: QueuedChange): Promise<{ status: number; body: { code?: string; error?: string } | null }> {
  try {
    const response = await fetch(`/api/appointments/${change.appointmentId}/status`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'completed', expectedRevision: change.expectedRevision, requestId: change.requestId }),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

let running: Promise<SyncOutcome> | null = null;

/** Replay waiting changes, then refresh the stored schedule. Safe to call often. */
export function syncOffline(): Promise<SyncOutcome> {
  if (!isOfflineEnabled()) return Promise.resolve('off');
  running ??= withLock('veronica-offline-sync', syncNow, 'busy' as SyncOutcome).finally(() => {
    running = null;
  });
  return running;
}

async function syncNow(): Promise<SyncOutcome> {
  // 1. Who is the server, and are we signed in?
  const session = await getJson('/api/session');
  if (session.status === 0) return 'offline';
  const info = session.body as { authenticated?: boolean; identity?: string } | null;
  if (!info?.authenticated || !info.identity) return 'signed-out';
  const identity = info.identity;

  await reloadOfflineState();
  if (!isOfflineEnabled()) return 'off';

  // 2. Different identity: never replay, never show the old schedule.
  const stored = getOfflineState().snapshot;
  if (stored && stored.identity !== identity) await deleteSnapshot();

  // 3. Send what is waiting, oldest first.
  const now = Date.now();
  for (const change of await readQueue()) {
    if (!isOfflineEnabled()) return 'off';
    if (change.state === 'synced' && now - change.createdAt > OFFLINE_TTL_MS) {
      await deleteChange(change.requestId);
      continue;
    }
    if (change.state !== 'pending') continue;
    if (change.identity !== identity) {
      await putChange({ ...change, state: 'blocked', message: BLOCKED_MESSAGE });
      continue;
    }
    const attempt = { ...change, attempts: change.attempts + 1 };
    await putChange(attempt); // counted before sending, so retries stay bounded even across reloads
    const answer = await sendCompletion(attempt);
    const result = classifyReplay(answer.status, answer.body?.code, answer.body?.error, attempt.attempts);
    if (result.kind === 'synced') await putChange({ ...attempt, state: 'synced', message: undefined });
    else if (result.kind === 'conflict' || result.kind === 'failed') await putChange({ ...attempt, state: result.kind, message: result.message });
    else if (result.kind === 'stop-auth') {
      window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
      return 'signed-out';
    } else return 'offline'; // no answer: keep it waiting, try again on the next sync
  }

  // 4. Fresh schedule for later offline use.
  const fresh = await getJson('/api/offline/schedule');
  if (fresh.status === 0) return 'offline';
  if (fresh.status === 401) return 'signed-out';
  const snapshot = sanitizeSnapshot(fresh.body);
  if (snapshot && snapshot.identity === identity && isOfflineEnabled()) await saveSnapshot({ ...snapshot, syncedAt: Date.now() });
  return 'done';
}

export const QUEUE_REFUSED = "This cleaning can't be marked complete offline.";

/** Queue "Mark Complete" for a cleaning shown offline. A second tap, or another tab, never adds another. */
export async function queueCompletion(item: OfflineItem, today: string): Promise<QueuedChange> {
  const snapshot = getOfflineState().snapshot;
  if (!snapshot || !canCompleteOffline(item, today)) throw new Error(QUEUE_REFUSED);
  const add = async () => {
    const queue = await readQueue();
    const existing = openChangeFor(queue, item.id);
    if (existing) return existing;
    const change: QueuedChange = {
      requestId: newRequestId(),
      appointmentId: item.id,
      action: 'complete',
      expectedRevision: item.revision,
      createdAt: Date.now(),
      identity: snapshot.identity,
      state: 'pending',
      attempts: 0,
    };
    await putChange(change);
    return change;
  };
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  return locks ? locks.request('veronica-offline-queue', add) : add();
}

/** Take back a change that has not been sent yet. */
export async function undoChange(change: QueuedChange): Promise<void> {
  const current = (await readQueue()).find((c) => c.requestId === change.requestId);
  if (current?.state === 'pending') await deleteChange(change.requestId);
}

/** Acknowledge a finished change (synced, conflict, failed, not sent). */
export async function dismissChange(change: QueuedChange): Promise<void> {
  const current = (await readQueue()).find((c) => c.requestId === change.requestId);
  if (current && current.state !== 'pending') await deleteChange(change.requestId);
}
