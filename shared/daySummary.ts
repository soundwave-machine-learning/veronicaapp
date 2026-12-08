/**
 * Workload and money for one day's cleanings (Today screen, Sprint-01 S3 and S4).
 *
 * Rules:
 * - Canceled cleanings never count toward workload or the expected amount.
 * - "Paid" means marked Paid in Veronica, whatever the cleaning's status, so payments
 *   made in advance (Scheduled + Paid) count as paid on the cleaning's own date.
 * - These figures are always "for this day's cleanings", never "money received on this
 *   day". Money by received date (v1.1 Sprint-03) is in shared/finance.ts.
 * - Money is added up in whole cents (integers), never in floating-point dollars.
 * - Hours are the booked cleaning lengths only (no driving time).
 */
import type { Appointment } from './types.js';

type DayAppointment = Pick<Appointment, 'status' | 'paymentStatus' | 'priceCents' | 'durationMinutes'>;

export interface DaySummary {
  /** Cleanings that are not canceled. */
  total: number;
  /** Completed cleanings. */
  done: number;
  /** Scheduled cleanings still to do. */
  left: number;
  /** Booked minutes of all cleanings that are not canceled. */
  bookedMinutes: number;
  /** Booked minutes of the scheduled cleanings still to do. */
  leftMinutes: number;
  /** Prices of the cleanings that are not canceled and have a price. */
  expectedCents: number;
  /** The part of expectedCents that is marked paid. */
  paidCents: number;
  /** expectedCents - paidCents. */
  unpaidCents: number;
  /** Cleanings that are not canceled and have no price (not counted in the money). */
  unpricedCount: number;
  /** Canceled cleanings that are marked paid (a refund may be due). */
  canceledPaidCount: number;
  canceledPaidCents: number;
}

export function summarizeDay(appointments: readonly DayAppointment[]): DaySummary {
  const summary: DaySummary = {
    total: 0,
    done: 0,
    left: 0,
    bookedMinutes: 0,
    leftMinutes: 0,
    expectedCents: 0,
    paidCents: 0,
    unpaidCents: 0,
    unpricedCount: 0,
    canceledPaidCount: 0,
    canceledPaidCents: 0,
  };
  for (const a of appointments) {
    const paid = a.paymentStatus === 'paid';
    if (a.status === 'canceled') {
      if (paid) {
        summary.canceledPaidCount += 1;
        summary.canceledPaidCents += a.priceCents ?? 0;
      }
      continue;
    }
    summary.total += 1;
    summary.bookedMinutes += a.durationMinutes;
    if (a.status === 'completed') summary.done += 1;
    else {
      summary.left += 1;
      summary.leftMinutes += a.durationMinutes;
    }
    if (a.priceCents === null) {
      summary.unpricedCount += 1;
    } else {
      summary.expectedCents += a.priceCents;
      if (paid) summary.paidCents += a.priceCents;
    }
  }
  summary.unpaidCents = summary.expectedCents - summary.paidCents;
  return summary;
}

/** Rounds to the nearest 15 minutes, for "about N hours" wording (never below 15 for real work). */
export function roundToQuarterHour(minutes: number): number {
  if (minutes <= 0) return 0;
  return Math.max(15, Math.round(minutes / 15) * 15);
}

/**
 * The workload line under the day's count, or null when nothing is left.
 * "3 left · about 6 hours of cleaning" before any is done, "2 left · about 4 hours to go" after.
 * Durations are worded by the caller's formatter (e.g. formatDuration: "4 hours 30 minutes").
 */
export function workloadLine(summary: DaySummary, formatDuration: (minutes: number) => string): string | null {
  if (summary.left === 0) return null;
  const time = formatDuration(roundToQuarterHour(summary.leftMinutes));
  return summary.done === 0 ? `${summary.left} left · about ${time} of cleaning` : `${summary.left} left · about ${time} to go`;
}
