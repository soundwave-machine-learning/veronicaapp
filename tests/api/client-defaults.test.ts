import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { makeApp } from './helpers';
import { addDays, todayISO } from '../../shared/dates';

/**
 * Sprint-02 (C02-1..C02-5): client preferences, usual length and price defaults,
 * private notes kept apart, search and safe validation. All data is fictional.
 */
const day = (offset: number) => addDays(todayISO(), offset);

describe('client defaults and preferences', () => {
  it('C02-1: an existing client without defaults still books with only name, date and time', async () => {
    const { http } = makeApp();
    await http.post('/api/clients').send({ name: 'Jennifer Smith' });
    const booked = await http.post('/api/appointments').send({ clientName: 'Jennifer Smith', date: day(1), time: '09:00' });
    expect(booked.status).toBe(201);
    expect(booked.body.appointment).toMatchObject({ durationMinutes: 120, priceCents: null });
    expect(booked.body.client).toMatchObject({ preferences: null, defaultDurationMinutes: null, defaultPriceCents: null });
  });

  it('C02-1: saves optional preferences and usual length, and clears them on request', async () => {
    const { http } = makeApp();
    const created = await http
      .post('/api/clients')
      .send({ name: 'Maria Johnson', preferences: 'Unscented products. Start upstairs.', defaultDurationMinutes: 150, defaultPrice: '120' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ preferences: 'Unscented products. Start upstairs.', defaultDurationMinutes: 150, defaultPriceCents: 12000 });

    const cleared = await http.put(`/api/clients/${created.body.id}`).send({ name: 'Maria Johnson', preferences: '', defaultDurationMinutes: null });
    expect(cleared.body).toMatchObject({ preferences: null, defaultDurationMinutes: null });
  });

  it('C02-1: an older screen that does not send the new fields keeps them instead of wiping them', async () => {
    const { http } = makeApp();
    const created = await http.post('/api/clients').send({ name: 'Maria Johnson', preferences: 'Start upstairs.', defaultDurationMinutes: 90 });
    const edited = await http.put(`/api/clients/${created.body.id}`).send({ name: 'Maria Johnson', phone: '5550100101' });
    expect(edited.body).toMatchObject({ phone: '(555) 010-0101', preferences: 'Start upstairs.', defaultDurationMinutes: 90 });
  });

  it('C02-3: new bookings use the usual length and price; typed values win; null price is not zero', async () => {
    const { http } = makeApp();
    await http.post('/api/clients').send({ name: 'Maria Johnson', defaultDurationMinutes: 150, defaultPrice: '120' });
    await http.post('/api/clients').send({ name: 'Robert Davis', defaultDurationMinutes: 90 });

    const usual = await http.post('/api/appointments').send({ clientName: 'Maria Johnson', date: day(1), time: '09:00' });
    expect(usual.body.appointment).toMatchObject({ durationMinutes: 150, priceCents: 12000 });

    const typed = await http
      .post('/api/appointments')
      .send({ clientName: 'Maria Johnson', date: day(2), time: '09:00', durationMinutes: 60, price: '95' });
    expect(typed.body.appointment).toMatchObject({ durationMinutes: 60, priceCents: 9500 });

    const noPrice = await http.post('/api/appointments').send({ clientName: 'Robert Davis', date: day(3), time: '09:00' });
    expect(noPrice.body.appointment).toMatchObject({ durationMinutes: 90, priceCents: null });

    // A brand-new client gets the business default length from Settings.
    const fresh = await http.post('/api/appointments').send({ clientName: 'Avery Placeholder', date: day(4), time: '09:00' });
    expect(fresh.body.appointment.durationMinutes).toBe(120);
  });

  it('C02-3: changing defaults never changes cleanings already booked, including repeating ones', async () => {
    const { http } = makeApp();
    const maria = await http.post('/api/clients').send({ name: 'Maria Johnson', defaultDurationMinutes: 150, defaultPrice: '120' });
    const single = await http.post('/api/appointments').send({ clientName: 'Maria Johnson', date: day(1), time: '09:00' });
    const repeat = await http.post('/api/appointments').send({ clientName: 'Maria Johnson', date: day(2), time: '13:00', repeat: 'weekly' });
    expect(repeat.body.createdCount).toBeGreaterThan(10);

    await http.put(`/api/clients/${maria.body.id}`).send({ name: 'Maria Johnson', defaultDurationMinutes: 60, defaultPrice: '80' });

    expect((await http.get(`/api/appointments/${single.body.appointment.id}`)).body).toMatchObject({ durationMinutes: 150, priceCents: 12000 });
    // Every repeating cleaning, including ones created later as the calendar looks further ahead, keeps the booked values.
    const far = await http.get(`/api/appointments?from=${day(0)}&to=${day(400)}`);
    const series = far.body.filter((a: { seriesId: number | null }) => a.seriesId === repeat.body.appointment.seriesId);
    expect(series.length).toBeGreaterThan(50);
    expect(series.every((a: { durationMinutes: number; priceCents: number }) => a.durationMinutes === 150 && a.priceCents === 12000)).toBe(true);

    // The next new booking uses the new defaults.
    const next = await http.post('/api/appointments').send({ clientName: 'Maria Johnson', date: day(5), time: '16:00' });
    expect(next.body.appointment).toMatchObject({ durationMinutes: 60, priceCents: 8000 });
  });

  it('C02-5: rejects bad values on the server with friendly messages', async () => {
    const { http } = makeApp();
    for (const [body, field] of [
      [{ name: 'A', defaultPrice: '-5' }, 'defaultPrice'],
      [{ name: 'A', defaultDurationMinutes: -30 }, 'defaultDurationMinutes'],
      [{ name: 'A', defaultDurationMinutes: 5 }, 'defaultDurationMinutes'],
      [{ name: 'A', defaultDurationMinutes: 721 }, 'defaultDurationMinutes'],
      [{ name: 'A', defaultDurationMinutes: 'abc' }, 'defaultDurationMinutes'],
      [{ name: 'A', preferences: 'x'.repeat(2001) }, 'preferences'],
    ] as const) {
      const res = await http.post('/api/clients').send(body);
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400);
      expect(res.body.field).toBe(field);
      expect(res.body.error).not.toMatch(/sql|constraint|stack/i);
    }
    const badLength = await http.post('/api/appointments').send({ clientName: 'A', date: day(1), time: '09:00', durationMinutes: 0 });
    expect(badLength.status).toBe(400);
    expect(badLength.body.field).toBe('durationMinutes');
    // The database itself also refuses an impossible usual length.
    const { db } = makeApp();
    expect(() =>
      db.prepare("INSERT INTO clients (name, name_key, default_duration_minutes, created_at, updated_at) VALUES ('X','x',5,'t','t')").run(),
    ).toThrow(/CHECK/);
  });

  it('C02-5: long Unicode text and markup-looking text are stored exactly as typed', async () => {
    const { http } = makeApp();
    const name = 'Zoë Ångström-Nakamura 山田 花子';
    const preferences = `${'Señora prefiere productos sin perfume 🌿 '.repeat(20)}<img src=x onerror=alert(1)>`;
    const created = await http.post('/api/clients').send({ name, preferences, notes: '<script>alert("x")</script>' });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ name, preferences: preferences.trim(), notes: '<script>alert("x")</script>' });
  });
});

