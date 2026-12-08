/**
 * Money summaries for a day, week, month or year (v1.1 Sprint-03). Operational figures only, not accounting
 * or tax statements. All amounts are whole cents (integers).
 *
 * Definitions (see README "Money and payments"):
 * - Cleanings in the period ("service"): cleanings whose own date is in the period and that are not canceled.
 *   - Expected: the booked prices of those cleanings.
 *   - Marked paid: the part of Expected that is marked Paid (whenever the money arrived).
 *   - Still unpaid: Expected minus Marked paid (includes cleanings still ahead in the period).
 *   - No price: cleanings without a price; counted, never guessed.
 * - Money received: cleanings marked Paid whose received date (paid_on) is in the period, whatever the
 *   cleaning's own date or status. A payment in advance counts on the day it arrived; a canceled cleaning
 *   that was paid keeps counting until the owner marks it Unpaid (refund).
 * - Received date unknown: cleanings in the period marked Paid before Veronica recorded received dates.
 *   They are in Marked paid, but in no period's Money received.
 * Weeks run Sunday to Saturday, like the Calendar. Periods are business calendar dates (YYYY-MM-DD).
 */
import type { Appointment } from './types.js';
import { addDays, addMonths, endOfMonth, isValidDate, startOfMonth, startOfWeek } from './dates.js';

export const PERIODS = ['day', 'week', 'month', 'year'] as const;
export type Period = (typeof PERIODS)[number];

export const PERIOD_LABELS: Record<Period, string> = { day: 'Day', week: 'Week', month: 'Month', year: 'Year' };

export interface PeriodRange {
  period: Period;
  /** First day, inclusive. */
  from: string;
  /** Last day, inclusive. */
  to: string;
}

export function isPeriod(value: unknown): value is Period {
  return typeof value === 'string' && (PERIODS as readonly string[]).includes(value);
}

/** The day, week (Sunday–Saturday), month or year that contains `date`. */
export function periodRange(period: Period, date: string): PeriodRange {
  if (!isValidDate(date)) throw new Error(`Invalid date ${date}`);
  switch (period) {
    case 'day':
      return { period, from: date, to: date };
    case 'week': {
      const from = startOfWeek(date);
      return { period, from, to: addDays(from, 6) };
    }
    case 'month':
      return { period, from: startOfMonth(date), to: endOfMonth(date) };
    case 'year':
      return { period, from: `${date.slice(0, 4)}-01-01`, to: `${date.slice(0, 4)}-12-31` };
  }
}

/** The period `steps` periods before (negative) or after (positive) the one containing `date`. */
export function shiftPeriod(period: Period, date: string, steps: number): PeriodRange {
  const { from } = periodRange(period, date);
  switch (period) {
    case 'day':
      return periodRange(period, addDays(from, steps));
    case 'week':
      return periodRange(period, addDays(from, steps * 7));
    case 'month':
      return periodRange(period, addMonths(from, steps));
    case 'year':
      return periodRange(period, addMonths(from, steps * 12));
  }
}

type FinanceAppointment = Pick<Appointment, 'date' | 'status' | 'paymentStatus' | 'priceCents' | 'paidOn'>;

export interface FinanceSummary {
  from: string;
  to: string;
  /** Cleanings in the period that are not canceled. */
  serviceCount: number;
  expectedCents: number;
  markedPaidCents: number;
  stillUnpaidCents: number;
  /** Priced cleanings in the period that are not canceled and not paid. */
  stillUnpaidCount: number;
  /** Cleanings in the period that are not canceled and have no price. */
  unpricedCount: number;
  /** Payments whose received date is in the period. */
  receivedCount: number;
  receivedCents: number;
  /** Of those, payments for cleanings dated after the period (paid in advance). */
  receivedInAdvanceCount: number;
  receivedInAdvanceCents: number;
  /** Paid with no price: received, but no amount to add. */
  receivedUnpricedCount: number;
  /** Paid cleanings in the period (any status) whose received date is unknown (marked before v1.1). */
  unknownDateCount: number;
  unknownDateCents: number;
  /** Canceled cleanings in the period that are still marked paid (a refund may be due). */
  canceledPaidCount: number;
  canceledPaidCents: number;
}

export function summarizePeriod(appointments: readonly FinanceAppointment[], range: Pick<PeriodRange, 'from' | 'to'>): FinanceSummary {
  const { from, to } = range;
  const inRange = (date: string | null) => date !== null && date >= from && date <= to;
  const s: FinanceSummary = {
    from,
    to,
    serviceCount: 0,
    expectedCents: 0,
    markedPaidCents: 0,
    stillUnpaidCents: 0,
    stillUnpaidCount: 0,
    unpricedCount: 0,
    receivedCount: 0,
    receivedCents: 0,
    receivedInAdvanceCount: 0,
    receivedInAdvanceCents: 0,
    receivedUnpricedCount: 0,
    unknownDateCount: 0,
    unknownDateCents: 0,
    canceledPaidCount: 0,
    canceledPaidCents: 0,
  };
  for (const a of appointments) {
    const paid = a.paymentStatus === 'paid';
    const price = a.priceCents;

    // Money received, by the date it arrived.
    if (paid && inRange(a.paidOn)) {
      s.receivedCount += 1;
      if (price === null) s.receivedUnpricedCount += 1;
      else s.receivedCents += price;
      if (a.date > to) {
        s.receivedInAdvanceCount += 1;
        s.receivedInAdvanceCents += price ?? 0;
      }
    }

    // Cleanings in the period, by the cleaning's own date.
    if (!inRange(a.date)) continue;
    if (paid && a.paidOn === null) {
      s.unknownDateCount += 1;
      s.unknownDateCents += price ?? 0;
    }
    if (a.status === 'canceled') {
      if (paid) {
        s.canceledPaidCount += 1;
        s.canceledPaidCents += price ?? 0;
      }
      continue;
    }
    s.serviceCount += 1;
    if (price === null) {
      s.unpricedCount += 1;
      continue;
    }
    s.expectedCents += price;
    if (paid) s.markedPaidCents += price;
    else {
      s.stillUnpaidCents += price;
      s.stillUnpaidCount += 1;
    }
  }
  return s;
}

/**
 * One spreadsheet cell, quoted. Text that a spreadsheet would treat as a formula (starting with = + - @,
 * a tab or a carriage return) is prefixed with an apostrophe so it is shown as text, never run.
 */
export function csvCell(value: string | number | null | undefined): string {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function csvRow(values: readonly (string | number | null | undefined)[]): string {
  return values.map(csvCell).join(',');
}

/** Cents as a plain number for spreadsheets: 12345 -> "123.45". */
export function centsToDecimal(cents: number | null): string {
  if (cents === null) return '';
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
