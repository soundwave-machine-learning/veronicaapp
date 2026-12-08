/**
 * Money summaries and the CSV export (v1.1 Sprint-03). The arithmetic lives in shared/finance.ts; this file
 * reads the period's cleanings and shapes the response.
 *
 * Privacy: the summary and CSV carry only the client's name, the cleaning date and status, the price and the
 * payment details. Never addresses, phone numbers, client notes, preferences or cleaning notes.
 */
import type { DB } from './db.js';
import type { Appointment } from '../shared/types.js';
import { STATUS_LABELS } from '../shared/types.js';
import { isValidDate } from '../shared/dates.js';
import {
  centsToDecimal,
  csvRow,
  isPeriod,
  periodRange,
  summarizePeriod,
  type FinanceSummary,
  type Period,
  type PeriodRange,
} from '../shared/finance.js';
import { UserError } from './errors.js';
import { listForFinance } from './appointments.js';
import { serverToday } from './time.js';

/** One cleaning as it appears in a money report (no private details). */
export interface FinanceLine {
  appointmentId: number;
  date: string;
  time: string;
  clientName: string;
  status: Appointment['status'];
  priceCents: number | null;
  paymentStatus: Appointment['paymentStatus'];
  paidOn: string | null;
  /** The cleaning's own date is in the period (canceled ones included, marked by status). */
  inPeriod: boolean;
  /** The payment was received in the period. */
  receivedInPeriod: boolean;
}

export interface FinanceReport {
  range: PeriodRange;
  /** Business date the server used for "today". */
  today: string;
  summary: FinanceSummary;
  lines: FinanceLine[];
}

export function readRange(periodInput: unknown, dateInput: unknown, today: string = serverToday()): PeriodRange {
  const period: Period = periodInput === undefined || periodInput === '' ? 'month' : (periodInput as Period);
  if (!isPeriod(period)) throw new UserError('Please choose a day, week, month or year.', 400, 'period');
  const date = dateInput === undefined || dateInput === '' ? today : dateInput;
  if (!isValidDate(date)) throw new UserError('That date does not look right.', 400, 'date');
  return periodRange(period, date);
}

export function financeReport(db: DB, range: PeriodRange): FinanceReport {
  const appointments = listForFinance(db, range.from, range.to);
  const inRange = (date: string | null) => date !== null && date >= range.from && date <= range.to;
  return {
    range,
    today: serverToday(db),
    summary: summarizePeriod(appointments, range),
    lines: appointments.map((a) => ({
      appointmentId: a.id,
      date: a.date,
      time: a.time,
      clientName: a.client.name,
      status: a.status,
      priceCents: a.priceCents,
      paymentStatus: a.paymentStatus,
      paidOn: a.paidOn,
      inPeriod: inRange(a.date),
      receivedInPeriod: a.paymentStatus === 'paid' && inRange(a.paidOn),
    })),
  };
}

/** The period as a CSV file: a short heading, the totals, then one row per cleaning. */
export function financeCsv(report: FinanceReport): string {
  const { range, summary: s } = report;
  const rows: string[] = [
    csvRow(['Veronica money summary (operational summary, not a tax statement)']),
    csvRow(['Period', `${range.from} to ${range.to}`]),
    csvRow(['Money received (by received date)', centsToDecimal(s.receivedCents), `${s.receivedCount} payments`]),
    csvRow(['Expected for cleanings in this period', centsToDecimal(s.expectedCents), `${s.serviceCount} cleanings`]),
    csvRow(['Marked paid', centsToDecimal(s.markedPaidCents)]),
    csvRow(['Still unpaid', centsToDecimal(s.stillUnpaidCents), `${s.stillUnpaidCount} cleanings`]),
    csvRow(['Cleanings with no price (not counted)', s.unpricedCount]),
    csvRow(['Paid, received date unknown (marked before dates were recorded)', s.unknownDateCount, centsToDecimal(s.unknownDateCents)]),
    csvRow(['Canceled but still marked paid', s.canceledPaidCount, centsToDecimal(s.canceledPaidCents)]),
    '',
    csvRow(['Cleaning date', 'Time', 'Client', 'Status', 'Price', 'Payment', 'Received on', 'Cleaning in period', 'Received in period']),
  ];
  for (const line of report.lines) {
    rows.push(
      csvRow([
        line.date,
        line.time,
        line.clientName,
        STATUS_LABELS[line.status],
        centsToDecimal(line.priceCents),
        line.paymentStatus === 'paid' ? 'Paid' : 'Unpaid',
        line.paymentStatus === 'paid' ? (line.paidOn ?? 'Unknown') : '',
        line.inPeriod ? 'Yes' : 'No',
        line.receivedInPeriod ? 'Yes' : 'No',
      ]),
    );
  }
  // CRLF line endings and a byte-order mark so spreadsheet programs open it correctly (accents included).
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}
