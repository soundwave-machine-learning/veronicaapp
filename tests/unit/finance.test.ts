import { describe, expect, it } from 'vitest';
import { centsToDecimal, csvCell, csvRow, periodRange, shiftPeriod, summarizePeriod } from '../../shared/finance';
import type { Appointment } from '../../shared/types';

/**
 * Sprint-03 money rules (F03-2, F03-3). Every expected figure below was worked out by hand from the
 * fixture, not by calling the code under test. Fictional data only.
 */
type Row = Pick<Appointment, 'date' | 'status' | 'paymentStatus' | 'priceCents' | 'paidOn'>;
const row = (date: string, status: Row['status'], paymentStatus: Row['paymentStatus'], priceCents: number | null, paidOn: string | null = null): Row => ({
  date,
  status,
  paymentStatus,
  priceCents,
  paidOn,
});

describe('periodRange and shiftPeriod (business calendar dates)', () => {
  it('day, week (Sunday to Saturday), month and year', () => {
    // 2026-12-09 is a Wednesday.
    expect(periodRange('day', '2026-12-09')).toEqual({ period: 'day', from: '2026-12-09', to: '2026-12-09' });
    expect(periodRange('week', '2026-12-09')).toEqual({ period: 'week', from: '2026-12-06', to: '2026-12-12' });
    expect(periodRange('month', '2026-12-09')).toEqual({ period: 'month', from: '2026-12-01', to: '2026-12-31' });
    expect(periodRange('year', '2026-12-09')).toEqual({ period: 'year', from: '2026-01-01', to: '2026-12-31' });
  });

  it('leap years: February has 29 days in 2028, 28 in 2026 and 2100', () => {
    expect(periodRange('month', '2028-02-10').to).toBe('2028-02-29');
    expect(periodRange('month', '2026-02-10').to).toBe('2026-02-28');
    expect(periodRange('month', '2100-02-10').to).toBe('2100-02-28');
    expect(periodRange('day', '2028-02-29')).toMatchObject({ from: '2028-02-29', to: '2028-02-29' });
    expect(shiftPeriod('day', '2028-02-29', 1).from).toBe('2028-03-01');
    expect(shiftPeriod('year', '2028-02-29', 1)).toMatchObject({ from: '2029-01-01', to: '2029-12-31' });
  });

  it('weeks and months across the year boundary', () => {
    // 2026-12-31 is a Thursday: its week runs Sunday 2026-12-27 to Saturday 2027-01-02.
    expect(periodRange('week', '2026-12-31')).toMatchObject({ from: '2026-12-27', to: '2027-01-02' });
    expect(periodRange('week', '2027-01-01')).toMatchObject({ from: '2026-12-27', to: '2027-01-02' });
    expect(shiftPeriod('month', '2026-12-15', 1)).toMatchObject({ from: '2027-01-01', to: '2027-01-31' });
    expect(shiftPeriod('month', '2027-01-31', -1)).toMatchObject({ from: '2026-12-01', to: '2026-12-31' });
    expect(shiftPeriod('day', '2026-12-31', 1).from).toBe('2027-01-01');
    expect(shiftPeriod('week', '2026-12-31', -1)).toMatchObject({ from: '2026-12-20', to: '2026-12-26' });
  });

  it('a week containing a daylight-saving change still has seven calendar days', () => {
    // US clocks change on 2026-03-08 and 2026-11-01. Periods are calendar dates, so the change cannot shift them.
    expect(periodRange('week', '2026-03-08')).toMatchObject({ from: '2026-03-08', to: '2026-03-14' });
    expect(periodRange('week', '2026-11-03')).toMatchObject({ from: '2026-11-01', to: '2026-11-07' });
  });

  it('rejects a malformed date', () => {
    expect(() => periodRange('month', '2026-02-30')).toThrow();
    expect(() => periodRange('day', 'tomorrow')).toThrow();
  });
});

