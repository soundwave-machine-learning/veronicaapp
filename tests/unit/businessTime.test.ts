import { describe, expect, it } from 'vitest';
import { businessDates, COMMON_TIME_ZONES, dateInZone, isValidTimeZone, supportedTimeZones, timeInZone, timeZoneChoices } from '../../shared/businessTime';

/** Business calendar dates from exact instants (Sprint-03 received dates; used again for SUP-3 in Sprint-06). */
describe('business time zone helpers', () => {
  it('recognizes real IANA zones only', () => {
    expect(isValidTimeZone('America/Denver')).toBe(true);
    expect(isValidTimeZone('America/Phoenix')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone(42)).toBe(false);
  });

  it('the same instant is a different calendar date in two zones (no UTC rollover error)', () => {
    // 05:30 UTC on Dec 8 = 22:30 Dec 7 in Denver (UTC-7) and 00:30 Dec 8 in New York (UTC-5).
    const instant = '2026-12-08T05:30:00.000Z';
    expect(dateInZone(instant, 'America/Denver')).toBe('2026-12-07');
    expect(timeInZone(instant, 'America/Denver')).toBe('22:30');
    expect(dateInZone(instant, 'America/New_York')).toBe('2026-12-08');
    expect(timeInZone(instant, 'America/New_York')).toBe('00:30');
    expect(dateInZone(instant, 'UTC')).toBe('2026-12-08');
  });

  it('daylight-saving changes: Denver springs forward, Phoenix does not', () => {
    // 2026-03-08 09:30 UTC: Denver has just moved to MDT (UTC-6) = 03:30; Phoenix stays MST (UTC-7) = 02:30.
    expect(timeInZone('2026-03-08T09:30:00.000Z', 'America/Denver')).toBe('03:30');
    expect(timeInZone('2026-03-08T09:30:00.000Z', 'America/Phoenix')).toBe('02:30');
    // Just before midnight local on the day the clocks fall back (2026-11-01, Denver back to UTC-7).
    expect(dateInZone('2026-11-02T06:59:00.000Z', 'America/Denver')).toBe('2026-11-01');
    expect(dateInZone('2026-11-02T07:00:00.000Z', 'America/Denver')).toBe('2026-11-02');
  });

  it('year rollover and leap day', () => {
    expect(dateInZone('2027-01-01T06:59:59.000Z', 'America/Denver')).toBe('2026-12-31');
    expect(dateInZone('2027-01-01T07:00:00.000Z', 'America/Denver')).toBe('2027-01-01');
    expect(dateInZone('2028-02-29T23:30:00.000Z', 'Pacific/Honolulu')).toBe('2028-02-29');
    expect(dateInZone('2028-03-01T09:59:00.000Z', 'Pacific/Honolulu')).toBe('2028-02-29');
  });
});

describe('businessDates: one Today and Tomorrow for every device (SUP-3)', () => {
  // Each instant is late evening in Denver and already the next day in UTC and Tokyo.
  it.each([
    ['month end', '2027-05-01T04:30:00Z', '2027-04-30', '2027-05-01', '2027-05-01'],
    ['year end', '2031-01-01T05:30:00Z', '2030-12-31', '2031-01-01', '2031-01-01'],
    ['leap day', '2028-02-29T06:30:00Z', '2028-02-28', '2028-02-29', '2028-02-29'],
    ['after leap day', '2028-03-01T06:30:00Z', '2028-02-29', '2028-03-01', '2028-03-01'],
    ['spring forward (Mar 14 2027)', '2027-03-15T05:30:00Z', '2027-03-14', '2027-03-15', '2027-03-15'],
    ['fall back (Nov 7 2027)', '2027-11-08T06:30:00Z', '2027-11-07', '2027-11-08', '2027-11-08'],
  ])('%s', (_label, instant, denverToday, denverTomorrow, tokyoToday) => {
    expect(businessDates('America/Denver', instant)).toEqual({ today: denverToday, tomorrow: denverTomorrow });
    // A device in Tokyo asking for the Denver business gets the same answer as a device in Denver.
    expect(businessDates('America/Denver', new Date(instant).getTime())).toEqual({ today: denverToday, tomorrow: denverTomorrow });
    expect(businessDates('Asia/Tokyo', instant).today).toBe(tokyoToday);
  });

  it('the hour that repeats when clocks fall back stays on the same business day', () => {
    // 1:30 AM happens twice in Denver on Nov 7 2027 (07:30 and 08:30 UTC).
    expect(businessDates('America/Denver', '2027-11-07T07:30:00Z').today).toBe('2027-11-07');
    expect(businessDates('America/Denver', '2027-11-07T08:30:00Z').today).toBe('2027-11-07');
  });
});

describe('timeZoneChoices: the Settings time zone list (RC-CI correction)', () => {
  const zones = (choices: { zone: string }[]) => choices.map((c) => c.zone);
  const SUPPORTED = ['America/Boise', 'America/Chicago', 'Europe/London', 'Pacific/Honolulu', 'Africa/Abidjan'];

  it('offers UTC on the short list, and every short-list zone is a valid zone', () => {
    expect(zones(COMMON_TIME_ZONES)).toContain('UTC');
    for (const { zone } of COMMON_TIME_ZONES) expect(isValidTimeZone(zone)).toBe(true);
  });

  it('keeps the short list first and unchanged, and lists every other supported zone once, alphabetically', () => {
    const { common, other } = timeZoneChoices([], SUPPORTED);
    expect(common).toEqual(COMMON_TIME_ZONES);
    expect(zones(other)).toEqual(['Africa/Abidjan', 'America/Boise', 'Europe/London']);
  });

  it('keeps a saved uncommon zone selectable after another zone is selected and saved', () => {
    // The form started on America/Boise; the owner then picked and saved America/Chicago.
    const { other } = timeZoneChoices(['America/Boise', 'America/Chicago'], SUPPORTED);
    expect(zones(other)).toContain('America/Boise');
    // Even after a reload (nothing remembered), a zone the runtime lists is still offered.
    expect(zones(timeZoneChoices(['America/Chicago'], SUPPORTED).other)).toContain('America/Boise');
  });

  it('keeps a remembered zone the runtime does not list (an alias), once, with a readable label', () => {
    const { other } = timeZoneChoices(['US/Arizona', 'America/Argentina/Buenos_Aires', 'US/Arizona'], []);
    expect(other).toEqual([
      { zone: 'America/Argentina/Buenos_Aires', label: 'America/Argentina/Buenos Aires' },
      { zone: 'US/Arizona', label: 'US/Arizona' },
    ]);
  });

  it('always offers the zone shown, so a save never switches it silently (older browsers too)', () => {
    for (const shown of ['UTC', 'Etc/UTC', 'America/Boise', 'Pacific/Honolulu']) {
      const { common, other } = timeZoneChoices([shown], []);
      expect(zones([...common, ...other])).toContain(shown);
    }
  });

  it('reads the runtime list without throwing; the result is canonical zone names', () => {
    const list = supportedTimeZones();
    expect(Array.isArray(list)).toBe(true);
    for (const zone of list.slice(0, 50)) expect(isValidTimeZone(zone)).toBe(true);
  });
});
