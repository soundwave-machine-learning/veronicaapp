import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeApp } from './helpers';
import { openDatabase } from '../../server/db';
import { createApp } from '../../server/app';
import { addDays } from '../../shared/dates';
import { serverToday } from '../../server/time';

/**
 * Sprint-03 (F03-1, F03-2, F03-4, F03-5): received dates, reversals, corrections, retries, the money summary
 * and the CSV export. All data is fictional.
 */
const today = serverToday();
const day = (offset: number) => addDays(today, offset);

async function book(http: ReturnType<typeof makeApp>['http'], clientName: string, date: string, price?: string, extra = {}) {
  const res = await http.post('/api/appointments').send({ clientName, date, time: '10:00', price, ...extra });
  expect(res.status).toBe(201);
  return res.body.appointment as { id: number };
}

describe('received dates (F03-1)', () => {
  it('marking paid records today as the received date and the exact instant; unpaid has neither', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Maria Johnson', day(0), '120');
    const before = Date.now();
    const paid = await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid' });
    expect(paid.status).toBe(200);
    expect(paid.body).toMatchObject({ paymentStatus: 'paid', paidOn: today });
    expect(Date.parse(paid.body.paidAt)).toBeGreaterThanOrEqual(before - 1000);
    expect(paid.body.paidAt).toMatch(/Z$/);

    const fresh = await book(http, 'Robert Davis', day(1));
    const got = await http.get(`/api/appointments/${fresh.id}`);
    expect(got.body).toMatchObject({ paymentStatus: 'unpaid', paidOn: null, paidAt: null });
  });

  it('accepts an earlier received date; refuses a future or malformed one', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Maria Johnson', day(-3), '120');
    expect((await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid', paidOn: day(1) })).status).toBe(400);
    for (const bad of ['2026-02-30', 'yesterday', '1999-12-31', 12]) {
      const res = await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid', paidOn: bad });
      expect(res.status, String(bad)).toBe(400);
      expect(res.body.field).toBe('paidOn');
    }
    expect((await http.get(`/api/appointments/${a.id}`)).body.paymentStatus).toBe('unpaid');
    const ok = await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid', paidOn: day(-2) });
    expect(ok.body.paidOn).toBe(day(-2));
  });

  it('a payment in advance keeps its cleaning date; it is received today, not on the cleaning day', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Quinn Testwell', day(9), '130');
    await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid' });
    const todayReport = await http.get('/api/finance').query({ period: 'day', date: today });
    expect(todayReport.body.summary).toMatchObject({ receivedCents: 13000, receivedInAdvanceCents: 13000, expectedCents: 0 });
    const cleaningDay = await http.get('/api/finance').query({ period: 'day', date: day(9) });
    expect(cleaningDay.body.summary).toMatchObject({ receivedCents: 0, expectedCents: 13000, markedPaidCents: 13000 });
  });
});

describe('business calendar', () => {
  it('GET /api/time gives the business time zone and today on that calendar (sign-in required)', async () => {
    const { http } = makeApp();
    const res = await http.get('/api/time');
    // Until a business zone is chosen in Settings, the server's zone is used (behaviour before Sprint-06).
    expect(res.body).toEqual({
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      chosen: false,
      today: serverToday(),
      tomorrow: addDays(serverToday(), 1),
    });
    const locked = makeApp({ password: 'correct horse battery staple' });
    expect((await locked.http.get('/api/time')).status).toBe(401);
  });
});

