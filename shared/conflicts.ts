/**
 * Double-booking protection.
 *
 * Every cleaning blocks out [start, start + duration). Two cleanings conflict
 * when those ranges overlap. Back-to-back cleanings (one ends at 12:00, the
 * next starts at 12:00) do not conflict. Canceled cleanings never conflict.
 */
import { daysBetween, MINUTES_PER_DAY, timeToMinutes } from './dates.js';

export interface TimeSlot {
  id?: number;
  date: string;
  time: string;
  durationMinutes: number;
  status?: string;
}

const EPOCH = '2000-01-01';

/** Absolute minute range so ranges crossing midnight still compare correctly. */
export function slotRange(slot: TimeSlot): [number, number] {
  const start = daysBetween(EPOCH, slot.date) * MINUTES_PER_DAY + timeToMinutes(slot.time);
  return [start, start + Math.max(1, slot.durationMinutes)];
}

export function slotsOverlap(a: TimeSlot, b: TimeSlot): boolean {
  const [aStart, aEnd] = slotRange(a);
  const [bStart, bEnd] = slotRange(b);
  return aStart < bEnd && bStart < aEnd;
}

/**
 * Existing cleanings that overlap `candidate`. Canceled cleanings and the
 * cleanings listed in `ignoreIds` (e.g. the one being moved) are skipped.
 */
export function findConflicts<T extends TimeSlot>(
  candidate: TimeSlot,
  existing: T[],
  ignoreIds: Iterable<number> = [],
): T[] {
  const ignore = new Set(ignoreIds);
  if (candidate.id !== undefined) ignore.add(candidate.id);
  return existing
    .filter((slot) => slot.status !== 'canceled')
    .filter((slot) => slot.id === undefined || !ignore.has(slot.id))
    .filter((slot) => slotsOverlap(candidate, slot))
    .sort((a, b) => slotRange(a)[0] - slotRange(b)[0]);
}

/** Start times offered in the time picker (shared with dates.timeOptions defaults): 6:00 AM to 9:00 PM. */
const PICKER_FIRST_MINUTE = 6 * 60;
const PICKER_LAST_MINUTE = 21 * 60;

/**
 * Start times to try instead of `requested`, in the order they should be offered: the later times on the
 * same day first (nearest first), then the earlier ones (nearest first). On the 15-minute grid of the time
 * picker. The caller keeps only the ones that are actually free.
 */
export function alternativeStartTimes(requested: string, step = 15): string[] {
  const asked = timeToMinutes(requested);
  const later: string[] = [];
  const earlier: string[] = [];
  for (let m = PICKER_FIRST_MINUTE; m <= PICKER_LAST_MINUTE; m += step) {
    if (m === asked) continue;
    const time = `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    (m > asked ? later : earlier).push(time);
  }
  return [...later, ...earlier.reverse()];
}

/**
 * Ids of cleanings in `appointments` that overlap another one that is not canceled. Used to show
 * "Overlaps another cleaning" wherever cleanings are listed, so a double booking (an explicit "Book It
 * Anyway", or a repeat created later) is never hidden.
 */
export function overlappingIds<T extends TimeSlot & { id: number }>(appointments: readonly T[]): Set<number> {
  const active = appointments.filter((a) => a.status !== 'canceled');
  const result = new Set<number>();
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      if (slotsOverlap(active[i], active[j])) {
        result.add(active[i].id);
        result.add(active[j].id);
      }
    }
  }
  return result;
}
