import { afterEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { openDatabase } from '../../server/db';
import { createApp } from '../../server/app';

/**
 * The downloaded backup is named with the BUSINESS date (the server's TZ), not the UTC date.
 * Before Sprint-01 a backup made at 8:30 pm in Denver was named with the next day's date.
 */
const originalTZ = process.env.TZ;

async function backupFilenameAt(timeZone: string, instant: string): Promise<string> {
  process.env.TZ = timeZone;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(instant));
  const app = createApp({
    db: openDatabase(':memory:'),
    logErrors: false,
    auth: { password: 'long enough password', secret: 's', secureCookies: false },
  });
  const login = await request(app).post('/api/login').send({ password: 'long enough password' });
  const res = await request(app).get('/api/backup').set('Cookie', login.headers['set-cookie']);
  expect(res.status).toBe(200);
  const match = /filename="([^"]+)"/.exec(String(res.headers['content-disposition']));
  return match?.[1] ?? '';
}

describe('backup filename date', () => {
  afterEach(() => {
    vi.useRealTimers();
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
  });

  it('uses the business date in the evening, when the UTC date has already moved on', async () => {
    // 8:30 pm on December 7 in Denver = 03:30 UTC on December 8.
    expect(await backupFilenameAt('America/Denver', '2026-12-08T03:30:00Z')).toBe('veronica-backup-2026-12-07.json');
  });

  it('changes date exactly at local midnight', async () => {
    expect(await backupFilenameAt('America/Denver', '2026-12-08T06:59:59Z')).toBe('veronica-backup-2026-12-07.json');
    expect(await backupFilenameAt('America/Denver', '2026-12-08T07:00:00Z')).toBe('veronica-backup-2026-12-08.json');
  });

  it('works for time zones ahead of UTC', async () => {
    // 5:00 am on December 8 in Tokyo = 20:00 UTC on December 7.
    expect(await backupFilenameAt('Asia/Tokyo', '2026-12-07T20:00:00Z')).toBe('veronica-backup-2026-12-08.json');
  });

  it('keeps the old year on New Year’s Eve evening', async () => {
    // 9:00 pm on December 31 in Los Angeles = 05:00 UTC on January 1.
    expect(await backupFilenameAt('America/Los_Angeles', '2027-01-01T05:00:00Z')).toBe('veronica-backup-2026-12-31.json');
  });

  it('is correct on a daylight-saving change day', async () => {
    // Clocks spring forward in Denver on March 8, 2026; 11:30 pm MDT = 05:30 UTC on March 9.
    expect(await backupFilenameAt('America/Denver', '2026-03-09T05:30:00Z')).toBe('veronica-backup-2026-03-08.json');
  });

  it('matches the UTC date when the server runs in UTC', async () => {
    expect(await backupFilenameAt('UTC', '2026-12-08T03:30:00Z')).toBe('veronica-backup-2026-12-08.json');
  });
});