describe('summarizePeriod (December 2026)', () => {
  const december = { from: '2026-12-01', to: '2026-12-31' };
  const fixture: Row[] = [
    row('2026-12-02', 'completed', 'paid', 12000, '2026-12-02'), // A: paid on the day
    row('2026-12-03', 'completed', 'paid', 9550, '2026-12-10'), // B: paid late, still December
    row('2026-12-04', 'completed', 'unpaid', 15000), // C: outstanding
    row('2026-12-05', 'scheduled', 'unpaid', null), // D: no price
    row('2026-12-06', 'canceled', 'unpaid', 8000), // E: canceled, never counted
    row('2026-12-07', 'canceled', 'paid', 11000, '2026-12-01'), // F: canceled but paid: received until reversed
    row('2027-01-05', 'scheduled', 'paid', 13000, '2026-12-20'), // G: January cleaning paid in December (advance)
    row('2026-11-28', 'completed', 'paid', 7000, '2026-12-01'), // H: November cleaning paid in December (late)
    row('2026-12-08', 'completed', 'paid', 10000, null), // I: paid before dates were recorded (unknown)
    row('2026-12-30', 'scheduled', 'unpaid', 12500), // J: still ahead this month
    row('2026-11-15', 'completed', 'paid', 99999, '2026-11-15'), // K: entirely outside December
    row('2026-12-09', 'completed', 'paid', null, '2026-12-09'), // L: paid, but no price
  ];
  const s = summarizePeriod(fixture, december);

  it('cleanings in the period exclude canceled ones; no-price cleanings are counted separately', () => {
    // Not canceled and dated in December: A B C D I J L = 7. Priced: A B C I J = 120.00+95.50+150.00+100.00+125.00.
    expect(s.serviceCount).toBe(7);
    expect(s.unpricedCount).toBe(2); // D, L
    expect(s.expectedCents).toBe(59050);
    expect(s.markedPaidCents).toBe(31550); // A + B + I
    expect(s.stillUnpaidCents).toBe(27500); // C + J
    expect(s.stillUnpaidCount).toBe(2);
    expect(s.markedPaidCents + s.stillUnpaidCents).toBe(s.expectedCents);
  });

  it('money received is by received date, including advance, late and canceled-but-paid payments', () => {
    // Received in December: A(120.00) B(95.50) F(110.00) G(130.00) H(70.00) L(no price). I has no date.
    expect(s.receivedCount).toBe(6);
    expect(s.receivedCents).toBe(52550);
    expect(s.receivedUnpricedCount).toBe(1);
    expect(s.receivedInAdvanceCount).toBe(1);
    expect(s.receivedInAdvanceCents).toBe(13000);
  });

  it('unknown received dates and canceled-but-paid are reported, never hidden', () => {
    expect(s.unknownDateCount).toBe(1);
    expect(s.unknownDateCents).toBe(10000);
    expect(s.canceledPaidCount).toBe(1);
    expect(s.canceledPaidCents).toBe(11000);
  });

  it('a reversal (marked unpaid) removes the payment from money received', () => {
    const reversed = fixture.map((r, i) => (i === 5 ? row(r.date, r.status, 'unpaid', r.priceCents) : r));
    const after = summarizePeriod(reversed, december);
    expect(after.receivedCents).toBe(52550 - 11000);
    expect(after.canceledPaidCount).toBe(0);
  });

  it('the same payments split by day add up to the month (no double counting)', () => {
    let received = 0;
    let expected = 0;
    for (let d = 1; d <= 31; d++) {
      const date = `2026-12-${String(d).padStart(2, '0')}`;
      const daily = summarizePeriod(fixture, { from: date, to: date });
      received += daily.receivedCents;
      expected += daily.expectedCents;
    }
    expect(received).toBe(s.receivedCents);
    expect(expected).toBe(s.expectedCents);
  });

  it('an advance payment appears in the received range but not in that day\'s cleanings', () => {
    const day = summarizePeriod(fixture, { from: '2026-12-20', to: '2026-12-20' });
    expect(day.receivedCents).toBe(13000);
    expect(day.expectedCents).toBe(0);
    expect(day.serviceCount).toBe(0);
  });

  it('cents never drift: many odd amounts add up exactly', () => {
    const many = Array.from({ length: 1000 }, (_, i) => row('2026-12-15', 'completed', 'paid', 1999 + (i % 3), '2026-12-15'));
    // 334 x 19.99 + 333 x 20.00 + 333 x 20.01 = 6676.66 + 6660.00 + 6663.33 = 19999.99
    expect(summarizePeriod(many, december).receivedCents).toBe(1999999);
  });
});

describe('CSV cells', () => {
  it('quotes every field and doubles quotes', () => {
    expect(csvCell('He said "hi", then left')).toBe('"He said ""hi"", then left"');
    expect(csvCell(null)).toBe('""');
    expect(csvRow(['a', 1, null])).toBe('"a","1",""');
  });

  it('neutralizes text a spreadsheet would run as a formula', () => {
    for (const evil of ['=HYPERLINK("http://x.test","click")', '+1+1', '-2+3', '@SUM(A1)', '\t=1', '\r=1']) {
      expect(csvCell(evil).startsWith(`"'`)).toBe(true);
    }
    expect(csvCell('Maria Johnson')).toBe('"Maria Johnson"');
  });

  it('formats cents as plain decimals', () => {
    expect(centsToDecimal(12345)).toBe('123.45');
    expect(centsToDecimal(5)).toBe('0.05');
    expect(centsToDecimal(0)).toBe('0.00');
    expect(centsToDecimal(null)).toBe('');
  });
});
