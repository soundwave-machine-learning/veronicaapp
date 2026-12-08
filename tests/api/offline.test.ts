import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeApp } from './helpers';
import { openDatabase } from '../../server/db';
import { createApp } from '../../server/app';
import { OFFLINE_ITEM_FIELDS } from '../../shared/offline';

/**
 * Sprint-07: the offline schedule the server hands to an opted-in device. Allowlisted fields only, business
 * today and tomorrow only, signed-in only, never cached; plus the identity fingerprint that stops queued
 * changes from being replayed after a password change. Fictional data only.
 */
const SECRETS = ['Gate code 4417', 'Key under the blue pot', '742 Fictional Lane', '555-010-0177', 'Allergic to lilies', 'Bring ladder'];

afterEach(() => {
  vi.useRealTimers();
});

async function seed(http: ReturnType<typeof makeApp>['http'], today: string, tomorrow: string) {
  const client = await http.post('/api/clients').send({
    name: 'Olivia Offlineton',
    phone: '555-010-0177',
    address: '742 Fictional Lane',
    notes: 'Gate code 4417. Key under the blue pot.',
    preferences: 'Allergic to lilies',
  });
  expect(client.status).toBe(201);
  const book = async (date: string, time: string, notes?: string) => {
    const res = await http.post('/api/appointments').send({ clientName: 'Olivia Offlineton', clientId: client.body.id, date, time, price: '140', notes });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.appointment;
  };
  return {
    today: await book(today, '09:00', 'Bring ladder'),
    tomorrow: await book(tomorrow, '13:30'),
    later: await book('2031-01-05', '10:00'),
    yesterday: await book('2030-12-31', '10:00'),
  };
}

describe('GET /api/offline/schedule (O07-2)', () => {
  it('holds only the allowlisted fields for business today and tomorrow, and no private value at all', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2031-01-02T17:00:00Z')); // 10:00 on Jan 2 in Denver
    const { http } = makeApp();
    const settings = (await http.get('/api/settings')).body;
    await http.put('/api/settings').send({ ...settings, timeZone: 'America/Denver' });
    const booked = await seed(http, '2031-01-02', '2031-01-03');
    const canceled = await http.post('/api/appointments').send({ clientName: 'Cora Canceled', date: '2031-01-02', time: '15:00' });
    await http.post(`/api/appointments/${canceled.body.appointment.id}/status`).send({ status: 'canceled' });

    const res = await http.get('/api/offline/schedule');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toMatchObject({ version: 1, timeZone: 'America/Denver', today: '2031-01-02', tomorrow: '2031-01-03' });
    expect(res.body.identity).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(res.body.items.map((item: { id: number }) => item.id)).toEqual([booked.today.id, booked.tomorrow.id]);
    for (const item of res.body.items) expect(Object.keys(item).sort()).toEqual([...OFFLINE_ITEM_FIELDS].sort());
    expect(res.body.items[0]).toEqual({
      id: booked.today.id,
      date: '2031-01-02',
      time: '09:00',
      durationMinutes: booked.today.durationMinutes,
      status: 'scheduled',
      revision: 1,
      label: 'Olivia O.',
    });
    const text = JSON.stringify(res.body);
    for (const secret of [...SECRETS, 'Offlineton', 'Cora', '140', '14000']) expect(text).not.toContain(secret);
    expect(Object.keys(res.body).sort()).toEqual(['generatedAt', 'identity', 'items', 'timeZone', 'today', 'tomorrow', 'version']);
  });

  it('is for signed-in devices only', async () => {
    const { http } = makeApp({ password: 'fiction-pass' });
    const res = await http.get('/api/offline/schedule');
    expect(res.status).toBe(401);
    expect(JSON.stringify(res.body)).not.toContain('identity');
  });
});

