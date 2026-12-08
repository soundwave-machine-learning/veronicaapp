import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeApp } from './helpers';
import { openDatabase } from '../../server/db';
import { createApp } from '../../server/app';
import { serverToday } from '../../server/time';
import { REQUEST_LOG_DAYS } from '../../server/sync';
import { addDays } from '../../shared/dates';

/**
 * v1.1 Sprint-06: several devices on one server. Revisions refuse stale saves (SY06-2), request ids make
 * repeats harmless (SY06-3), and one business time zone decides Today everywhere (SUP-3).
 * Fictional data only.
 */
type Http = ReturnType<typeof makeApp>['http'];
const DAY = '2027-10-12';

async function book(http: Http, clientName: string, time = '10:00', extra: Record<string, unknown> = {}) {
  const res = await http.post('/api/appointments').send({ clientName, date: DAY, time, price: '100', ...extra });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.appointment;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veronica-sync-'));
let n = 0;
const fileApp = (file: string) => {
  const db = openDatabase(file);
  const app = createApp({ db, logErrors: false, auth: { password: null, secret: 'test-secret', secureCookies: false } });
  return { db, http: request(app) };
};

afterEach(() => {
  vi.useRealTimers();
});

describe('revisions: a save from an out-of-date screen is refused, never silently applied (SY06-2)', () => {
  it('every kind of change raises the revision by one', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Rhea Revision');
    expect(a.revision).toBe(1);
    const edited = await http.put(`/api/appointments/${a.id}`).send({ date: DAY, time: '11:00', expectedRevision: 1 });
    expect(edited.body.revision).toBe(2);
    const paid = await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid', paidOn: '2026-01-05', expectedRevision: 2 });
    expect(paid.body.revision).toBe(3);
    const redated = await http.post(`/api/appointments/${a.id}/payment-date`).send({ paidOn: '2026-01-06', expectedRevision: 3 });
    expect(redated.body.revision).toBe(4);
    const done = await http.post(`/api/appointments/${a.id}/status`).send({ status: 'completed', expectedRevision: 4 });
    expect(done.body.revision).toBe(5);

    const client = (await http.get(`/api/clients/${a.clientId}`)).body;
    const renamed = await http.put(`/api/clients/${a.clientId}`).send({ name: 'Rhea Revision', phone: '555-010-0150', expectedRevision: client.revision });
    expect(renamed.body.revision).toBe(client.revision + 1);

    const settings = (await http.get('/api/settings')).body;
    expect(settings.revision).toBe(1);
    const saved = await http.put('/api/settings').send({ ...settings, businessName: 'Fiction Shine', expectedRevision: 1 });
    expect(saved.body.revision).toBe(2);
  });

  it('two screens edit the same cleaning: the second save is refused with the latest record, then succeeds when re-applied', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Sam Twoscreens');
    const desktop = await http.put(`/api/appointments/${a.id}`).send({ date: DAY, time: '13:00', notes: 'Desktop note', expectedRevision: 1 });
    expect(desktop.status).toBe(200);
    const phone = await http.put(`/api/appointments/${a.id}`).send({ date: DAY, time: '15:00', expectedRevision: 1 });
    expect(phone.status).toBe(409);
    expect(phone.body).toMatchObject({ code: 'stale', error: 'This was changed on another device. Your changes were not saved.' });
    expect(phone.body.latest).toMatchObject({ id: a.id, time: '13:00', notes: 'Desktop note', revision: 2 });
    // Nothing from the stale save was written.
    expect((await http.get(`/api/appointments/${a.id}`)).body).toMatchObject({ time: '13:00', notes: 'Desktop note', revision: 2 });
    // Re-applied on top of the latest version.
    const again = await http.put(`/api/appointments/${a.id}`).send({ date: DAY, time: '15:00', notes: 'Desktop note', expectedRevision: 2 });
    expect(again.body).toMatchObject({ time: '15:00', notes: 'Desktop note', revision: 3 });
  });

  it('a phone cannot complete a cleaning the computer just canceled; repeating the current state is harmless', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Cy Cancelled');
    expect((await http.post(`/api/appointments/${a.id}/status`).send({ status: 'canceled', expectedRevision: 1 })).status).toBe(200);
    const stale = await http.post(`/api/appointments/${a.id}/status`).send({ status: 'completed', expectedRevision: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('stale');
    expect(stale.body.latest.status).toBe('canceled');
    expect((await http.get(`/api/appointments/${a.id}`)).body.status).toBe('canceled');
    const same = await http.post(`/api/appointments/${a.id}/status`).send({ status: 'canceled', expectedRevision: 1 });
    expect(same.status).toBe(200);
  });

  it('a stale payment toggle is refused; marking the state it already has changes nothing', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Pia Paytoggle');
    await http.put(`/api/appointments/${a.id}`).send({ date: DAY, time: '10:00', price: '150', expectedRevision: 1 });
    const stale = await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'paid', paidOn: '2026-02-01', expectedRevision: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.latest.priceCents).toBe(15000);
    expect((await http.get(`/api/appointments/${a.id}`)).body.paymentStatus).toBe('unpaid');
    const noop = await http.post(`/api/appointments/${a.id}/payment`).send({ paymentStatus: 'unpaid', expectedRevision: 1 });
    expect(noop.status).toBe(200);
    expect(noop.body.revision).toBe(2);
  });

  it('client, archive and settings saves are protected the same way', async () => {
    const { http } = makeApp();
    const client = (await http.post('/api/clients').send({ name: 'Uma Update' })).body;
    await http.put(`/api/clients/${client.id}`).send({ name: 'Uma Update', phone: '555-010-0160', expectedRevision: 1 });
    const stale = await http.put(`/api/clients/${client.id}`).send({ name: 'Uma Updated', expectedRevision: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.latest.phone).toBe('(555) 010-0160');
    expect((await http.post(`/api/clients/${client.id}/archive`).send({ expectedRevision: 1 })).status).toBe(409);
    expect((await http.get(`/api/clients/${client.id}`)).body.archivedAt).toBeNull();

    const settings = (await http.get('/api/settings')).body;
    await http.put('/api/settings').send({ ...settings, businessName: 'First Save' });
    const staleSettings = await http.put('/api/settings').send({ ...settings, businessName: 'Second Save', expectedRevision: settings.revision });
    expect(staleSettings.status).toBe(409);
    expect(staleSettings.body.latest.businessName).toBe('First Save');
  });

  it('a request without expectedRevision (a page from before this version) keeps working as before', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Otto Oldpage');
    await http.put(`/api/appointments/${a.id}`).send({ date: DAY, time: '12:00' });
    const old = await http.put(`/api/appointments/${a.id}`).send({ date: DAY, time: '14:00' });
    expect(old.status).toBe(200);
    expect(old.body.time).toBe('14:00');
  });

  it('a malformed expectedRevision is a plain 400, not a server error', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Max Malformed');
    const res = await http.put(`/api/appointments/${a.id}`).send({ date: DAY, time: '12:00', expectedRevision: 'two' });
    expect(res.status).toBe(400);
  });
});

