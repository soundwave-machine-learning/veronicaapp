/** Start Veronica: `npm start` (production) or `npm run dev` (development). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (fs.existsSync('.env')) process.loadEnvFile('.env');

const { openDatabase, getSessionSecret } = await import('./db.js');
const { createApp } = await import('./app.js');
const { authConfigFromEnv } = await import('./auth.js');
const { ensureSeriesThrough } = await import('./appointments.js');
const { describeHost, listenHost } = await import('./network.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const isProduction = process.env.NODE_ENV === 'production';
const port = Number(process.env.PORT) || 3000;
const host = listenHost(process.env);

/** Stop with a plain explanation instead of running in an unsafe way. */
function refuseToStart(message: string): never {
  console.error(`\nVeronica did not start: ${message}\n`);
  process.exit(1);
}

// In production these protect the customer data:
// - DATABASE_PATH must be set explicitly, so the database is never silently
//   created inside the app folder (which many hosts wipe on every deploy).
// - APP_PASSWORD must be set, so client details are never public.
if (isProduction) {
  if (!process.env.DATABASE_PATH?.trim()) {
    refuseToStart('DATABASE_PATH is not set. Point it at a file on a persistent disk, for example /var/data/veronica.db.');
  }
  const password = process.env.APP_PASSWORD?.trim() ?? '';
  if (!password) refuseToStart('APP_PASSWORD is not set. Choose the password used to open Veronica.');
  if (password.length < 8) refuseToStart('APP_PASSWORD is too short. Use at least 8 characters.');
}

const databasePath = path.resolve(process.env.DATABASE_PATH?.trim() || './data/veronica.db');
let db: ReturnType<typeof openDatabase>;
try {
  db = openDatabase(databasePath);
} catch (error) {
  refuseToStart(`the database at ${databasePath} could not be opened (${(error as Error).message}).`);
}
ensureSeriesThrough(db);

const auth = authConfigFromEnv(process.env, getSessionSecret(db));
if (!auth.password) {
  console.warn('Note: APP_PASSWORD is not set, so anyone who can reach this computer can open Veronica. Fine for local use only.');
}

// In production the built web app lives in dist/client (next to dist/server).
const staticDir = process.env.STATIC_DIR || path.resolve(here, '../../client');
const app = createApp({ db, auth, staticDir: isProduction || process.env.STATIC_DIR ? staticDir : undefined });

// Express 5 passes start-up errors (such as the port already being in use)
// to this callback instead of throwing, so check for one before saying we are running.
const onListening = (error?: Error) => {
  if (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EADDRINUSE') {
      refuseToStart(`port ${port} is already in use. Another copy of Veronica (or another program) may be running.`);
    }
    refuseToStart(`it could not listen on port ${port} (${error.message}).`);
  }
  console.log(`Veronica is running on port ${port} (${describeHost(host)}). Database: ${databasePath}`);
};
const server = host === undefined ? app.listen(port, onListening) : app.listen(port, host, onListening);

// The host sends SIGTERM before a restart or redeploy: finish, close the database cleanly, exit.
// The two log lines are the evidence, in the host's logs, that a stop was graceful (RELEASE-RC SUP-4).
let stopping = false;
function shutdown(signal: NodeJS.Signals) {
  if (stopping) return;
  stopping = true;
  console.log(`Veronica is stopping (${signal}): finishing open requests.`);
  server.close(() => {
    db.close();
    console.log('Veronica stopped cleanly. The database is closed.');
    process.exit(0);
  });
  server.closeIdleConnections();
  setTimeout(() => {
    db.close();
    console.log('Veronica stopped after waiting 5 seconds for open connections. The database is closed.');
    process.exit(0);
  }, 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
