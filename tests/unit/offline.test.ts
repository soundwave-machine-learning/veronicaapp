import { describe, expect, it } from 'vitest';
import {
  canCompleteOffline,
  classifyReplay,
  OFFLINE_CLOCK_BACK_TOLERANCE_MS,
  OFFLINE_ITEM_FIELDS,
  OFFLINE_MAX_ATTEMPTS,
  OFFLINE_TTL_MS,
  openChangeFor,
  reducedLabel,
  sanitizeSnapshot,
  toOfflineItem,
  viewSnapshot,
  type QueuedChange,
  type StoredSnapshot,
} from '../../shared/offline';

/** Sprint-07 offline rules: what may be stored, for how long, and what a replay answer means. */

describe('reducedLabel: enough to recognize the visit, never the full name', () => {
  it.each([
    ['Maria Garcia', 'Maria G.'],
    ['  ana   de la cruz ', 'ana C.'],
    ['Cher', 'Cher'],
    ['Zoë Ångström', 'Zoë Å.'],
    ['', 'Client'],
    ['Bartholomew-Maximilian-Fitzgerald Ng', 'Bartholomew-Maximili N.'],
  ])('%j → %j', (name, label) => {
    expect(reducedLabel(name)).toBe(label);
  });
});

describe('toOfflineItem / sanitizeSnapshot: the allowlist', () => {
  const full = {
    id: 7,
    clientId: 3,
    date: '2031-01-02',
    time: '09:00',
    durationMinutes: 120,
    priceCents: 14000,
    notes: 'Gate code 4417',
    status: 'scheduled' as const,
    paymentStatus: 'unpaid',
    revision: 4,
    client: { id: 3, name: 'Olivia Offlineton', phone: '555-010-0177', address: '742 Fictional Lane', notes: 'Key under the pot' },
  };

  it('copies only the allowed fields from a full cleaning', () => {
    const item = toOfflineItem(full);
    expect(Object.keys(item).sort()).toEqual([...OFFLINE_ITEM_FIELDS].sort());
    expect(item.label).toBe('Olivia O.');
    expect(JSON.stringify(item)).not.toMatch(/4417|pot|Lane|555|14000|Offlineton/);
  });

  it('re-projects a whole response before storing: unknown fields dropped, other days and bad items refused', () => {
    const snapshot = sanitizeSnapshot({
      version: 1,
      identity: 'abc',
      timeZone: 'America/Denver',
      today: '2031-01-02',
      tomorrow: '2031-01-03',
      generatedAt: '2031-01-02T17:00:00Z',
      extra: 'session=secret',
      items: [
        { ...full, label: 'Olivia Offlineton' },
        { ...full, id: 8, date: '2031-01-09', label: 'Later L.' },
        { ...full, id: 9, status: 'deleted', label: 'Bad B.' },
        { id: 10, date: '2031-01-03', time: '9am', durationMinutes: 60, status: 'scheduled', revision: 1, label: 'Bad T.' },
        null,
      ],
    });
    expect(snapshot).not.toBeNull();
    expect(Object.keys(snapshot!)).not.toContain('extra');
    expect(snapshot!.items).toHaveLength(1);
    expect(snapshot!.items[0]).toEqual({ id: 7, date: '2031-01-02', time: '09:00', durationMinutes: 120, status: 'scheduled', revision: 4, label: 'Olivia O.' });
  });

  it('refuses something that is not a snapshot', () => {
    expect(sanitizeSnapshot(null)).toBeNull();
    expect(sanitizeSnapshot({ version: 2 })).toBeNull();
    expect(sanitizeSnapshot({ version: 1, identity: '', timeZone: 'UTC', today: '2031-01-02', tomorrow: '2031-01-03', generatedAt: 'x', items: [] })).toBeNull();
  });
});

