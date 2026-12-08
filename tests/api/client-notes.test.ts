import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeApp } from './helpers';
import { openDatabase } from '../../server/db';
import { createApp } from '../../server/app';
import { addDays, todayISO } from '../../shared/dates';

/**
 * Sprint-01 S2: appointments carry the client's own notes (gate codes, pets, instructions),
 * read from the client record. They are linked, never copied, and only reach signed-in users.
 */
const day = (offset: number) => addDays(todayISO(), offset);
const NOTES = 'Gate code 4321 (fictional).\nFriendly dog named Biscuit.';

async function setup() {
  const { db, http } = makeApp();
  const maria = await http.post('/api/clients').send({ name: 'Maria Johnson', notes: NOTES, defaultPrice: '120' });
  const jen = await http.post('/api/clients').send({ name: 'Jennifer Smith' });
  const today = await http.post('/api/appointments').send({ clientName: 'Maria Johnson', date: day(0), time: '10:00', notes: 'Bring extra vacuum bags.' });
  const later = await http.post('/api/appointments').send({ clientName: 'Maria Johnson', date: day(3), time: '09:00' });
  await http.post('/api/appointments').send({ clientName: 'Jennifer Smith', date: day(0), time: '13:00' });
  return { db, http, mariaId: maria.body.id as number, jenId: jen.body.id as number, todayId: today.body.appointment.id as number, laterId: later.body.appointment.id as number };
}

describe('client notes on appointments', () => {
  it('are included, separate from the cleaning notes, on every appointment response', async () => {
    const { http, todayId, mariaId } = await setup();

    const single = await http.get(`/api/appointments/${todayId}`);
    expect(single.body.client.notes).toBe(NOTES);
    expect(single.body.notes).toBe('Bring extra vacuum bags.');

    const list = await http.get(`/api/appointments?from=${day(0)}&to=${day(0)}`);
    const byName = Object.fromEntries(list.body.map((a: { client: { name: string; notes: string | null } }) => [a.client.name, a.client.notes]));
    expect(byName).toEqual({ 'Maria Johnson': NOTES, 'Jennifer Smith': null });

    const next = await http.get(`/api/appointments/next?after=${day(1)}`);
    expect(next.body.appointment.client.notes).toBe(NOTES);

    await http.post(`/api/appointments/${todayId}/status`).send({ status: 'completed' });
    const unpaid = await http.get('/api/appointments/unpaid');
    expect(unpaid.body[0].client.notes).toBe(NOTES);

    const profile = await http.get(`/api/clients/${mariaId}`);
    expect(profile.body.appointments.every((a: { client: { notes: string } }) => a.client.notes === NOTES)).toBe(true);
  });

  it('come from the client record: editing the client changes every appointment, nothing is copied', async () => {
    const { db, http, mariaId, todayId, laterId } = await setup();
    await http.put(`/api/clients/${mariaId}`).send({ name: 'Maria Johnson', notes: 'New instructions only.' });

    expect((await http.get(`/api/appointments/${todayId}`)).body.client.notes).toBe('New instructions only.');
    expect((await http.get(`/api/appointments/${laterId}`)).body.client.notes).toBe('New instructions only.');
    // The appointments table has no copy of the client's notes.
    const columns = (db.prepare('PRAGMA table_info(appointments)').all() as { name: string }[]).map((c) => c.name);
    expect(columns).not.toContain('client_notes');
    expect((db.prepare('SELECT notes FROM appointments WHERE id = ?').get(laterId) as { notes: string | null }).notes).toBeNull();

    await http.put(`/api/clients/${mariaId}`).send({ name: 'Maria Johnson', notes: '' });
    expect((await http.get(`/api/appointments/${todayId}`)).body.client.notes).toBeNull();
  });

  it('keep HTML-like text as plain data (the browser shows it as text)', async () => {
    const { http } = makeApp();
    const raw = '<b>Ring twice</b> & wait <script>alert(1)</script>';
    await http.post('/api/clients').send({ name: 'Linda Garcia', notes: raw });
    const created = await http.post('/api/appointments').send({ clientName: 'Linda Garcia', date: day(1), time: '13:00' });
    expect(created.body.appointment.client.notes).toBe(raw);
  });

  it('are never sent to someone who is not signed in', async () => {
    const db = openDatabase(':memory:');
    const app = createApp({ db, logErrors: false, auth: { password: 'long enough password', secret: 's', secureCookies: false } });
    const login = await request(app).post('/api/login').send({ password: 'long enough password' });
    const cookie = login.headers['set-cookie'];
    await request(app).post('/api/clients').set('Cookie', cookie).send({ name: 'Maria Johnson', notes: NOTES });
    const created = await request(app).post('/api/appointments').set('Cookie', cookie).send({ clientName: 'Maria Johnson', date: day(0), time: '10:00' });
    const id = created.body.appointment.id;

    for (const path of [`/api/appointments/${id}`, `/api/appointments?from=${day(0)}&to=${day(0)}`, `/api/appointments/next?after=${day(-1)}`, '/api/appointments/unpaid']) {
      const res = await request(app).get(path);
      expect(res.status).toBe(401);
      expect(JSON.stringify(res.body)).not.toContain('Gate code');
    }
    // Signed-in responses are never stored by browsers or caches.
    const ok = await request(app).get(`/api/appointments/${id}`).set('Cookie', cookie);
    expect(ok.body.client.notes).toBe(NOTES);
    expect(ok.headers['cache-control']).toBe('no-store');
  });
});
