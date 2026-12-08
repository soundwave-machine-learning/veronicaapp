import { businessDates } from './businessTime.js';
import type { Appointment, AppointmentStatus } from './types.js';

/**
 * Offline schedule rules (Sprint-07). Shared by the server, which builds the offline projection, and the
 * browser, which checks it again before storing it and decides when it may be shown.
 *
 * Privacy by design: only the fields listed in OFFLINE_ITEM_FIELDS ever leave the server for offline
 * use, and only for business today and tomorrow. Notes, access instructions, addresses, phone numbers,
 * prices, payment details and full client names are never part of it. Browser storage is NOT encrypted
 * by Veronica; the protection is keeping very little, for a short time, on a device the owner chose.
 */

/** How long a stored offline schedule may be shown after it was last updated from the server. */
export const OFFLINE_TTL_MS = 24 * 60 * 60 * 1000;
/** A device clock that moved back further than this since the last update cannot be trusted. */
export const OFFLINE_CLOCK_BACK_TOLERANCE_MS = 5 * 60 * 1000;
/** A queued change that could not reach the server this many times is given up as Failed. */
export const OFFLINE_MAX_ATTEMPTS = 3;

/** The only fields of a cleaning kept for offline use. */
export const OFFLINE_ITEM_FIELDS = ['id', 'date', 'time', 'durationMinutes', 'status', 'revision', 'label'] as const;

export interface OfflineItem {
  id: number;
  date: string;
  time: string;
  durationMinutes: number;
  status: AppointmentStatus;
  revision: number;
  /** Shortened client name, e.g. "Maria G.": enough to recognize the visit, not a full identity. */
  label: string;
}

export interface OfflineSnapshot {
  version: 1;
  /** Fingerprint of the server identity (password-derived key); never the password or the session. */
  identity: string;
  timeZone: string;
  today: string;
  tomorrow: string;
  /** Server instant (ISO) the snapshot was made. */
  generatedAt: string;
  items: OfflineItem[];
}

/** A stored snapshot, with the device time it was saved (used only for expiry). */
export interface StoredSnapshot extends OfflineSnapshot {
  syncedAt: number;
}

/** "Maria Garcia" → "Maria G."; "Cher" → "Cher". Long names are cut so no full name is kept. */
export function reducedLabel(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return 'Client';
  const first = Array.from(words[0]).slice(0, 20).join('');
  if (words.length === 1) return first;
  const initial = Array.from(words[words.length - 1])[0]?.toUpperCase() ?? '';
  return `${first} ${initial}.`;
}

const isDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
const isTime = (value: unknown): value is string => typeof value === 'string' && /^\d{2}:\d{2}$/.test(value);
const STATUSES: readonly string[] = ['scheduled', 'completed', 'canceled'];

/** Build the offline item from a full cleaning (server side). Nothing outside the allowlist is copied. */
export function toOfflineItem(appointment: Pick<Appointment, 'id' | 'date' | 'time' | 'durationMinutes' | 'status' | 'revision'> & {
  client: { name: string };
}): OfflineItem {
  return {
    id: appointment.id,
    date: appointment.date,
    time: appointment.time,
    durationMinutes: appointment.durationMinutes,
    status: appointment.status,
    revision: appointment.revision,
    label: reducedLabel(appointment.client.name),
  };
}

/**
 * Re-project anything claiming to be an offline item (browser side, before storing). Unknown fields are
 * dropped, malformed items are rejected, so a full API response can never be stored by mistake.
 */
export function sanitizeOfflineItem(value: unknown): OfflineItem | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (!Number.isInteger(v.id) || !isDate(v.date) || !isTime(v.time)) return null;
  if (!Number.isInteger(v.durationMinutes) || !Number.isInteger(v.revision)) return null;
  if (typeof v.status !== 'string' || !STATUSES.includes(v.status)) return null;
  if (typeof v.label !== 'string') return null;
  return {
    id: v.id as number,
    date: v.date,
    time: v.time,
    durationMinutes: v.durationMinutes as number,
    status: v.status as AppointmentStatus,
    revision: v.revision as number,
    label: reducedLabel(v.label),
  };
}

