import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrate, MIGRATIONS, openDatabase, type DB } from '../../server/db';
import { exportData, restoreData, type BackupData } from '../../server/backup';

/**
 * Schema upgrades (v1.1). Every supported older schema must upgrade to the current one without losing
 * or changing any recorded value, and backups must restore the same data. Fictional data only.
 */
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veronica-migrations-'));
let counter = 0;
const tempFile = () => path.join(dir, `db-${process.pid}-${++counter}.db`);

/** A database exactly as an older Veronica version left it (first `version` migrations only). */
function databaseAtVersion(version: number, file = tempFile()): DB {
  const db = new Database(file);
  db.pragma('foreign_keys = ON');
  for (let v = 0; v < version; v++) {
    db.exec(MIGRATIONS[v]);
    db.pragma(`user_version = ${v + 1}`);
  }
  return db;
}

/** Fictional business data written with the schema-2 columns (the v1.0 / Sprint-01 production schema). */
function fillVersion2(db: DB) {
  const t = '2026-11-01T15:00:00.000Z';
  db.prepare(
    `INSERT INTO settings (id, business_name, owner_name, business_phone, default_duration_minutes, reminder_template, on_my_way_template, updated_at)
     VALUES (1, 'Sparkle Fiction Cleaning', 'Pat Example', '(555) 010-0100', 150, 'Hi {client}', 'On my way {client}', ?)`,
  ).run(t);
  const client = db.prepare(
    `INSERT INTO clients (id, name, name_key, phone, address, notes, default_price_cents, archived_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  client.run(1, 'Maria Johnson', 'maria johnson', '(555) 010-0101', '123 Main Street', 'Gate code 4321 (fictional).\nDog: Biscuit', 12000, null, t, t);
  client.run(2, 'Robert Davis', 'robert davis', null, null, null, null, '2026-11-20T10:00:00.000Z', t, t);
  db.prepare(
    `INSERT INTO series (id, client_id, frequency, start_date, time, duration_minutes, price_cents, notes, next_index, ends_on, created_at, updated_at)
     VALUES (1, 1, 'monthly', '2026-01-31', '10:00', 150, 12000, NULL, 3, NULL, ?, ?)`,
  ).run(t, t);
  const appt = db.prepare(
    `INSERT INTO appointments (id, client_id, series_id, series_index, date, time, duration_minutes, price_cents, notes, status,
       payment_status, request_id, completed_at, canceled_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  appt.run(1, 1, 1, 0, '2026-01-31', '10:00', 150, 12000, null, 'completed', 'paid', null, t, null, t, t);
  appt.run(2, 1, 1, 1, '2026-02-28', '10:00', 150, 12000, 'Bring bags', 'completed', 'unpaid', null, t, null, t, t);
  appt.run(3, 1, 1, 2, '2026-03-31', '10:00', 150, 12000, null, 'scheduled', 'paid', null, null, null, t, t);
  appt.run(4, 2, null, null, '2026-11-02', '13:30', 90, null, null, 'canceled', 'paid', 'req-1', null, t, t, t);
}

const table = (db: DB, name: string) => db.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all() as Record<string, unknown>[];
const pick = (rows: Record<string, unknown>[], columns: string[]) => rows.map((r) => Object.fromEntries(columns.map((c) => [c, r[c]])));
const columnsOf = (db: DB, name: string) => (db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map((c) => c.name);

describe('schema migrations', () => {
  it('a brand-new database reaches the latest schema and passes integrity checks', () => {
    const db = openDatabase(tempFile());
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  for (let version = 0; version < MIGRATIONS.length; version++) {
    it(`upgrades an empty schema-${version} database to schema ${MIGRATIONS.length}`, () => {
      const file = tempFile();
      databaseAtVersion(version, file).close();
      const db = openDatabase(file);
      expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
      db.close();
    });
  }

  it('upgrading a schema-2 database keeps every recorded value, ID, status and payment exactly', () => {
    const file = tempFile();
    const old = databaseAtVersion(2, file);
    fillVersion2(old);
    const before = Object.fromEntries(['settings', 'clients', 'series', 'appointments'].map((t) => [t, table(old, t)]));
    const oldColumns = Object.fromEntries(['settings', 'clients', 'series', 'appointments'].map((t) => [t, columnsOf(old, t)]));
    old.close();

    const db = openDatabase(file);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    for (const name of ['settings', 'clients', 'series', 'appointments']) {
      expect(pick(table(db, name), oldColumns[name]), name).toEqual(before[name]);
    }
    // New client fields start empty: nothing is guessed or copied from the old notes.
    expect(pick(table(db, 'clients'), ['notes', 'preferences', 'default_duration_minutes'])).toEqual([
      { notes: 'Gate code 4321 (fictional).\nDog: Biscuit', preferences: null, default_duration_minutes: null },
      { notes: null, preferences: null, default_duration_minutes: null },
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
  });

  it('a backup of an upgraded database restores to identical data in a fresh database', () => {
    const file = tempFile();
    const old = databaseAtVersion(2, file);
    fillVersion2(old);
    old.close();
    const upgraded = openDatabase(file);
    const backup = exportData(upgraded);

    const fresh = openDatabase(tempFile());
    restoreData(fresh, JSON.parse(JSON.stringify(backup)) as BackupData);
    const again = exportData(fresh);
    expect({ ...again, exportedAt: null }).toEqual({ ...backup, exportedAt: null });
  });

  it('an old schema-2 JSON backup (without the new columns) restores into the current schema', () => {
    const old = databaseAtVersion(2);
    fillVersion2(old);
    const oldBackup: BackupData = {
      app: 'veronica',
      exportedAt: '2026-11-30T00:00:00.000Z',
      schemaVersion: 2,
      settings: table(old, 'settings'),
      clients: table(old, 'clients'),
      series: table(old, 'series'),
      appointments: table(old, 'appointments'),
    };
    const db = openDatabase(tempFile());
    expect(restoreData(db, oldBackup)).toEqual({ settings: 1, clients: 2, series: 1, appointments: 4, payment_events: 0 });
    expect(pick(table(db, 'appointments'), ['id', 'status', 'payment_status', 'price_cents'])).toEqual(
      pick(oldBackup.appointments, ['id', 'status', 'payment_status', 'price_cents']),
    );
  });

  it('a failed upgrade changes nothing: the schema version and data stay as they were', () => {
    const file = tempFile();
    const old = databaseAtVersion(2, file);
    fillVersion2(old);
    // Simulate a half-applied or conflicting change so migration 3 fails part-way.
    old.exec('ALTER TABLE clients ADD COLUMN default_duration_minutes INTEGER');
    const before = table(old, 'appointments');
    old.close();

    expect(() => openDatabase(file)).toThrow();
    const after = new Database(file, { readonly: true });
    expect(after.pragma('user_version', { simple: true })).toBe(2);
    expect(columnsOf(after, 'clients')).not.toContain('preferences');
    expect(table(after, 'appointments')).toEqual(before);
    after.close();
  });

  it('Sprint-03 upgrade (schema 3 to 4): legacy payments keep Paid, and their received date stays unknown', () => {
    const file = tempFile();
    const old = databaseAtVersion(3, file);
    fillVersion2(old);
    old.close();
    const db = openDatabase(file);
    expect(pick(table(db, 'appointments'), ['id', 'payment_status', 'paid_on', 'paid_at'])).toEqual([
      { id: 1, payment_status: 'paid', paid_on: null, paid_at: null },
      { id: 2, payment_status: 'unpaid', paid_on: null, paid_at: null },
      { id: 3, payment_status: 'paid', paid_on: null, paid_at: null },
      { id: 4, payment_status: 'paid', paid_on: null, paid_at: null },
    ]);
    // No history is invented for old payments.
    expect(table(db, 'payment_events')).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('a failed Sprint-03 upgrade rolls back: schema stays 3 and payments are unchanged', () => {
    const file = tempFile();
    const old = databaseAtVersion(3, file);
    fillVersion2(old);
    // A conflicting table makes migration 4 fail after its first statements ran.
    old.exec('CREATE TABLE payment_events (id INTEGER PRIMARY KEY)');
    const before = table(old, 'appointments');
    old.close();
    expect(() => openDatabase(file)).toThrow();
    const after = new Database(file, { readonly: true });
    expect(after.pragma('user_version', { simple: true })).toBe(3);
    expect(columnsOf(after, 'appointments')).not.toContain('paid_on');
    expect(table(after, 'appointments')).toEqual(before);
    after.close();
  });

  it('an old schema-3 JSON backup (no payment history) restores; payments stay Paid with unknown dates', () => {
    const old = databaseAtVersion(3);
    fillVersion2(old);
    const oldBackup = {
      app: 'veronica',
      exportedAt: '2026-12-01T00:00:00.000Z',
      schemaVersion: 3,
      settings: table(old, 'settings'),
      clients: table(old, 'clients'),
      series: table(old, 'series'),
      appointments: table(old, 'appointments'),
    } as BackupData;
    const db = openDatabase(tempFile());
    expect(restoreData(db, oldBackup)).toMatchObject({ appointments: 4, payment_events: 0 });
    expect(pick(table(db, 'appointments'), ['payment_status', 'paid_on'])).toEqual([
      { payment_status: 'paid', paid_on: null },
      { payment_status: 'unpaid', paid_on: null },
      { payment_status: 'paid', paid_on: null },
      { payment_status: 'paid', paid_on: null },
    ]);
  });

  it('Sprint-06 upgrade (schema 4 to 5): every value kept, revisions start at 1, no time zone chosen', () => {
    const file = tempFile();
    const old = databaseAtVersion(4, file);
    fillVersion2(old);
    const before = { clients: table(old, 'clients'), appointments: table(old, 'appointments'), settings: table(old, 'settings') };
    old.close();
    const db = openDatabase(file);
    expect(db.pragma('user_version', { simple: true })).toBe(MIGRATIONS.length);
    for (const name of ['clients', 'appointments', 'settings'] as const) {
      const rows = table(db, name);
      expect(rows.map((row) => row.revision)).toEqual(before[name].map(() => 1));
      // Every value that was there before is unchanged.
      expect(rows.map((row) => Object.fromEntries(Object.keys(before[name][0]).map((c) => [c, row[c]])))).toEqual(before[name]);
    }
    expect(table(db, 'settings')[0].time_zone).toBeNull();
    expect(table(db, 'request_log')).toEqual([]);
    expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
    expect(db.pragma('foreign_key_check')).toEqual([]);
  });

  it('a failed Sprint-06 upgrade rolls back: schema stays 4 and no revision column appears', () => {
    const file = tempFile();
    const old = databaseAtVersion(4, file);
    fillVersion2(old);
    // A conflicting table makes migration 5 fail after its ALTER TABLE statements ran.
    old.exec('CREATE TABLE request_log (id INTEGER PRIMARY KEY)');
    const before = table(old, 'appointments');
    old.close();
    expect(() => openDatabase(file)).toThrow();
    const after = new Database(file, { readonly: true });
    expect(after.pragma('user_version', { simple: true })).toBe(4);
    expect(columnsOf(after, 'appointments')).not.toContain('revision');
    expect(columnsOf(after, 'settings')).not.toContain('time_zone');
    expect(table(after, 'appointments')).toEqual(before);
    after.close();
  });

  it('an old schema-4 JSON backup (no revisions) restores into schema 5 with revision 1', () => {
    const old = databaseAtVersion(4);
    fillVersion2(old);
    const oldBackup = {
      app: 'veronica',
      exportedAt: '2026-12-01T00:00:00.000Z',
      schemaVersion: 4,
      settings: table(old, 'settings'),
      clients: table(old, 'clients'),
      series: table(old, 'series'),
      appointments: table(old, 'appointments'),
      payment_events: [],
    } as BackupData;
    const db = openDatabase(tempFile());
    expect(restoreData(db, oldBackup)).toMatchObject({ clients: 2, appointments: 4 });
    expect(table(db, 'appointments').map((row) => row.revision)).toEqual([1, 1, 1, 1]);
    expect(table(db, 'settings')[0]).toMatchObject({ revision: 1, time_zone: null, business_name: 'Sparkle Fiction Cleaning' });
    // A current backup carries revisions and the chosen zone, and restores them exactly.
    db.prepare("UPDATE settings SET time_zone = 'America/Denver', revision = 3").run();
    const again = openDatabase(tempFile());
    restoreData(again, exportData(db));
    expect(table(again, 'settings')[0]).toMatchObject({ revision: 3, time_zone: 'America/Denver' });
  });

  it('refuses to open a database created by a newer version', () => {
    const db = new Database(':memory:');
    db.pragma(`user_version = ${MIGRATIONS.length + 1}`);
    expect(() => migrate(db)).toThrow(/newer version of Veronica/);
  });
});