describe('reversals, corrections, retries and concurrent screens (F03-4)', () => {
  it('marking unpaid removes the payment from money received and leaves a traceable history', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Maria Johnson', day(-1), '120');
    await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid', paidOn: day(-1) });
    const unpaid = await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'unpaid' });
    expect(unpaid.body).toMatchObject({ paymentStatus: 'unpaid', paidOn: null, paidAt: null });
    const report = await http.get('/api/finance').query({ period: 'day', date: day(-1) });
    expect(report.body.summary.receivedCents).toBe(0);
    const history = await http.get(`/api/appointments/${a.id}/payments`);
    expect(history.body.map((e: { kind: string }) => e.kind)).toEqual(['paid', 'unpaid']);
    expect(history.body[1]).toMatchObject({ paidOn: null, previousPaidOn: day(-1), amountCents: 12000 });
  });

  it('a retried request (same requestId) is applied once; a repeated tap changes nothing', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Maria Johnson', day(0), '120');
    const body = { paymentStatus: 'paid', requestId: 'tap-1' };
    const [first, second] = await Promise.all([
      http.post(`/api/appointments/${a.id}/payment`).send(body),
      http.post(`/api/appointments/${a.id}/payment`).send(body),
    ]);
    expect([first.status, second.status]).toEqual([200, 200]);
    await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid' });
    expect((await http.get(`/api/appointments/${a.id}/payments`)).body).toHaveLength(1);

    // The same unmark request retried after the owner marked it paid again does not undo the new payment.
    await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'unpaid', requestId: 'undo-1' });
    await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid', requestId: 'tap-2' });
    const retried = await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'unpaid', requestId: 'undo-1' });
    expect(retried.body.paymentStatus).toBe('paid');
    expect((await http.get(`/api/appointments/${a.id}/payments`)).body).toHaveLength(3);
  });

  it('a second screen cannot silently replace the received date: it gets a 409 and must correct explicitly', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Maria Johnson', day(-5), '120');
    await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid', paidOn: day(-4) });
    const other = await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid', paidOn: day(-2) });
    expect(other.status).toBe(409);
    expect(other.body.code).toBe('already_paid');
    expect((await http.get(`/api/appointments/${a.id}`)).body.paidOn).toBe(day(-4));

    const stale = await http.post(`/api/appointments/${a.id}/payment-date`).send({ paidOn: day(-2), expectedPaidOn: day(-5) });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('stale');
    const fixed = await http.post(`/api/appointments/${a.id}/payment-date`).send({ paidOn: day(-2), expectedPaidOn: day(-4) });
    expect(fixed.status).toBe(200);
    expect(fixed.body.paidOn).toBe(day(-2));
    const history = (await http.get(`/api/appointments/${a.id}/payments`)).body;
    expect(history.at(-1)).toMatchObject({ kind: 'date_changed', paidOn: day(-2), previousPaidOn: day(-4) });
  });

  it('a date correction needs a paid cleaning and a valid past date', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Maria Johnson', day(-1), '120');
    expect((await http.post(`/api/appointments/${a.id}/payment-date`).send({ paidOn: day(-1) })).status).toBe(409);
    await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid' });
    expect((await http.post(`/api/appointments/${a.id}/payment-date`).send({ paidOn: day(2) })).status).toBe(400);
    expect((await http.post(`/api/appointments/999/payment-date`).send({ paidOn: day(-1) })).status).toBe(404);
    expect((await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'refunded' })).status).toBe(400);
    expect((await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'unpaid', paidOn: day(-1) })).status).toBe(400);
  });

  it('received dates and history survive a restart and stay after the client is archived', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veronica-pay-'));
    const file = path.join(dir, 'pay.db');
    const auth = { password: null, secret: 'test-secret', secureCookies: false };
    const first = openDatabase(file);
    const http1 = request(createApp({ db: first, logErrors: false, auth }));
    const a = (await http1.post('/api/appointments').send({ clientName: 'Maria Johnson', date: day(-2), time: '10:00', price: '120' })).body
      .appointment;
    await http1.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid', paidOn: day(-1) });
    await http1.post(`/api/clients/${a.clientId}/archive`).send({ today });
    first.close();

    const second = openDatabase(file);
    const http2 = request(createApp({ db: second, logErrors: false, auth }));
    expect((await http2.get(`/api/appointments/${a.id}`)).body).toMatchObject({ paymentStatus: 'paid', paidOn: day(-1) });
    expect((await http2.get(`/api/appointments/${a.id}/payments`)).body).toHaveLength(1);
    expect((await http2.get('/api/finance').query({ period: 'day', date: day(-1) })).body.summary.receivedCents).toBe(12000);
    second.close();
  });
});