describe('request ids: one effect per change, however often it is sent (SY06-3)', () => {
  it('a double tap creates one client; the second answer is the same client', async () => {
    const { http } = makeApp();
    const first = await http.post('/api/clients').send({ name: 'Dee Doubletap', requestId: 'client-tap-1' });
    const second = await http.post('/api/clients').send({ name: 'Dee Doubletap', requestId: 'client-tap-1' });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    expect((await http.get('/api/clients')).body.filter((c: { name: string }) => c.name === 'Dee Doubletap')).toHaveLength(1);
  });

  it('a retry after a lost answer is not mistaken for a conflict with itself', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Lou Lostanswer');
    const change = { date: DAY, time: '16:00', expectedRevision: 1, requestId: 'edit-lost-1' };
    expect((await http.put(`/api/appointments/${a.id}`).send(change)).body.revision).toBe(2); // the answer "never arrived"
    const retry = await http.put(`/api/appointments/${a.id}`).send(change);
    expect(retry.status).toBe(200);
    expect(retry.body).toMatchObject({ time: '16:00', revision: 2 });
  });

  it('the same id with a different change is refused; independent changes are not collapsed', async () => {
    const { http } = makeApp();
    const a = await book(http, 'Mia Mismatch');
    await http.post(`/api/appointments/${a.id}/status`).send({ status: 'completed', requestId: 'status-1' });
    const mismatch = await http.post(`/api/appointments/${a.id}/status`).send({ status: 'canceled', requestId: 'status-1' });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.code).toBe('request_mismatch');
    expect((await http.get(`/api/appointments/${a.id}`)).body.status).toBe('completed');
    // The same id used for another record is a different change too.
    const b = await book(http, 'Ned Neighbour', '13:00');
    expect((await http.post(`/api/appointments/${b.id}/status`).send({ status: 'completed', requestId: 'status-1' })).status).toBe(409);
    // Two genuine bookings with their own ids both happen.
    await book(http, 'Ivy Independent', '15:00', { requestId: 'book-a' });
    await book(http, 'Ivy Independent', '17:30', { requestId: 'book-b' });
    const day = (await http.get('/api/appointments').query({ from: DAY, to: DAY })).body;
    expect(day.filter((x: { client: { name: string } }) => x.client.name === 'Ivy Independent')).toHaveLength(2);
  });

  it('a booking retried with a changed form is refused instead of booking the old details', async () => {
    const { http } = makeApp();
    await book(http, 'Gus Guard', '09:00', { requestId: 'book-guard' });
    const changed = await http.post('/api/appointments').send({ clientName: 'Gus Guard', date: DAY, time: '18:00', price: '100', requestId: 'book-guard' });
    expect(changed.status).toBe(409);
    expect(changed.body.code).toBe('request_mismatch');
  });

  it('a refused change (conflict) is not remembered: fixing it and sending again works', async () => {
    const { http } = makeApp();
    await book(http, 'Ada Early', '10:00');
    const clash = await http.post('/api/appointments').send({ clientName: 'Bo Clash', date: DAY, time: '10:30', requestId: 'clash-1' });
    expect(clash.status).toBe(409);
    const anyway = await http.post('/api/appointments').send({ clientName: 'Bo Clash', date: DAY, time: '10:30', requestId: 'clash-1' });
    expect(anyway.status).toBe(409); // same request, same answer, still not booked
    const fixed = await http.post('/api/appointments').send({ clientName: 'Bo Clash', date: DAY, time: '13:00', requestId: 'clash-2' });
    expect(fixed.status).toBe(201);
  });

  it('request ids survive a server restart: a retry after the restart has no second effect', async () => {
    const file = path.join(dir, `restart-${++n}.db`);
    const first = fileApp(file);
    const paid = await first.http.post('/api/clients').send({ name: 'Rex Restart', requestId: 'restart-client' });
    expect(paid.status).toBe(201);
    first.db.close();
    const second = fileApp(file);
    const retry = await second.http.post('/api/clients').send({ name: 'Rex Restart', requestId: 'restart-client' });
    expect(retry.status).toBe(200);
    expect(retry.body.id).toBe(paid.body.id);
    expect((await second.http.get('/api/clients')).body).toHaveLength(1);
    second.db.close();
  });

  it(`entries older than ${REQUEST_LOG_DAYS} days are removed`, async () => {
    const { http, db } = makeApp();
    db.prepare("INSERT INTO request_log (request_id, scope, payload_hash, resource_id, created_at) VALUES ('ancient', 'x', 'y', NULL, '2020-01-01T00:00:00.000Z')").run();
    await http.post('/api/clients').send({ name: 'Fresh Entry', requestId: 'fresh-1' });
    const ids = (db.prepare('SELECT request_id FROM request_log').all() as { request_id: string }[]).map((r) => r.request_id);
    expect(ids).toEqual(['fresh-1']);
  });

  it('request ids are kept out of backups', async () => {
    const { http } = makeApp();
    await http.post('/api/clients').send({ name: 'Bea Backup', requestId: 'backup-1' });
    const backup = (await http.get('/api/backup')).body;
    expect(backup.request_log).toBeUndefined();
    expect(JSON.stringify(backup)).not.toContain('backup-1');
  });
});