describe('viewSnapshot: lifetime, clock and business calendar (O07-2)', () => {
  const syncedAt = Date.parse('2031-01-02T17:00:00Z'); // 10:00 Jan 2 in Denver
  const stored: StoredSnapshot = {
    version: 1,
    identity: 'abc',
    timeZone: 'America/Denver',
    today: '2031-01-02',
    tomorrow: '2031-01-03',
    generatedAt: '2031-01-02T17:00:00Z',
    syncedAt,
    items: [
      { id: 2, date: '2031-01-02', time: '13:00', durationMinutes: 60, status: 'scheduled', revision: 1, label: 'B B.' },
      { id: 1, date: '2031-01-02', time: '09:00', durationMinutes: 60, status: 'completed', revision: 2, label: 'A A.' },
      { id: 3, date: '2031-01-03', time: '10:00', durationMinutes: 90, status: 'scheduled', revision: 1, label: 'C C.' },
    ],
  };

  it('shows today and tomorrow in time order while fresh', () => {
    const view = viewSnapshot(stored, syncedAt + 60_000);
    expect(view.usable).toBe(true);
    if (!view.usable) return;
    expect(view.todayItems.map((i) => i.id)).toEqual([1, 2]);
    expect(view.tomorrowItems.map((i) => i.id)).toEqual([3]);
    expect(view.ageMs).toBe(60_000);
  });

  it('after business midnight, yesterday is dropped and the old tomorrow becomes today', () => {
    const view = viewSnapshot(stored, Date.parse('2031-01-03T08:00:00Z')); // 01:00 Jan 3 Denver
    expect(view.usable && view.todayItems.map((i) => i.id)).toEqual([3]);
    expect(view.usable && view.tomorrowItems).toEqual([]);
  });

  it('uses the business zone, not the device zone, for the day boundary', () => {
    // 06:30 UTC Jan 3 is still Jan 2 in Denver (23:30), although it is already Jan 3 in most of the world.
    const view = viewSnapshot(stored, Date.parse('2031-01-03T06:30:00Z'));
    expect(view.usable && view.today).toBe('2031-01-02');
  });

  it('expires 24 hours after the last update', () => {
    expect(viewSnapshot(stored, syncedAt + OFFLINE_TTL_MS).usable).toBe(true);
    expect(viewSnapshot(stored, syncedAt + OFFLINE_TTL_MS + 1)).toEqual({ usable: false, reason: 'expired' });
  });

  it('hides the data when the clock moved backwards (it cannot be trusted)', () => {
    expect(viewSnapshot(stored, syncedAt - OFFLINE_CLOCK_BACK_TOLERANCE_MS).usable).toBe(true);
    expect(viewSnapshot(stored, syncedAt - OFFLINE_CLOCK_BACK_TOLERANCE_MS - 1)).toEqual({ usable: false, reason: 'clock' });
  });

  it('nothing stored: nothing shown', () => {
    expect(viewSnapshot(null, syncedAt)).toEqual({ usable: false, reason: 'none' });
  });
});

describe('queue rules (O07-3)', () => {
  const change = (over: Partial<QueuedChange>): QueuedChange => ({
    requestId: 'r1',
    appointmentId: 1,
    action: 'complete',
    expectedRevision: 1,
    createdAt: 0,
    identity: 'abc',
    state: 'pending',
    attempts: 0,
    ...over,
  });

  it('only today’s scheduled cleanings can be completed offline', () => {
    const item = { id: 1, date: '2031-01-02', time: '09:00', durationMinutes: 60, status: 'scheduled' as const, revision: 1, label: 'A' };
    expect(canCompleteOffline(item, '2031-01-02')).toBe(true);
    expect(canCompleteOffline(item, '2031-01-01')).toBe(false);
    expect(canCompleteOffline({ ...item, status: 'completed' }, '2031-01-02')).toBe(false);
  });

  it('a second tap finds the change already waiting', () => {
    const queue = [change({ appointmentId: 1 }), change({ requestId: 'r2', appointmentId: 2, state: 'synced' })];
    expect(openChangeFor(queue, 1)?.requestId).toBe('r1');
    expect(openChangeFor(queue, 2)).toBeUndefined();
  });
});

describe('classifyReplay: what a server answer means (O07-4)', () => {
  it('confirmed only by a 2xx', () => {
    expect(classifyReplay(200, undefined, undefined, 1)).toEqual({ kind: 'synced' });
  });
  it('stale is a conflict, never an overwrite', () => {
    expect(classifyReplay(409, 'stale', 'x', 1).kind).toBe('conflict');
  });
  it('401 stops the replay and keeps the queue', () => {
    expect(classifyReplay(401, 'unauthorized', 'Please sign in.', 1)).toEqual({ kind: 'stop-auth' });
  });
  it('no answer or a server error retries, bounded', () => {
    expect(classifyReplay(0, 'offline', undefined, 1)).toEqual({ kind: 'retry' });
    expect(classifyReplay(503, undefined, undefined, OFFLINE_MAX_ATTEMPTS - 1)).toEqual({ kind: 'retry' });
    expect(classifyReplay(0, 'offline', undefined, OFFLINE_MAX_ATTEMPTS).kind).toBe('failed');
  });
  it('other refusals fail with the server’s own words', () => {
    expect(classifyReplay(409, 'request_mismatch', 'Different change', 1)).toEqual({ kind: 'failed', message: 'Different change' });
    expect(classifyReplay(404, undefined, 'We could not find that cleaning.', 1)).toEqual({ kind: 'failed', message: 'We could not find that cleaning.' });
  });
});