describe('money summary and CSV (F03-2, F03-3, F03-5)', () => {
  async function seed(http: ReturnType<typeof makeApp>['http']) {
    // A fixed, fully past month so the figures never depend on today's date.
    const month = (d: number) => `2026-06-${String(d).padStart(2, '0')}`;
    const pay = (id: number, paidOn: string) => http.post(`/api/appointments/${id}/payment`).send({ paymentStatus: 'paid', paidOn });
    const a = await book(http, 'Maria Johnson', month(3), '120');
    await pay(a.id, month(3));
    const b = await book(http, 'Jennifer Smith', month(10), '95.50');
    await pay(b.id, month(12));
    await book(http, 'Robert Davis', month(15), '150');
    await book(http, 'Owen Placeholder', month(16));
    const c = await book(http, 'Pat Canceled', month(18), '80');
    await pay(c.id, month(17));
    await http.post(`/api/appointments/${c.id}/status`).send({ status: 'canceled' });
    const evil = await book(http, '=HYPERLINK("http://x.test","Open")', month(20), '60', {
      address: '99 Secret Lane',
      phone: '555-010-0199',
      notes: 'Lockbox 1357 (fictional)',
    });
    await http.put(`/api/clients/${(await http.get(`/api/appointments/${evil.id}`)).body.clientId}`).send({
      name: '=HYPERLINK("http://x.test","Open")',
      notes: 'Gate code 2468 (fictional)',
      preferences: 'Unscented',
    });
  }

  it('the summary separates expected, marked paid, still unpaid, received, no-price and canceled-paid', async () => {
    const { http } = makeApp();
    await seed(http);
    const res = await http.get('/api/finance').query({ period: 'month', date: '2026-06-15' });
    expect(res.status).toBe(200);
    expect(res.body.range).toEqual({ period: 'month', from: '2026-06-01', to: '2026-06-30' });
    // Not canceled: Maria 120, Jennifer 95.50, Robert 150, Owen (no price), evil 60.
    expect(res.body.summary).toMatchObject({
      serviceCount: 5,
      expectedCents: 42550,
      markedPaidCents: 21550,
      stillUnpaidCents: 21000,
      unpricedCount: 1,
      receivedCount: 3,
      receivedCents: 29550, // 120 + 95.50 + 80 (canceled, not yet refunded)
      canceledPaidCount: 1,
      canceledPaidCents: 8000,
      unknownDateCount: 0,
    });
    const week = await http.get('/api/finance').query({ period: 'week', date: '2026-06-12' });
    // Week of Sunday June 7 to Saturday June 13: Jennifer's cleaning (June 10) and her payment (June 12).
    expect(week.body.summary).toMatchObject({ expectedCents: 9550, receivedCents: 9550 });
    expect((await http.get('/api/finance').query({ period: 'decade' })).status).toBe(400);
    expect((await http.get('/api/finance').query({ period: 'day', date: '2026-13-01' })).status).toBe(400);
  });

  it('the CSV matches the summary, neutralizes formulas and carries no private details', async () => {
    const { http } = makeApp();
    await seed(http);
    const res = await http.get('/api/finance/export.csv').query({ period: 'month', date: '2026-06-15' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.headers['content-disposition']).toBe('attachment; filename="veronica-money-2026-06-01-to-2026-06-30.csv"');
    expect(res.headers['cache-control']).toBe('no-store');
    const text = res.text;
    expect(text).toContain('not a tax statement');
    expect(text).toContain('"Money received (by received date)","295.50","3 payments"');
    expect(text).toContain('"Still unpaid","210.00","2 cleanings"');
    expect(text).toContain(`"'=HYPERLINK(""http://x.test"",""Open"")"`);
    expect(text).not.toMatch(/(^|,)"=/m);
    for (const secret of ['Secret Lane', '010-0199', 'Lockbox', 'Gate code', 'Unscented']) expect(text).not.toContain(secret);
    // One data row per cleaning involved (6 cleanings in June).
    const header = text.split('\r\n').findIndex((line) => line.startsWith('"Cleaning date"'));
    expect(text.split('\r\n').slice(header + 1).filter(Boolean)).toHaveLength(6);
  });

  it('money summaries, history and CSV need sign-in', async () => {
    const { http } = makeApp({ password: 'correct horse battery staple' });
    for (const url of ['/api/finance', '/api/finance/export.csv?period=month', '/api/appointments/1/payments']) {
      const res = await http.get(url);
      expect(res.status, url).toBe(401);
      expect(res.text).not.toContain('Money received');
    }
    expect((await http.post('/api/appointments/1/payment-date').send({ paidOn: today })).status).toBe(401);
  });
});
