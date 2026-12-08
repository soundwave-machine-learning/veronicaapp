import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../server/app';
import { MIGRATIONS, openDatabase, type DB } from '../../server/db';
import { exportData, readBackupFile, restoreData } from '../../server/backup';

/**
 * Sprint-08 integration checks (I08-4, I08-5): every API route is protected, a fresh database and an
 * upgraded one end with the same schema, and a full backup → restore → restart chain keeps every row and
 * every money figure. Fictional data only.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veronica-integration-'));
let counter = 0;
const tempFile = () => path.join(dir, `db-${process.pid}-${++counter}.db`);
const PASSWORD = 'fiction-integration-pass';

const fileApp = (file: string, password: string | null = null) => {
  const db = openDatabase(file);
  const app = createApp({ db, logErrors: false, auth: { password, secret: 'integration-secret', secureCookies: false } });
  return { db, app, http: request(app) };
};

type Layer = { route?: { path: string; methods: Record<string, boolean> }; handle?: { stack?: Layer[] }; name?: string };

/** Every route on the /api router, in registration order, with whether it comes after requireAuth. */
function apiRoutes(app: ReturnType<typeof createApp>): { method: string; path: string; afterAuth: boolean }[] {
  const root = (app as unknown as { router: { stack: Layer[] } }).router.stack;
  const apiRouter = root.find((layer) => layer.handle?.stack?.some((l) => l.route?.path === '/session'));
  if (!apiRouter?.handle?.stack) throw new Error('API router not found');
  const routes: { method: string; path: string; afterAuth: boolean }[] = [];
  let afterAuth = false;
  for (const layer of apiRouter.handle.stack) {
    if (!layer.route) {
      // The password check is the only unnamed middleware placed between the open and protected routes.
      if (routes.some((r) => r.path === '/health')) afterAuth = true;
      continue;
    }
    for (const method of Object.keys(layer.route.methods)) routes.push({ method, path: layer.route.path, afterAuth });
  }
  return routes;
}

describe('every API route needs the password, except the four open ones (I08-5)', () => {
  it('a signed-out request to any protected route is refused with 401 and no data', async () => {
    const { app } = fileApp(tempFile(), PASSWORD);
    const routes = apiRoutes(app);
    const open = routes.filter((r) => !r.afterAuth).map((r) => `${r.method.toUpperCase()} ${r.path}`);
    expect(open.sort()).toEqual(['GET /health', 'GET /session', 'POST /login', 'POST /logout']);
    const protectedRoutes = routes.filter((r) => r.afterAuth);
    expect(protectedRoutes.length).toBeGreaterThanOrEqual(24); // 24 at Sprint-08; a drop means the sweep stopped seeing routes
    for (const route of protectedRoutes) {
      const url = `/api${route.path.replace(/:id/g, '1')}`;
      const res = await request(app)[route.method as 'get' | 'post' | 'put'](url).send({ requestId: crypto.randomUUID() });
      expect(res.status, `${route.method} ${url}`).toBe(401);
      expect(res.body).toEqual({ error: 'Please sign in.', code: 'unauthorized' });
    }
  });

  it('a forged or expired cookie is refused the same way', async () => {
    const { app } = fileApp(tempFile(), PASSWORD);
    for (const cookie of ['veronica_session=v1.9999999999999.forged', `veronica_session=v1.${Date.now() - 1000}.x`]) {
      expect((await request(app).get('/api/clients').set('Cookie', cookie)).status).toBe(401);
    }
  });
});

/** Normalized schema: tables with their columns (name, type, not-null, default, pk) and index definitions. */
function schemaOf(db: DB | Database.Database) {
  const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]).map(
    (t) => t.name,
  );
  return {
    tables: Object.fromEntries(
      tables.map((name) => [name, (db.prepare(`PRAGMA table_info(${name})`).all() as Record<string, unknown>[]).map(({ name: c, type, notnull, dflt_value, pk }) => [c, type, notnull, dflt_value, pk]).sort()]),
    ),
    indexes: (db.prepare(`SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name`).all() as Record<string, unknown>[]),
    version: db.pragma('user_version', { simple: true }),
  };
}