describe('identity fingerprint (O07-4, O07-5)', () => {
  const PASSWORD = 'fiction-pass';
  const agentFor = async (app: ReturnType<typeof createApp>, password: string) => {
    const agent = request.agent(app);
    expect((await agent.post('/api/login').send({ password })).status).toBe(200);
    return agent;
  };

  it('is given only to a signed-in device, and matches the offline schedule', async () => {
    const { app } = makeApp({ password: PASSWORD });
    const anonymous = await request(app).get('/api/session');
    expect(anonymous.body).toEqual({ authRequired: true, authenticated: false });
    const agent = await agentFor(app, PASSWORD);
    const session = (await agent.get('/api/session')).body;
    expect(session.authenticated).toBe(true);
    expect(session.identity).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect((await agent.get('/api/offline/schedule')).body.identity).toBe(session.identity);
    expect(session.identity).not.toContain(PASSWORD);
  });

  it('stays the same across a server restart and changes when the password changes', async () => {
    const db = openDatabase(':memory:');
    const make = (password: string) => createApp({ db, logErrors: false, auth: { password, secret: 'stored-secret', secureCookies: false } });
    const first = (await (await agentFor(make(PASSWORD), PASSWORD)).get('/api/session')).body.identity;
    const restarted = (await (await agentFor(make(PASSWORD), PASSWORD)).get('/api/session')).body.identity;
    const changed = (await (await agentFor(make('a new fiction pass'), 'a new fiction pass')).get('/api/session')).body.identity;
    expect(restarted).toBe(first);
    expect(changed).not.toBe(first);
    const otherSecret = createApp({ db, logErrors: false, auth: { password: PASSWORD, secret: 'rotated-secret', secureCookies: false } });
    expect((await (await agentFor(otherSecret, PASSWORD)).get('/api/session')).body.identity).not.toBe(first);
  });
});

describe('replaying a queued offline completion (O07-4)', () => {
  it('applies once, survives a lost answer, and refuses to overwrite a newer change', async () => {
    const { http } = makeApp();
    const a = (await http.post('/api/appointments').send({ clientName: 'Quinn Queue', date: '2027-10-12', time: '10:00' })).body.appointment;
    const b = (await http.post('/api/appointments').send({ clientName: 'Rory Racer', date: '2027-10-12', time: '13:00' })).body.appointment;

    // Sent, answer lost, sent again with the same id: one completion, one revision step.
    const change = { status: 'completed', expectedRevision: 1, requestId: 'offline-queue-0001' };
    const first = await http.post(`/api/appointments/${a.id}/status`).send(change);
    const again = await http.post(`/api/appointments/${a.id}/status`).send(change);
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ status: 'completed', revision: 2 });

    // Canceled on the computer while the phone was offline: the queued completion is a conflict.
    await http.post(`/api/appointments/${b.id}/status`).send({ status: 'canceled', expectedRevision: 1 });
    const stale = await http.post(`/api/appointments/${b.id}/status`).send({ status: 'completed', expectedRevision: 1, requestId: 'offline-queue-0002' });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('stale');
    expect(stale.body.latest).toMatchObject({ status: 'canceled', revision: 2 });
    expect((await http.get(`/api/appointments/${b.id}`)).body.status).toBe('canceled');
  });

  it('stamps the completion with the server clock, whatever the device clock said', async () => {
    const { http } = makeApp();
    const a = (await http.post('/api/appointments').send({ clientName: 'Sky Skew', date: '2027-10-12', time: '10:00' })).body.appointment;
    const before = Date.now();
    const done = await http.post(`/api/appointments/${a.id}/status`).send({ status: 'completed', expectedRevision: 1, requestId: 'offline-skew-0001', createdAt: '2035-01-01T00:00:00Z' });
    expect(done.status).toBe(200);
    const stamped = Date.parse(done.body.completedAt);
    expect(stamped).toBeGreaterThanOrEqual(before - 1000);
    expect(stamped).toBeLessThanOrEqual(Date.now() + 1000);
  });
});
