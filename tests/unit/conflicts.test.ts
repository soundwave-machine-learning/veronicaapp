import { describe, expect, it } from 'vitest';
import { findConflicts, slotsOverlap } from '../../shared/conflicts';

const maria = { id: 1, date: '2026-09-29', time: '10:00', durationMinutes: 120, status: 'scheduled' };

describe('conflict detection', () => {
  it('finds overlapping cleanings', () => {
    expect(findConflicts({ date: '2026-09-29', time: '11:00', durationMinutes: 120 }, [maria])).toEqual([maria]);
    expect(findConflicts({ date: '2026-09-29', time: '09:00', durationMinutes: 120 }, [maria])).toEqual([maria]);
    expect(findConflicts({ date: '2026-09-29', time: '10:30', durationMinutes: 30 }, [maria])).toEqual([maria]);
  });

  it('allows back-to-back cleanings', () => {
    expect(findConflicts({ date: '2026-09-29', time: '12:00', durationMinutes: 120 }, [maria])).toEqual([]);
    expect(findConflicts({ date: '2026-09-29', time: '08:00', durationMinutes: 120 }, [maria])).toEqual([]);
  });

  it('ignores other days, canceled cleanings and the cleaning being moved', () => {
    expect(findConflicts({ date: '2026-09-30', time: '10:00', durationMinutes: 120 }, [maria])).toEqual([]);
    expect(findConflicts({ date: '2026-09-29', time: '10:00', durationMinutes: 120 }, [{ ...maria, status: 'canceled' }])).toEqual([]);
    expect(findConflicts({ id: 1, date: '2026-09-29', time: '11:00', durationMinutes: 120 }, [maria])).toEqual([]);
    expect(findConflicts({ date: '2026-09-29', time: '11:00', durationMinutes: 120 }, [maria], [1])).toEqual([]);
  });

  it('handles cleanings that run past midnight', () => {
    const late = { date: '2026-09-29', time: '23:00', durationMinutes: 120 };
    expect(slotsOverlap(late, { date: '2026-09-30', time: '00:30', durationMinutes: 60 })).toBe(true);
    expect(slotsOverlap(late, { date: '2026-09-30', time: '01:00', durationMinutes: 60 })).toBe(false);
  });
});

describe('alternatives and overlap marks (Sprint-04)', () => {
  it('alternative start times: later ones first (nearest first), then earlier ones, inside 6:00 AM to 9:00 PM', async () => {
    const { alternativeStartTimes } = await import('../../shared/conflicts');
    const times = alternativeStartTimes('20:30');
    expect(times.slice(0, 3)).toEqual(['20:45', '21:00', '20:15']);
    expect(times).not.toContain('20:30');
    expect(times.at(-1)).toBe('06:00');
    expect(times).toHaveLength(60);
  });

  it('marks every cleaning that overlaps another one that is not canceled', async () => {
    const { overlappingIds } = await import('../../shared/conflicts');
    const slots = [
      { id: 1, date: '2026-12-10', time: '09:00', durationMinutes: 120, status: 'scheduled' },
      { id: 2, date: '2026-12-10', time: '10:30', durationMinutes: 60, status: 'scheduled' },
      { id: 3, date: '2026-12-10', time: '11:30', durationMinutes: 60, status: 'scheduled' }, // back-to-back with 2
      { id: 4, date: '2026-12-10', time: '09:00', durationMinutes: 60, status: 'canceled' },
    ];
    expect([...overlappingIds(slots)].sort()).toEqual([1, 2]);
  });
});
