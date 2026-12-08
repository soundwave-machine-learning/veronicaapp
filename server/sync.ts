/**
 * Cross-device safety (v1.1 Sprint-06). The server's database is the only source of truth; phones and
 * computers refresh from it. Two rules keep simultaneous use safe:
 *
 * 1. Revisions (optimistic concurrency). Clients, cleanings and settings carry a `revision` that goes up
 *    by one on every change. A write may send `expectedRevision`: if the record changed in the meantime
 *    (another device saved first), nothing is written and the answer is 409 `stale` with the latest
 *    record, so the owner can look and re-apply. Nothing is ever overwritten silently. A write without
 *    `expectedRevision` (a page from before this version) keeps the old behaviour.
 *
 * 2. Request ids (idempotency). A write may send a `requestId`, chosen by the browser once per attempted
 *    change. The id, what it was for (scope) and a fingerprint of the change are stored in `request_log`
 *    inside the same transaction as the write:
 *    - the same id again for the same change (a double tap, or a retry after a lost answer, even after a
 *      server restart) does nothing more and answers with the record as it is now;
 *    - the same id for a different change is refused (409 `request_mismatch`);
 *    - entries older than 30 days are removed; after that an id counts as new.
 *    The request id is checked BEFORE the revision, so a retry of a write that did succeed is not
 *    mistaken for a conflict with itself.
 */
import { createHash } from 'node:crypto';
import type { DB } from './db.js';
import { UserError } from './errors.js';

export const REQUEST_LOG_DAYS = 30;

export class StaleError extends UserError {
  constructor(public readonly latest: unknown) {
    super('This was changed on another device. Your changes were not saved.', 409, undefined, 'stale');
  }
}

export class RequestMismatchError extends UserError {
  constructor() {
    super('That change was already sent with different details. Please try again.', 409, undefined, 'request_mismatch');
  }
}

/** A request id: any non-empty text, trimmed, at most 100 characters (browsers send a UUID). Same rule as before. */
export function readRequestId(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return value.trim().slice(0, 100);
}

/** Refuses the write when the record changed since the browser loaded it. */
export function checkRevision(current: number, expected: unknown, latest: () => unknown): void {
  if (expected === undefined || expected === null) return;
  if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 1) {
    throw new UserError('Something went wrong sending that. Please try again.', 400, undefined, 'invalid');
  }
  if (expected !== current) throw new StaleError(latest());
}

/** Stable fingerprint of a change: key order does not matter; the request id itself is left out. */
export function fingerprint(payload: unknown): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.keys(value as Record<string, unknown>)
          .filter((key) => key !== 'requestId')
          .sort()
          .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
      );
    }
    return value;
  };
  return createHash('sha256').update(JSON.stringify(canonical(payload ?? null))).digest('hex');
}

interface LogRow {
  scope: string;
  payload_hash: string;
  resource_id: number | null;
}

/**
 * Runs `run` once per request id. Must be called inside a transaction together with the write.
 * `resourceOf` names the record the write produced, so a replay can answer with it as it is now.
 */
export function onceOnly<T>(
  db: DB,
  requestId: string | null,
  scope: string,
  payload: unknown,
  run: () => T,
  resourceOf: (result: T) => number | null,
  replay: (resourceId: number | null) => T,
): T {
  if (!requestId) return run();
  const hash = fingerprint(payload);
  const previous = db.prepare('SELECT scope, payload_hash, resource_id FROM request_log WHERE request_id = ?').get(requestId) as
    | LogRow
    | undefined;
  if (previous) {
    if (previous.scope !== scope || previous.payload_hash !== hash) throw new RequestMismatchError();
    return replay(previous.resource_id);
  }
  const result = run();
  const now = new Date();
  db.prepare('INSERT INTO request_log (request_id, scope, payload_hash, resource_id, created_at) VALUES (?, ?, ?, ?, ?)').run(
    requestId,
    scope,
    hash,
    resourceOf(result),
    now.toISOString(),
  );
  const cutoff = new Date(now.getTime() - REQUEST_LOG_DAYS * 86_400_000).toISOString();
  db.prepare('DELETE FROM request_log WHERE created_at < ?').run(cutoff);
  return result;
}

/** One IMMEDIATE transaction: no other connection can write between our checks and our write. */
export function atomic<T>(db: DB, fn: () => T): T {
  return db.transaction(fn).immediate();
}