describe('migration chain (I08-4)', () => {
  it('a database upgraded one version at a time ends with exactly the schema of a fresh one', () => {
    const fresh = openDatabase(tempFile());
    const file = tempFile();
    for (let version = 1; version <= MIGRATIONS.length; version++) {
      // Each older Veronica version opened and closed the file with only its own migrations.
      const db = new Database(file);
      const current = db.pragma('user_version', { simple: true }) as number;
      db.exec(MIGRATIONS[current]);
      db.pragma(`user_version = ${current + 1}`);
      db.close();
    }
    const stepwise = new Database(file, { readonly: true });
    expect(schemaOf(stepwise)).toEqual(schemaOf(fresh));
    expect(schemaOf(fresh).version).toBe(MIGRATIONS.length);
    stepwise.close();
    fresh.close();
  });

  it('an interrupted upgrade leaves the old schema; once the cause is gone, the next start completes it', () => {
    const file = tempFile();
    const old = new Database(file);
    for (let v = 0; v < 4; v++) {
      old.exec(MIGRATIONS[v]);
      old.pragma(`user_version = ${v + 1}`);
    }
    old.prepare(
      `INSERT INTO settings (id, business_name, owner_name, business_phone, default_duration_minutes, reminder_template, on_my_way_template, updated_at)
       VALUES (1, 'Fiction Shine', '', '', 120, 'Hi {client}', 'On my way {client}', '2026-11-01T00:00:00Z')`,
    ).run();
    old.exec('CREATE TABLE request_log (id INTEGER PRIMARY KEY)'); // makes migration 5 fail part-way
    old.close();
    expect(() => openDatabase(file)).toThrow();
    const stuck = new Database(file);
    expect(stuck.pragma('user_version', { simple: true })).toBe(4);
    stuck.exec('DROP TABLE request_log');
    stuck.close();
    const resumed = openDatabase(file);
    expect(resumed.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    expect(resumed.prepare('SELECT business_name, revision FROM settings').get()).toEqual({ business_name: 'Fiction Shine', revision: 1 });
    expect(resumed.pragma('integrity_check', { simple: true })).toBe('ok');
    resumed.close();
  });
});

describe('backup → restore → restart keeps every row and every money figure (I08-4)', () => {
  it('a working database, restored into a fresh file and reopened, is identical', async () => {
    const source = fileApp(tempFile());
    const { http } = source;
    const settings = (await http.get('/api/settings')).body;
    await http.put('/api/settings').send({ ...settings, businessName: 'Fiction Shine Co.', timeZone: 'America/Denver' });
    const client = (await http.post('/api/clients').send({ name: 'Ivy Integration', phone: '555-010-0188', address: '1 Fable Way', defaultPrice: '125', notes: 'Fictional key note' })).body;
    const repeat = (await http.post('/api/appointments').send({ clientName: 'Ivy Integration', clientId: client.id, date: '2026-10-05', time: '09:00', price: '125', repeat: 'biweekly' })).body.appointment;
    const oneOff = (await http.post('/api/appointments').send({ clientName: 'Otto Oneoff', date: '2026-10-07', time: '13:00', price: '90' })).body.appointment;
    await http.post(`/api/appointments/${repeat.id}/status`).send({ status: 'completed' });
    await http.post(`/api/appointments/${repeat.id}/payment`).send({ paymentStatus: 'paid', paidOn: '2026-10-06' });
    await http.post(`/api/appointments/${repeat.id}/payment-date`).send({ paidOn: '2026-10-05' });
    await http.post(`/api/appointments/${oneOff.id}/status`).send({ status: 'completed' });
    await http.post(`/api/appointments/${oneOff.id}/status`).send({ status: 'canceled' }).catch(() => undefined);
    await http.post(`/api/clients/${client.id}/archive`).send({});
    await http.post(`/api/clients/${client.id}/restore`).send({});

    const report = async (h: typeof http) => (await h.get('/api/finance?period=month&date=2026-10-15')).body;
    const view = async (h: typeof http) => ({
      clients: (await h.get('/api/clients')).body,
      october: (await h.get('/api/appointments?from=2026-10-01&to=2026-10-31')).body,
      unpaid: (await h.get('/api/appointments/unpaid')).body,
      payments: (await h.get(`/api/appointments/${repeat.id}/payments`)).body,
      settings: (await h.get('/api/settings')).body,
      money: await report(h),
    });
    const before = await view(http);
    expect(before.money).toBeTruthy();
    const backup = (await http.get('/api/backup')).body;
    expect(backup.app).toBe('veronica');

    // Restore into a brand-new file, then "restart" (close and reopen through a new app).
    const targetFile = tempFile();
    const target = openDatabase(targetFile);
    const counts = restoreData(target, backup);
    expect(counts.clients).toBe(2);
    target.close();
    const restarted = fileApp(targetFile);
    const after = await view(restarted.http);
    expect(after).toEqual(before);
    expect(exportData(restarted.db)).toMatchObject({ settings: backup.settings, clients: backup.clients, series: backup.series, appointments: backup.appointments, payment_events: backup.payment_events });
    expect(restarted.db.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(restarted.db.pragma('foreign_key_check')).toEqual([]);
    source.db.close();
    restarted.db.close();
  });
});

describe('supported backup versions (I08-4 backup version matrix)', () => {
  /** A database exactly as Veronica schema `version` left it, with one fictional client, cleaning and settings row. */
  function databaseAtVersion(version: number): string {
    const file = tempFile();
    const db = new Database(file);
    for (let v = 0; v < version; v++) {
      db.exec(MIGRATIONS[v]);
      db.pragma(`user_version = ${v + 1}`);
    }
    db.prepare(
      `INSERT INTO settings (id, business_name, owner_name, business_phone, default_duration_minutes, reminder_template, on_my_way_template, updated_at)
       VALUES (1, 'Matrix Shine', '', '', 120, 'Hi {client}', 'On my way {client}', '2026-11-01T00:00:00Z')`,
    ).run();
    db.prepare(
      `INSERT INTO clients (id, name, name_key, phone, address, notes, default_price_cents, created_at, updated_at)
       VALUES (1, 'Vera Version', 'vera version', '555-010-0177', '7 Schema Street', 'Fictional gate note', 13000, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`,
    ).run();
    db.prepare(
      `INSERT INTO appointments (id, client_id, date, time, duration_minutes, price_cents, status, payment_status, created_at, updated_at)
       VALUES (1, 1, '2026-11-03', '09:00', 120, 13000, 'completed', 'paid', '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z')`,
    ).run();
    db.close();
    return file;
  }

  for (let version = 1; version <= MIGRATIONS.length; version++) {
    it(`a backup made by schema ${version} (as a .db copy and as JSON) restores into this version with nothing lost`, () => {
      const old = databaseAtVersion(version);
      const fromDb = readBackupFile(old);
      expect(fromDb.schemaVersion).toBe(version);
      const jsonFile = path.join(path.dirname(old), `veronica-backup-matrix-${version}.json`);
      fs.writeFileSync(jsonFile, JSON.stringify(fromDb));
      for (const backup of [fromDb, readBackupFile(jsonFile)]) {
        const db = openDatabase(tempFile());
        const counts = restoreData(db, backup);
        expect(counts).toMatchObject({ clients: 1, appointments: 1, series: 0, payment_events: 0 });
        expect(db.prepare('SELECT name, notes, default_price_cents FROM clients').get()).toEqual({ name: 'Vera Version', notes: 'Fictional gate note', default_price_cents: 13000 });
        // A payment marked before received dates existed keeps an unknown date (never guessed).
        expect(db.prepare('SELECT status, payment_status, paid_on, revision FROM appointments').get()).toEqual({ status: 'completed', payment_status: 'paid', paid_on: null, revision: 1 });
        expect(db.prepare('SELECT business_name FROM settings').get()).toEqual({ business_name: 'Matrix Shine' });
        expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
        db.close();
      }
    });
  }

  it('a backup from a newer version is refused before anything changes (its extra data would be lost)', () => {
    const db = openDatabase(tempFile());
    const before = exportData(db);
    const newer = { ...exportData(db), schemaVersion: MIGRATIONS.length + 1 };
    expect(() => restoreData(db, newer)).toThrow(/newer version of Veronica/);
    const file = tempFile();
    const future = new Database(file);
    for (let v = 0; v < MIGRATIONS.length; v++) future.exec(MIGRATIONS[v]);
    future.pragma(`user_version = ${MIGRATIONS.length + 1}`);
    future.prepare(`INSERT INTO settings (id, business_name, owner_name, business_phone, default_duration_minutes, reminder_template, on_my_way_template, updated_at)
       VALUES (1, 'Future Shine', '', '', 120, 'Hi', 'On my way', '2026-11-01T00:00:00Z')`).run();
    future.close();
    expect(() => readBackupFile(file)).toThrow(/^This backup was made by a newer version of Veronica/);
    expect(exportData(db).settings).toEqual(before.settings);
    db.close();
  });
});