describe('one business time zone (SUP-3)', () => {
  it('Settings accepts a real IANA zone, refuses others, and /api/time follows it', async () => {
    const { http } = makeApp();
    const settings = (await http.get('/api/settings')).body;
    expect(settings.timeZone).toBeNull();
    expect((await http.put('/api/settings').send({ ...settings, timeZone: 'Mars/Olympus' })).status).toBe(400);
    const saved = await http.put('/api/settings').send({ ...settings, timeZone: 'Asia/Tokyo' });
    expect(saved.body.timeZone).toBe('Asia/Tokyo');
    const time = (await http.get('/api/time')).body;
    expect(time).toMatchObject({ timeZone: 'Asia/Tokyo', chosen: true });
    expect(time.tomorrow).toBe(addDays(time.today, 1));
    // Saving other settings later keeps the chosen zone.
    const later = await http.put('/api/settings').send({ ...saved.body, businessName: 'Still Tokyo' });
    expect(later.body.timeZone).toBe('Asia/Tokyo');
  });

  it('at one instant every business date on the server comes from the business zone, including the backup file name', async () => {
    const { http, db } = makeApp();
    const settings = (await http.get('/api/settings')).body;
    await http.put('/api/settings').send({ ...settings, timeZone: 'America/Denver' });
    // 05:30 UTC on Jan 1, 2031: still Dec 31 in Denver, already Jan 1 in Tokyo and in UTC.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2031-01-01T05:30:00Z'));
    expect(serverToday(db)).toBe('2030-12-31');
    expect((await http.get('/api/time')).body).toMatchObject({ today: '2030-12-31', tomorrow: '2031-01-01' });
    expect((await http.get('/api/backup')).headers['content-disposition']).toContain('veronica-backup-2030-12-31.json');
    expect((await http.get('/api/finance')).body.today).toBe('2030-12-31');
    // Marking paid "today" records the business date, not the UTC date.
    const a = await http.post('/api/appointments').send({ clientName: 'Zed Zone', date: '2030-12-31', time: '09:00', price: '80' });
    const paid = await http.post(`/api/appointments/${a.body.appointment.id}/payment`).send({ paymentStatus: 'paid' });
    expect(paid.body.paidOn).toBe('2030-12-31');

    const other = (await http.get('/api/settings')).body;
    await http.put('/api/settings').send({ ...other, timeZone: 'Asia/Tokyo' });
    expect((await http.get('/api/time')).body).toMatchObject({ today: '2031-01-01', tomorrow: '2031-01-02' });
    expect((await http.get('/api/backup')).headers['content-disposition']).toContain('veronica-backup-2031-01-01.json');
  });
});
