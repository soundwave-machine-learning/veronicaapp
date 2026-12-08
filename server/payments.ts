/**
 * Payments (v1.1 Sprint-03): marking a cleaning paid or unpaid, the date the money arrived, and a simple
 * history of those changes.
 *
 * Rules:
 * - Marking paid records the received date the owner confirms (default: today, the business date) and the
 *   exact instant it was recorded. A received date in the future is refused.
 * - Payments marked before v1.1 have no received date. It stays unknown until the owner enters one; it is
 *   never filled in from the cleaning date or the upgrade date.
 * - Marking unpaid (a mistake or a refund) clears the received date, so the payment leaves Money received,
 *   and logs an "unpaid" event with the old date and amount, so it stays traceable.
 * - Retrying the same request (same requestId) changes nothing the second time. Repeating "paid" on a
 *   cleaning already paid on that date changes nothing. Marking paid with a DIFFERENT date when it is
 *   already paid is refused (409): another screen changed it, and the owner must correct it explicitly.
 * - A date correction states the date it expects to replace; if that changed meanwhile it is refused (409),
 *   so two screens never silently overwrite each other.
 */
import type { DB } from './db.js';
import type { Appointment, PaymentEvent, PaymentEventKind, PaymentStatus } from '../shared/types.js';
import { PAYMENT_STATUSES } from '../shared/types.js';
import { checkDate } from '../shared/validation.js';
import { need, UserError } from './errors.js';
import { getAppointment } from './appointments.js';
import { serverToday } from './time.js';
import { checkRevision, readRequestId } from './sync.js';

/** Earliest received date accepted (protects against typos such as 0226). */
export const EARLIEST_PAYMENT_DATE = '2000-01-01';

interface EventRow {
  id: number;
  appointment_id: number | null;
  kind: PaymentEventKind;
  paid_on: string | null;
  previous_paid_on: string | null;
  amount_cents: number | null;
  created_at: string;
}

function rowToEvent(row: EventRow): PaymentEvent {
  return {
    id: row.id,
    appointmentId: row.appointment_id,
    kind: row.kind,
    paidOn: row.paid_on,
    previousPaidOn: row.previous_paid_on,
    amountCents: row.amount_cents,
    createdAt: row.created_at,
  };
}


/** A received date: a real calendar date, not in the future (business date), not absurdly old. */
export function checkPaidOn(value: unknown, today: string = serverToday()): string {
  const date = need(checkDate(value), 'paidOn');
  if (date > today) throw new UserError('The payment date cannot be in the future.', 400, 'paidOn', 'invalid');
  if (date < EARLIEST_PAYMENT_DATE) throw new UserError('That payment date does not look right.', 400, 'paidOn', 'invalid');
  return date;
}

function alreadyApplied(db: DB, requestId: string | null): boolean {
  if (!requestId) return false;
  return Boolean(db.prepare('SELECT 1 FROM payment_events WHERE request_id = ?').get(requestId));
}

