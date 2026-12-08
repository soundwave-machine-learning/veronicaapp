import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeApp } from './helpers';
import { openDatabase } from '../../server/db';
import { createApp } from '../../server/app';
import { createAppointment } from '../../server/appointments';
import { addDays } from '../../shared/dates';
import { serverToday } from '../../server/time';

/** Sprint-04 (SC04-1..SC04-3): alternatives, atomic conflict checks, recurrence fixtures. Fictional data. */
const day = (offset: number) => addDays(serverToday(), offset);
type Http = ReturnType<typeof makeApp>['http'];
const book = (http: Http, data: Record<string, unknown>) => http.post('/api/appointments').send({ time: '10:00', ...data });

describe('next free times when a time is taken (SC04-1)', () => {
  it('offers the nearest later free start times on that day, from booked cleanings only', async () => {
    const { http } = makeApp();
    await book(http, { clientName: 'Maria Johnson', date: day(3), time: '10:00' }); // 10:00-12:00
    await book(http, { clientName: 'Robert Davis', date: day(3), time: '12:00' }); // 12:00-14:00
    const res = await book(http, { clientName: 'Jennifer Smith', date: day(3), time: '11:00' });
    expect(res.status).toBe(409);
    // A 2-hour cleaning fits from 14:00 on; earlier ones are offered only after the later ones.
    expect(res.body.conflict.suggestions).toEqual(['14:00', '14:15', '14:30']);
    const taken = await book(http, { clientName: 'Jennifer Smith', date: day(3), time: '14:00' });
    expect(taken.status).toBe(201);
  });

  it('falls back to earlier times, and offers nothing when the day is full', async () => {
    const { http } = makeApp();
    await book(http, { clientName: 'Maria Johnson', date: day(4), time: '15:00', durationMinutes: 480 }); // 15:00-23:00
    const late = await book(http, { clientName: 'Jennifer Smith', date: day(4), time: '20:00' });
    expect(late.body.conflict.suggestions).toEqual(['13:00', '12:45', '12:30']);

    await book(http, { clientName: 'Robert Davis', date: day(5), time: '06:00', durationMinutes: 720, allowConflict: true });
    await book(http, { clientName: 'Linda Garcia', date: day(5), time: '18:00', durationMinutes: 360, allowConflict: true });
    const full = await book(http, { clientName: 'Owen Placeholder', date: day(5), time: '12:00', durationMinutes: 480 });
    expect(full.status).toBe(409);
    expect(full.body.conflict.suggestions).toEqual([]);
  });

  it('for a repeating cleaning, only times free on every repeat are offered', async () => {
    const { http } = makeApp();
    await book(http, { clientName: 'Robert Davis', date: day(15), time: '13:00' }); // blocks one later week only
    await book(http, { clientName: 'Maria Johnson', date: day(1), time: '10:00' });
    const res = await book(http, { clientName: 'Jennifer Smith', date: day(1), time: '10:00', repeat: 'weekly' });
    expect(res.status).toBe(409);
    for (const time of res.body.conflict.suggestions as string[]) {
      const ok = await book(http, { clientName: 'Check Only', date: day(1), time, repeat: 'weekly', requestId: `probe-${time}` });
      expect(ok.status, time).toBe(201);
      // Undo the probe so the next suggestion is checked against the same calendar.
      await http.post(`/api/appointments/${ok.body.appointment.id}/stop-repeating`).send({ today: day(0) });
      await http.post(`/api/appointments/${ok.body.appointment.id}/status`).send({ status: 'canceled' });
    }
    // 12:00 is free on day 1, but 12:00-14:00 would hit Robert's 13:00-15:00 two weeks later; 15:00 is the first
    // start that is free on every repeat.
    expect(res.body.conflict.suggestions).toEqual(['15:00', '15:15', '15:30']);
  });

  it('a reschedule conflict offers free times too, ignoring the cleaning being moved', async () => {
    const { http } = makeApp();
    const a = await book(http, { clientName: 'Maria Johnson', date: day(2), time: '09:00' });
    await book(http, { clientName: 'Robert Davis', date: day(6), time: '09:00' });
    const res = await http.put(`/api/appointments/${a.body.appointment.id}`).send({ date: day(6), time: '10:00' });
    expect(res.status).toBe(409);
    expect(res.body.conflict.suggestions[0]).toBe('11:00');
  });
});