export function sanitizeSnapshot(value: unknown): OfflineSnapshot | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (v.version !== 1 || typeof v.identity !== 'string' || !v.identity || typeof v.timeZone !== 'string') return null;
  if (!isDate(v.today) || !isDate(v.tomorrow) || typeof v.generatedAt !== 'string' || !Array.isArray(v.items)) return null;
  const items: OfflineItem[] = [];
  for (const raw of v.items) {
    const item = sanitizeOfflineItem(raw);
    // Only today and tomorrow, never more.
    if (item && (item.date === v.today || item.date === v.tomorrow)) items.push(item);
  }
  return { version: 1, identity: v.identity, timeZone: v.timeZone, today: v.today, tomorrow: v.tomorrow, generatedAt: v.generatedAt, items };
}

export type SnapshotView =
  | { usable: true; today: string; tomorrow: string; todayItems: OfflineItem[]; tomorrowItems: OfflineItem[]; ageMs: number }
  | { usable: false; reason: 'none' | 'expired' | 'clock' };

/**
 * May the stored schedule be shown now, and which part of it? Hidden when older than OFFLINE_TTL_MS,
 * when the device clock moved backwards (it can't be trusted), and days that are already past are
 * dropped (business calendar, so every device agrees).
 */
export function viewSnapshot(snapshot: StoredSnapshot | null | undefined, nowMs: number): SnapshotView {
  if (!snapshot) return { usable: false, reason: 'none' };
  const ageMs = nowMs - snapshot.syncedAt;
  if (ageMs < -OFFLINE_CLOCK_BACK_TOLERANCE_MS) return { usable: false, reason: 'clock' };
  if (ageMs > OFFLINE_TTL_MS) return { usable: false, reason: 'expired' };
  let today: string;
  try {
    today = businessDates(snapshot.timeZone, nowMs).today;
  } catch {
    return { usable: false, reason: 'clock' };
  }
  const tomorrow = businessDates(snapshot.timeZone, nowMs).tomorrow;
  const byTime = (a: OfflineItem, b: OfflineItem) => (a.time < b.time ? -1 : a.time > b.time ? 1 : a.id - b.id);
  const todayItems = snapshot.items.filter((item) => item.date === today).sort(byTime);
  const tomorrowItems = snapshot.items.filter((item) => item.date === tomorrow).sort(byTime);
  return { usable: true, today, tomorrow, todayItems, tomorrowItems, ageMs: Math.max(0, ageMs) };
}

// ---- Queued changes ----

export const QUEUE_STATES = ['pending', 'synced', 'conflict', 'failed', 'blocked'] as const;
export type QueueState = (typeof QUEUE_STATES)[number];

export interface QueuedChange {
  /** Stable request id: the server applies this change at most once, however often it is sent. */
  requestId: string;
  appointmentId: number;
  action: 'complete';
  /** Revision of the stored copy the owner acted on. A newer server record means Conflict, never overwrite. */
  expectedRevision: number;
  /** Device time the change was made (informational only; the server stamps its own time). */
  createdAt: number;
  identity: string;
  state: QueueState;
  attempts: number;
  message?: string;
}

/** Only today's scheduled cleanings can be marked complete offline. */
export function canCompleteOffline(item: OfflineItem, today: string): boolean {
  return item.status === 'scheduled' && item.date === today;
}

/** The change already waiting for this cleaning, if any (a second tap never adds another). */
export function openChangeFor(queue: QueuedChange[], appointmentId: number): QueuedChange | undefined {
  return queue.find((change) => change.appointmentId === appointmentId && change.state === 'pending');
}

export type ReplayResult =
  | { kind: 'synced' }
  | { kind: 'conflict'; message: string }
  | { kind: 'failed'; message: string }
  | { kind: 'retry' }
  | { kind: 'stop-auth' };

/** What one replay attempt's answer means. `status` 0 = no answer (offline or lost). */
export function classifyReplay(status: number, code: string | undefined, message: string | undefined, attempts: number): ReplayResult {
  if (status >= 200 && status < 300) return { kind: 'synced' };
  if (status === 401) return { kind: 'stop-auth' };
  if (status === 409 && code === 'stale') {
    return { kind: 'conflict', message: 'Changed on another device, so this was not saved. Check the latest details.' };
  }
  if (status === 0 || status >= 500) {
    return attempts >= OFFLINE_MAX_ATTEMPTS
      ? { kind: 'failed', message: "Couldn't be sent after several tries. Please check this cleaning and mark it again." }
      : { kind: 'retry' };
  }
  return { kind: 'failed', message: message || 'Veronica could not save this change.' };
}
