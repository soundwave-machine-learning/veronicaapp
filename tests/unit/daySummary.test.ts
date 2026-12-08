import { describe, expect, it } from 'vitest';
import { roundToQuarterHour, summarizeDay, workloadLine } from '../../shared/daySummary';
import { formatDuration } from '../../shared/dates';
import type { AppointmentStatus, PaymentStatus } from '../../shared/types';

const cleaning = (
  status: AppointmentStatus,
  paymentStatus: PaymentStatus = 'unpaid',
  priceCents: number | null = 10000,
  durationMinutes = 120,
) => ({ status, paymentStatus, priceCents, durationMinutes });

describe('summarizeDay: workload', () => {
  it('is all zero for an empty day', () => {
    expect(summarizeDay([])).toEqual({
      total: 0, done: 0, left: 0, bookedMinutes: 0, leftMinutes: 0,
      expectedCents: 0, paidCents: 0, unpaidCents: 0, unpricedCount: 0, canceledPaidCount: 0, canceledPaidCents: 0,
    });
  });

  it('counts done and left, and never counts canceled cleanings', () => {
    const s = summarizeDay([cleaning('completed'), cleaning('scheduled'), cleaning('scheduled', 'unpaid', 10000, 90), cleaning('canceled')]);
    expect(s).toMatchObject({ total: 3, done: 1, left: 2, bookedMinutes: 330, leftMinutes: 210 });
  });
});

describe('summarizeDay: money', () => {
  it('adds expected, paid and unpaid for the day in whole cents', () => {
    const s = summarizeDay([cleaning('completed', 'paid', 9500), cleaning('scheduled', 'unpaid', 15000), cleaning('scheduled', 'unpaid', 12050)]);
    expect(s).toMatchObject({ expectedCents: 36550, paidCents: 9500, unpaidCents: 27050 });
  });

  it('counts payments made in advance (scheduled + paid) as paid', () => {
    const s = summarizeDay([cleaning('scheduled', 'paid', 12000), cleaning('scheduled', 'unpaid', 9500)]);
    expect(s).toMatchObject({ expectedCents: 21500, paidCents: 12000, unpaidCents: 9500, left: 2 });
  });

  it('leaves cleanings without a price out of the money, and counts them', () => {
    const s = summarizeDay([cleaning('scheduled', 'unpaid', null), cleaning('scheduled', 'paid', null), cleaning('scheduled', 'unpaid', 8000)]);
    expect(s).toMatchObject({ expectedCents: 8000, paidCents: 0, unpaidCents: 8000, unpricedCount: 2, left: 3 });
  });

  it('keeps canceled cleanings out of expected and paid, but reports canceled ones that were paid', () => {
    const s = summarizeDay([cleaning('canceled', 'paid', 8500), cleaning('canceled', 'unpaid', 9000), cleaning('scheduled', 'unpaid', 10000)]);
    expect(s).toMatchObject({ expectedCents: 10000, paidCents: 0, unpaidCents: 10000, canceledPaidCount: 1, canceledPaidCents: 8500, total: 1 });
  });

  it('has no floating-point rounding errors', () => {
    const s = summarizeDay([cleaning('scheduled', 'paid', 3333), cleaning('scheduled', 'paid', 3333), cleaning('scheduled', 'paid', 3334)]);
    expect(s).toMatchObject({ expectedCents: 10000, paidCents: 10000, unpaidCents: 0 });
  });
});

describe('workload wording', () => {
  it('rounds to the nearest quarter hour', () => {
    expect(roundToQuarterHour(0)).toBe(0);
    expect(roundToQuarterHour(5)).toBe(15);
    expect(roundToQuarterHour(100)).toBe(105);
    expect(roundToQuarterHour(120)).toBe(120);
    expect(roundToQuarterHour(127)).toBe(120);
    expect(roundToQuarterHour(128)).toBe(135);
  });

  it('says "of cleaning" before any cleaning is done, and "to go" after', () => {
    expect(workloadLine(summarizeDay([cleaning('scheduled'), cleaning('scheduled'), cleaning('scheduled')]), formatDuration)).toBe(
      '3 left · about 6 hours of cleaning',
    );
    expect(workloadLine(summarizeDay([cleaning('completed'), cleaning('scheduled'), cleaning('scheduled', 'unpaid', 1, 150)]), formatDuration)).toBe(
      '2 left · about 4 hours 30 minutes to go',
    );
    expect(workloadLine(summarizeDay([cleaning('scheduled', 'unpaid', 1, 60)]), formatDuration)).toBe('1 left · about 1 hour of cleaning');
  });

  it('is hidden when nothing is left (all done, all canceled, or an empty day)', () => {
    expect(workloadLine(summarizeDay([cleaning('completed'), cleaning('canceled')]), formatDuration)).toBeNull();
    expect(workloadLine(summarizeDay([cleaning('canceled')]), formatDuration)).toBeNull();
    expect(workloadLine(summarizeDay([]), formatDuration)).toBeNull();
  });
});
