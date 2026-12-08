import { addDays } from './dates.js';

/**
 * The business's own calendar (v1.1). Dates such as "the day a payment was received" or "today's
 * cleanings" belong to the business's time zone (an IANA name like "America/Denver"), not to the
 * device's or the server's clock. These helpers turn an exact instant into that calendar date.
 */

/** True for a real IANA time zone name that this JavaScript runtime understands. */
export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
    return true;
  } catch {
    return false;
  }
}

/** The runtime's own zone (the server's TZ, or the device's), used when no business zone is set. */
export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** Calendar date (YYYY-MM-DD) of `instant` in `timeZone`. */
export function dateInZone(instant: Date | number | string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * THE one place business dates come from (SUP-3), on the server and in every browser: "today" and
 * "tomorrow" in the business time zone at a given instant. Two devices in different zones at the same
 * moment get the same answer, because the zone is the business's, not the device's.
 */
export function businessDates(timeZone: string, instant: Date | number | string = Date.now()): { today: string; tomorrow: string } {
  const today = dateInZone(instant, timeZone);
  return { today, tomorrow: addDays(today, 1) };
}

/** Wall-clock time (HH:MM, 24-hour) of `instant` in `timeZone`. */
export function timeInZone(instant: Date | number | string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(instant));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('hour')}:${get('minute')}`;
}

/** Short list offered in Settings; any valid IANA zone is accepted by the server. */
export const COMMON_TIME_ZONES: { zone: string; label: string }[] = [
  { zone: 'America/New_York', label: 'Eastern (New York)' },
  { zone: 'America/Chicago', label: 'Central (Chicago)' },
  { zone: 'America/Denver', label: 'Mountain (Denver)' },
  { zone: 'America/Phoenix', label: 'Arizona (Phoenix, no daylight saving)' },
  { zone: 'America/Los_Angeles', label: 'Pacific (Los Angeles)' },
  { zone: 'America/Anchorage', label: 'Alaska (Anchorage)' },
  { zone: 'Pacific/Honolulu', label: 'Hawaii (Honolulu)' },
  { zone: 'UTC', label: 'UTC (Coordinated Universal Time)' },
];

export interface TimeZoneChoice {
  zone: string;
  label: string;
}

/**
 * Every time zone this runtime can list (canonical IANA names, without aliases such as "US/Arizona" or
 * "UTC"). Empty where the runtime cannot list them (browsers from before 2022).
 */
export function supportedTimeZones(): string[] {
  const list = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  try {
    return typeof list === 'function' ? list('timeZone') : [];
  } catch {
    return [];
  }
}

/**
 * The Settings list (RC-CI). The short list comes first. "Other" holds, once each and in alphabetical
 * order, every zone the runtime lists plus every zone the screen has used (`remembered`: the saved zone,
 * the zone in use, the one selected), so a valid zone never disappears from the list because another one
 * was selected or saved, and the zone shown is always one of the choices (a save never switches it
 * silently). Zones the runtime does not list (aliases) stay available while they are remembered.
 */
export function timeZoneChoices(remembered: readonly string[], supported: readonly string[] = []): {
  common: TimeZoneChoice[];
  other: TimeZoneChoice[];
} {
  const isCommon = (zone: string) => COMMON_TIME_ZONES.some((z) => z.zone === zone);
  const other = [...new Set([...remembered, ...supported])]
    .filter((zone) => zone && !isCommon(zone))
    .sort((a, b) => a.localeCompare(b, 'en'))
    .map((zone) => ({ zone, label: zone.replace(/_/g, ' ') }));
  return { common: COMMON_TIME_ZONES, other };
}