describe('conflicts are rechecked atomically (SC04-3)', () => {
  it('two simultaneous bookings for the same time: one is saved, the other is told', async () => {
    const { http } = makeApp();
    const [a, b] = await Promise.all([
      book(http, { clientName: 'Maria Johnson', date: day(2), requestId: 'tab-a' }),
      book(http, { clientName: 'Jennifer Smith', date: day(2), requestId: 'tab-b' }),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect((await http.get('/api/appointments').query({ from: day(2), to: day(2) })).body).toHaveLength(1);
  });

  it('a booking cannot slip in while another connection is writing; it is checked after that write', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veronica-lock-'));
    const file = path.join(dir, 'shared.db');
    const phone = openDatabase(file);
    const laptop = openDatabase(file);
    laptop.pragma('busy_timeout = 50');

    // The phone is in the middle of saving a 10:00 cleaning (write transaction open, not yet committed).
    phone.exec('BEGIN IMMEDIATE');
    createAppointment(phone, { clientName: 'Maria Johnson', date: day(2), time: '10:00' });
    // The laptop cannot check the calendar until the phone's write finishes: no stale "it's free".
    expect(() => createAppointment(laptop, { clientName: 'Jennifer Smith', date: day(2), time: '10:30' })).toThrow(/busy|locked/i);
    phone.exec('COMMIT');

    // Once the phone's cleaning is saved, the laptop's attempt is a conflict, not a silent double booking.
    expect(() => createAppointment(laptop, { clientName: 'Jennifer Smith', date: day(2), time: '10:30' })).toThrow(/already have a cleaning/);
    const rows = laptop.prepare('SELECT COUNT(*) AS n FROM appointments WHERE date = ?').get(day(2)) as { n: number };
    expect(rows.n).toBe(1);
    phone.close();
    laptop.close();
  });

  it('two app servers on the same database file never both book the same time', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veronica-two-'));
    const file = path.join(dir, 'shared.db');
    const auth = { password: null, secret: 'test-secret', secureCookies: false };
    const one = request(createApp({ db: openDatabase(file), logErrors: false, auth }));
    const two = request(createApp({ db: openDatabase(file), logErrors: false, auth }));
    const results = await Promise.all([
      one.post('/api/appointments').send({ clientName: 'Maria Johnson', date: day(9), time: '10:00' }),
      two.post('/api/appointments').send({ clientName: 'Jennifer Smith', date: day(9), time: '11:00' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });
});

describe('recurrence fixtures (SC04-2)', () => {
  const datesOf = (list: { date: string; seriesId: number | null }[], seriesId: number) =>
    list.filter((a) => a.seriesId === seriesId).map((a) => a.date);

  it('monthly from Jan 31 lands on the last day of short months, then back on the 31st (leap year 2028)', async () => {
    const { http } = makeApp();
    const created = await book(http, { clientName: 'Maria Johnson', date: '2028-01-31', repeat: 'monthly' });
    expect(created.status).toBe(201);
    const list = (await http.get('/api/appointments').query({ from: '2028-01-01', to: '2028-06-30' })).body;
    expect(datesOf(list, created.body.appointment.seriesId)).toEqual(['2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30', '2028-05-31', '2028-06-30']);
  });

  it('weekly and every-2-weeks keep the same wall-clock time across a daylight-saving change', async () => {
    const { http } = makeApp();
    const weekly = await book(http, { clientName: 'Maria Johnson', date: '2027-03-01', time: '09:00', repeat: 'weekly' });
    const biweekly = await book(http, { clientName: 'Robert Davis', date: '2027-10-25', time: '14:00', repeat: 'biweekly' });
    const spring = (await http.get('/api/appointments').query({ from: '2027-03-01', to: '2027-03-22' })).body;
    expect(spring.filter((a: { seriesId: number }) => a.seriesId === weekly.body.appointment.seriesId).map((a: { date: string; time: string }) => `${a.date} ${a.time}`)).toEqual([
      '2027-03-01 09:00',
      '2027-03-08 09:00',
      '2027-03-15 09:00', // US clocks changed on 2027-03-14
      '2027-03-22 09:00',
    ]);
    const fall = (await http.get('/api/appointments').query({ from: '2027-10-25', to: '2027-11-22' })).body;
    expect(fall.filter((a: { seriesId: number }) => a.seriesId === biweekly.body.appointment.seriesId).map((a: { date: string; time: string }) => `${a.date} ${a.time}`)).toEqual([
      '2027-10-25 14:00',
      '2027-11-08 14:00', // clocks changed on 2027-11-07
      '2027-11-22 14:00',
    ]);
  });

  it('a moved and a canceled repeat stay as they are when the calendar later looks further ahead', async () => {
    const { http } = makeApp();
    const created = await book(http, { clientName: 'Maria Johnson', date: day(1), time: '09:00', repeat: 'weekly' });
    const seriesId = created.body.appointment.seriesId;
    const near = (await http.get('/api/appointments').query({ from: day(0), to: day(30) })).body.filter(
      (a: { seriesId: number }) => a.seriesId === seriesId,
    );
    const moved = near[1];
    const canceled = near[2];
    await http.put(`/api/appointments/${moved.id}`).send({ date: moved.date, time: '15:00' });
    await http.post(`/api/appointments/${canceled.id}/status`).send({ status: 'canceled' });

    const far = (await http.get('/api/appointments').query({ from: day(0), to: day(500) })).body.filter(
      (a: { seriesId: number }) => a.seriesId === seriesId,
    );
    expect(far.length).toBeGreaterThan(60);
    expect(far.find((a: { id: number }) => a.id === moved.id)).toMatchObject({ time: '15:00', status: 'scheduled' });
    expect(far.find((a: { id: number }) => a.id === canceled.id)).toMatchObject({ status: 'canceled' });
    // Exactly one cleaning per repeat date: nothing was re-created at the old time or on the canceled day.
    const dates = far.map((a: { date: string }) => a.date);
    expect(new Set(dates).size).toBe(dates.length);
  });

  it('"this and all later" keeps completed and paid history and never adds a second visit on a kept day', async () => {
    const { http } = makeApp();
    const created = await book(http, { clientName: 'Maria Johnson', date: day(1), time: '09:00', price: '120', repeat: 'weekly' });
    const seriesId = created.body.appointment.seriesId;
    const list = (await http.get('/api/appointments').query({ from: day(0), to: day(60) })).body.filter(
      (a: { seriesId: number }) => a.seriesId === seriesId,
    );
    const [first, second, third, fourth] = list;
    await http.post(`/api/appointments/${first.id}/status`).send({ status: 'completed' });
    await http.post(`/api/appointments/${first.id}/payment`).send({ paymentStatus: 'paid' });
    await http.post(`/api/appointments/${fourth.id}/payment`).send({ paymentStatus: 'paid' }); // paid in advance

    // Move the second cleaning and all later ones from 9:00 to 13:00 (same weekday).
    const res = await http.put(`/api/appointments/${second.id}`).send({ date: second.date, time: '13:00', scope: 'future', today: day(0) });
    expect(res.status).toBe(200);
    const after = (await http.get('/api/appointments').query({ from: day(0), to: day(60) })).body.filter(
      (a: { clientId: number }) => a.clientId === first.clientId,
    );
    const byId = (id: number) => after.find((a: { id: number }) => a.id === id);
    expect(byId(first.id)).toMatchObject({ time: '09:00', status: 'completed', paymentStatus: 'paid' });
    expect(byId(second.id)).toMatchObject({ time: '13:00' });
    expect(byId(third.id)).toBeUndefined(); // planned and unpaid: replaced by the new 13:00 series
    expect(byId(fourth.id)).toMatchObject({ time: '09:00', paymentStatus: 'paid' }); // paid: never moved
    // The paid day has only that one visit, not an extra 13:00 one.
    expect(after.filter((a: { date: string }) => a.date === fourth.date)).toHaveLength(1);
    // Every other week now has exactly one visit at 13:00.
    const dates = after.map((a: { date: string }) => a.date);
    expect(new Set(dates).size).toBe(dates.length);
  });
});
