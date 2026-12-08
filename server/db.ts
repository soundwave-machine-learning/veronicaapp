/**
 * SQLite database: one file on disk, opened once when the server starts.
 *
 * Schema changes are plain SQL migrations below. Each migration runs once;
 * the number of applied migrations is kept in SQLite's built-in
 * `user_version`. To change the schema later, ADD a new entry to the end of
 * MIGRATIONS — never edit one that has already shipped.
 */
import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_BUSINESS_NAME, DEFAULT_ON_MY_WAY_TEMPLATE, DEFAULT_REMINDER_TEMPLATE } from '../shared/templates.js';

export type DB = Database.Database;

export const MIGRATIONS: readonly string[] = [
  // 1: initial schema
  `
  CREATE TABLE settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    business_name TEXT NOT NULL,
    owner_name TEXT NOT NULL DEFAULT '',
    business_phone TEXT,
    default_duration_minutes INTEGER NOT NULL DEFAULT 120,
    reminder_template TEXT NOT NULL,
    on_my_way_template TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE clients (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    name_key TEXT NOT NULL,
    phone TEXT,
    address TEXT,
    notes TEXT,
    default_price_cents INTEGER,
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX clients_name_key ON clients(name_key);

  CREATE TABLE series (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
    frequency TEXT NOT NULL CHECK (frequency IN ('weekly', 'biweekly', 'monthly')),
    start_date TEXT NOT NULL,
    time TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL,
    price_cents INTEGER,
    notes TEXT,
    next_index INTEGER NOT NULL DEFAULT 0,
    ends_on TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX series_client ON series(client_id);

  CREATE TABLE appointments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
    series_id INTEGER REFERENCES series(id) ON DELETE RESTRICT,
    series_index INTEGER,
    date TEXT NOT NULL,
    time TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL,
    price_cents INTEGER,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'completed', 'canceled')),
    payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'paid')),
    request_id TEXT UNIQUE,
    completed_at TEXT,
    canceled_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX appointments_date ON appointments(date, time);
  CREATE INDEX appointments_client ON appointments(client_id, date);
  CREATE INDEX appointments_series ON appointments(series_id, date);
  `,
  // 2: private app values (the random key that signs login cookies). Not business data.
  `
  CREATE TABLE app_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  // 3 (v1.1 Sprint-02): routine cleaning preferences and a usual length per client. Both optional.
  // The existing clients.notes column stays the private notes field (gate codes, keys); old notes are
  // left exactly where they are, because nobody can tell automatically which text is sensitive.
  `
  ALTER TABLE clients ADD COLUMN preferences TEXT;
  ALTER TABLE clients ADD COLUMN default_duration_minutes INTEGER
    CHECK (default_duration_minutes IS NULL OR (default_duration_minutes BETWEEN 15 AND 720));
  `,
  // 4 (v1.1 Sprint-03): when money actually arrived. paid_on is the business date the owner confirms the
  // payment was received; paid_at is the exact instant (UTC) Veronica recorded it. Both stay NULL for
  // payments marked before this version: that date is unknown and is never guessed (not the cleaning
  // date, not the upgrade date). payment_events keeps a simple history of marks, reversals and date
  // corrections so a reversal is traceable. An event outlives a planned cleaning that is later removed
  // (appointment_id becomes NULL; client and service date stay).
  `
  ALTER TABLE appointments ADD COLUMN paid_on TEXT
    CHECK (paid_on IS NULL OR paid_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]');
  ALTER TABLE appointments ADD COLUMN paid_at TEXT;
  CREATE INDEX appointments_paid_on ON appointments(paid_on);

  CREATE TABLE payment_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
    client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
    service_date TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('paid', 'unpaid', 'date_changed')),
    paid_on TEXT,
    previous_paid_on TEXT,
    amount_cents INTEGER CHECK (amount_cents IS NULL OR amount_cents >= 0),
    request_id TEXT UNIQUE,
    created_at TEXT NOT NULL
  );
  CREATE INDEX payment_events_appointment ON payment_events(appointment_id, id);
  `,
  // 5 (v1.1 Sprint-06): safe use from several devices, and one business time zone (SUP-3).
  // - revision: goes up by one on every change of a client, cleaning or the settings, so a save made
  //   from an out-of-date screen is refused instead of silently overwriting a newer change.
  //   Existing rows start at 1.
  // - request_log: request ids already handled, so a double tap or a retry has one effect.
  //   Kept 30 days. Not part of backups (it describes requests, not business data).
  // - settings.time_zone: the business's own time zone (IANA name). NULL means not chosen yet:
  //   the server's TZ is used, exactly as before.
  `
  ALTER TABLE clients ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1);
  ALTER TABLE appointments ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1);
  ALTER TABLE settings ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1);
  ALTER TABLE settings ADD COLUMN time_zone TEXT CHECK (time_zone IS NULL OR length(time_zone) BETWEEN 1 AND 64);

  CREATE TABLE request_log (
    request_id TEXT PRIMARY KEY,
    scope TEXT NOT NULL,
    payload_hash TEXT NOT NULL,
    resource_id INTEGER,
    created_at TEXT NOT NULL
  );
  CREATE INDEX request_log_created ON request_log(created_at);
  `,
];

export function openDatabase(filename: string): DB {
  if (filename !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
  }
  const db = new Database(filename);
  if (filename !== ':memory:') db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  migrate(db);
  return db;
}

export function migrate(db: DB): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  if (current > MIGRATIONS.length) {
    // Never let older code write to a database created by newer code.
    throw new Error(
      `This database was created by a newer version of Veronica (schema ${current}, this version knows ${MIGRATIONS.length}). ` +
        'Deploy the newer version again instead.',
    );
  }
  for (let version = current; version < MIGRATIONS.length; version++) {
    db.transaction(() => {
      db.exec(MIGRATIONS[version]);
      db.pragma(`user_version = ${version + 1}`);
    })();
  }
  ensureSettingsRow(db);
}

function ensureSettingsRow(db: DB): void {
  db.prepare(
    `INSERT OR IGNORE INTO settings
      (id, business_name, owner_name, business_phone, default_duration_minutes, reminder_template, on_my_way_template, updated_at)
     VALUES (1, ?, '', NULL, 120, ?, ?, ?)`,
  ).run(DEFAULT_BUSINESS_NAME, DEFAULT_REMINDER_TEMPLATE, DEFAULT_ON_MY_WAY_TEMPLATE, new Date().toISOString());
}

/**
 * A random secret kept inside the database, used to sign login cookies when
 * SESSION_SECRET is not set. Created once and reused after restarts.
 */
export function getSessionSecret(db: DB): string {
  const row = db.prepare("SELECT value FROM app_meta WHERE key = 'session_secret'").get() as { value: string } | undefined;
  if (row) return row.value;
  const secret = crypto.randomBytes(32).toString('hex');
  db.prepare("INSERT OR IGNORE INTO app_meta (key, value) VALUES ('session_secret', ?)").run(secret);
  return (db.prepare("SELECT value FROM app_meta WHERE key = 'session_secret'").get() as { value: string }).value;
}
