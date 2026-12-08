import type { DB } from './db.js';
import { businessDates, isValidTimeZone, systemTimeZone } from '../shared/businessTime.js';

/**
 * The business time zone (SUP-3): the zone chosen in Settings, or, until one is chosen, the server's
 * TZ (the behaviour before v1.1 Sprint-06). Every business date on the server comes from here:
 * repeat horizons, money summaries, payment dates and the backup file name.
 */
export function businessTimeZone(db?: DB): string {
  if (db) {
    const row = db.prepare('SELECT time_zone FROM settings WHERE id = 1').get() as { time_zone: string | null } | undefined;
    if (row?.time_zone && isValidTimeZone(row.time_zone)) return row.time_zone;
  }
  return systemTimeZone();
}

/** Today's business date (YYYY-MM-DD) in the business time zone. */
export function serverToday(db?: DB, instant: Date | number = Date.now()): string {
  return businessDates(businessTimeZone(db), instant).today;
}