function logEvent(
  db: DB,
  appointment: Appointment,
  kind: PaymentEventKind,
  paidOn: string | null,
  previousPaidOn: string | null,
  requestId: string | null,
  stamp: string,
) {
  db.prepare(
    `INSERT INTO payment_events (appointment_id, client_id, service_date, kind, paid_on, previous_paid_on, amount_cents, request_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(appointment.id, appointment.clientId, appointment.date, kind, paidOn, previousPaidOn, appointment.priceCents, requestId, stamp);
}

/** Mark a cleaning paid (with the date the money arrived) or unpaid. */
export function recordPayment(db: DB, id: number, input: Record<string, unknown>): Appointment {
  const status = input.paymentStatus;
  if (!PAYMENT_STATUSES.includes(status as PaymentStatus)) {
    throw new UserError('Please choose Paid or Unpaid.', 400, 'paymentStatus');
  }
  const requestId = readRequestId(input.requestId);
  const hasDate = input.paidOn !== undefined && input.paidOn !== null && input.paidOn !== '';
  if (status === 'unpaid' && hasDate) throw new UserError('A payment date only goes with Paid.', 400, 'paidOn');
  const today = serverToday(db);
  const paidOn = status === 'paid' ? (hasDate ? checkPaidOn(input.paidOn, today) : today) : null;

  return db.transaction(() => {
    const existing = getAppointment(db, id);
    if (alreadyApplied(db, requestId)) return existing;
    const stamp = new Date().toISOString();
    // Asking for the state it is already in changes nothing, so it needs no revision check; any real
    // change from an out-of-date screen is refused below.
    const changes = status === 'paid' ? existing.paymentStatus !== 'paid' : existing.paymentStatus !== 'unpaid';
    if (changes) checkRevision(existing.revision, input.expectedRevision, () => existing);

    if (status === 'paid') {
      if (existing.paymentStatus === 'paid') {
        // Same request repeated (or a legacy payment with no date asked to be paid "today"): nothing to do.
        if (!hasDate || existing.paidOn === paidOn) return existing;
        throw new UserError(
          existing.paidOn
            ? 'This cleaning is already marked paid with a different date. Use Change date to correct it.'
            : 'This cleaning is already marked paid. Use Change date to add the date it was received.',
          409,
          'paidOn',
          'already_paid',
        );
      }
      db.prepare(`UPDATE appointments SET payment_status = 'paid', paid_on = ?, paid_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`).run(
        paidOn,
        stamp,
        stamp,
        id,
      );
      logEvent(db, existing, 'paid', paidOn, null, requestId, stamp);
      return getAppointment(db, id);
    }

    if (existing.paymentStatus === 'unpaid') return existing;
    db.prepare(`UPDATE appointments SET payment_status = 'unpaid', paid_on = NULL, paid_at = NULL, updated_at = ?, revision = revision + 1 WHERE id = ?`).run(
      stamp,
      id,
    );
    logEvent(db, existing, 'unpaid', null, existing.paidOn, requestId, stamp);
    return getAppointment(db, id);
  })();
}

/** Correct (or, for a payment marked before v1.1, add) the date the money arrived. */
export function correctPaymentDate(db: DB, id: number, input: Record<string, unknown>): Appointment {
  const paidOn = checkPaidOn(input.paidOn, serverToday(db));
  const requestId = readRequestId(input.requestId);
  const checkExpected = 'expectedPaidOn' in input;
  const expected = input.expectedPaidOn === '' || input.expectedPaidOn === undefined ? null : input.expectedPaidOn;

  return db.transaction(() => {
    const existing = getAppointment(db, id);
    if (alreadyApplied(db, requestId)) return existing;
    if (existing.paymentStatus !== 'paid') {
      throw new UserError('This cleaning is not marked paid. Mark it paid first.', 409, 'paidOn', 'not_paid');
    }
    if (checkExpected && existing.paidOn !== expected) {
      throw new UserError(
        'The payment date was changed on another screen. Please check it and try again.',
        409,
        'paidOn',
        'stale',
      );
    }
    if (existing.paidOn === paidOn) return existing;
    checkRevision(existing.revision, input.expectedRevision, () => existing);
    const stamp = new Date().toISOString();
    // paid_at stays the instant the payment was first recorded.
    db.prepare('UPDATE appointments SET paid_on = ?, updated_at = ?, revision = revision + 1 WHERE id = ?').run(paidOn, stamp, id);
    logEvent(db, existing, 'date_changed', paidOn, existing.paidOn, requestId, stamp);
    return getAppointment(db, id);
  })();
}

/** Payment history of one cleaning, oldest first. */
export function listPaymentEvents(db: DB, id: number): PaymentEvent[] {
  getAppointment(db, id);
  return (db.prepare('SELECT * FROM payment_events WHERE appointment_id = ? ORDER BY id').all(id) as EventRow[]).map(rowToEvent);
}

/** Older call style (scripts and tests): mark paid today or unpaid. */
export function setPaymentStatus(db: DB, id: number, value: unknown): Appointment {
  return recordPayment(db, id, { paymentStatus: value });
}