describe('private notes stay apart from preferences (C02-2)', () => {
  it('appointments carry both, labelled separately, only for signed-in users', async () => {
    const { app, http } = makeApp({ password: 'long enough password' });
    const agent = request.agent(app);
    expect((await agent.post('/api/login').send({ password: 'long enough password' })).status).toBe(200);
    await agent.post('/api/clients').send({ name: 'Maria Johnson', notes: 'Gate code 4321 (fictional).', preferences: 'Start upstairs.' });
    const booked = await agent.post('/api/appointments').send({ clientName: 'Maria Johnson', date: day(0), time: '10:00' });
    expect(booked.body.appointment.client).toMatchObject({ notes: 'Gate code 4321 (fictional).', preferences: 'Start upstairs.' });

    const anonymous = await http.get(`/api/appointments/${booked.body.appointment.id}`);
    expect(anonymous.status).toBe(401);
    expect(JSON.stringify(anonymous.body)).not.toMatch(/Gate code|upstairs/);
    const clientsAnon = await http.get('/api/clients');
    expect(clientsAnon.status).toBe(401);
  });

  it('legacy notes are left untouched by the upgrade and never moved into preferences', async () => {
    const { http } = makeApp();
    const created = await http.post('/api/clients').send({ name: 'Maria Johnson', notes: 'Key under the blue pot (fictional).' });
    expect(created.body).toMatchObject({ notes: 'Key under the blue pot (fictional).', preferences: null });
  });
});

describe('search and history (C02-4)', () => {
  it('finds clients by name in any case, by phone digits in any format, and by address', async () => {
    const { http } = makeApp();
    await http.post('/api/clients').send({ name: 'María Johnson', phone: '555-010-0101', address: '123 Main Street, Springfield' });
    await http.post('/api/clients').send({ name: 'Robert Davis', phone: '(555) 987-6543', address: '789 Pine Road' });
    const names = async (q: string) => (await http.get(`/api/clients?search=${encodeURIComponent(q)}`)).body.map((c: { name: string }) => c.name);
    expect(await names('MARIA')).toEqual(['María Johnson']);
    expect(await names('johnson')).toEqual(['María Johnson']);
    expect(await names('555.987.65')).toEqual(['Robert Davis']);
    expect(await names('(555) 010')).toEqual(['María Johnson']);
    expect(await names('main street')).toEqual(['María Johnson']);
    expect(await names('PINE')).toEqual(['Robert Davis']);
    expect(await names('nobody here')).toEqual([]);
  });

  it('archived clients keep their history, come back safely, and are never merged automatically', async () => {
    const { http } = makeApp();
    const past = await http.post('/api/appointments').send({ clientName: 'Maria Johnson', date: day(-7), time: '10:00', price: '120' });
    await http.post(`/api/appointments/${past.body.appointment.id}/status`).send({ status: 'completed' });
    await http.post(`/api/appointments/${past.body.appointment.id}/payment`).send({ paymentStatus: 'paid' });
    const id = past.body.client.id;
    await http.post(`/api/clients/${id}/archive`).send({ today: day(0) });

    // A new client with the same name is refused rather than merged.
    const dup = await http.post('/api/clients').send({ name: 'maria johnson' });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatch(/removed clients/);

    const restored = await http.post(`/api/clients/${id}/restore`).send({});
    expect(restored.body.archivedAt).toBeNull();
    const profile = await http.get(`/api/clients/${id}`);
    expect(profile.body.appointments).toHaveLength(1);
    expect(profile.body.appointments[0]).toMatchObject({ status: 'completed', paymentStatus: 'paid', priceCents: 12000 });
    expect((await http.get('/api/clients')).body).toHaveLength(1);
  });
});
