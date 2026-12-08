/** The web server: JSON API under /api plus the built web app. */
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { getSessionSecret, type DB } from './db.js';
import { exportData } from './backup.js';
import { ConflictError, UserError } from './errors.js';
import { atomic, onceOnly, readRequestId, StaleError } from './sync.js';
import { getSettings, updateSettings } from './settings.js';
import { archiveClient, createClient, getClient, listClients, restoreClient, updateClient } from './clients.js';
import {
  createAppointment,
  getAppointment,
  listAppointments,
  listUnpaid,
  nextScheduledAfter,
  setStatus,
  stopRepeating,
  updateAppointment,
} from './appointments.js';
import { correctPaymentDate, listPaymentEvents, recordPayment } from './payments.js';
import { financeCsv, financeReport, readRange } from './finance.js';
import { businessTimeZone, serverToday } from './time.js';
import { businessDates } from '../shared/businessTime.js';
import { toOfflineItem, type OfflineSnapshot } from '../shared/offline.js';
import { authConfigFromEnv, isAuthenticated, loginHandler, logoutHandler, offlineIdentity, requireAuth, type AuthConfig } from './auth.js';

export interface AppOptions {
  db: DB;
  auth?: AuthConfig;
  /** Folder with the built web app (dist/client). Omit in development/tests. */
  staticDir?: string;
  logErrors?: boolean;
}

function idParam(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new UserError('We could not find that. It may have been removed.', 404);
  return id;
}

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function createApp(options: AppOptions) {
  const { db } = options;
  const auth = options.auth ?? authConfigFromEnv(process.env, getSessionSecret(db));
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
    // Behind the host's HTTPS proxy, tell browsers to always use HTTPS.
    if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self'; font-src 'self' data:; " +
        "script-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    );
    next();
  });

  /**
   * A write, safe to repeat: one IMMEDIATE transaction holding the request-id check, the revision check
   * (inside `run`) and the change itself. See sync.ts.
   */
  const write = <T>(
    req: Request,
    scope: string,
    run: () => T,
    replay: (resourceId: number | null) => T,
    resourceOf: (result: T) => number | null = () => null,
  ): T => atomic(db, () => onceOnly(db, readRequestId(req.body?.requestId), scope, req.body ?? {}, run, resourceOf, replay));

  const api = express.Router();
  api.use(express.json({ limit: '100kb' }));
  api.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // ---- Session (open to everyone) ----
  api.get('/session', (req, res) => {
    const authenticated = isAuthenticated(auth, req);
    // The offline identity fingerprint is given only to a signed-in device (Sprint-07).
    res.json({ authRequired: Boolean(auth.password), authenticated, ...(authenticated ? { identity: offlineIdentity(auth) } : {}) });
  });
  api.post('/login', loginHandler(auth));
  api.post('/logout', logoutHandler(auth));
  api.get('/health', (_req, res) => {
    db.prepare('SELECT 1').get();
    res.json({ ok: true });
  });

  // ---- Everything below needs the password (when one is set) ----
  api.use(requireAuth(auth));

  // The business calendar: its time zone and today's business date.
  api.get('/time', (_req, res) => {
    const timeZone = businessTimeZone(db);
    const chosen = Boolean(getSettings(db).timeZone);
    res.json({ timeZone, chosen, ...businessDates(timeZone) });
  });

  // Offline schedule (Sprint-07): business today and tomorrow, allowlisted fields only (shared/offline.ts).
  // Canceled cleanings are left out. Never cached (no-store, like every /api answer).
  api.get('/offline/schedule', (_req, res) => {
    const timeZone = businessTimeZone(db);
    const { today, tomorrow } = businessDates(timeZone);
    const items = listAppointments(db, { from: today, to: tomorrow })
      .filter((appointment) => appointment.status !== 'canceled')
      .map(toOfflineItem);
    const snapshot: OfflineSnapshot = {
      version: 1,
      identity: offlineIdentity(auth),
      timeZone,
      today,
      tomorrow,
      generatedAt: new Date().toISOString(),
      items,
    };
    res.json(snapshot);
  });

  api.get('/settings', (_req, res) => {
    res.json(getSettings(db));
  });
  api.put('/settings', (req, res) => {
    res.json(write(req, 'settings:update', () => updateSettings(db, req.body ?? {}), () => getSettings(db)));
  });

  api.get('/clients', (req, res) => {
    res.json(listClients(db, { search: queryString(req.query.search), archived: req.query.archived === 'true' }));
  });
  api.post('/clients', (req, res) => {
    let replayed = false;
    const client = write(
      req,
      'clients:create',
      () => createClient(db, req.body ?? {}),
      (id) => {
        replayed = true;
        return getClient(db, id ?? 0);
      },
      (created) => created.id,
    );
    res.status(replayed ? 200 : 201).json(client);
  });
  api.get('/clients/:id', (req, res) => {
    const id = idParam(req);
    const client = getClient(db, id);
    res.json({ ...client, appointments: listAppointments(db, { clientId: id }) });
  });
  api.put('/clients/:id', (req, res) => {
    const id = idParam(req);
    res.json(write(req, `clients:${id}:update`, () => updateClient(db, id, req.body ?? {}), () => getClient(db, id)));
  });
  api.post('/clients/:id/archive', (req, res) => {
    const id = idParam(req);
    res.json(
      write(req, `clients:${id}:archive`, () => archiveClient(db, id, req.body?.today, req.body?.expectedRevision), () => getClient(db, id)),
    );
  });
  api.post('/clients/:id/restore', (req, res) => {
    const id = idParam(req);
    res.json(write(req, `clients:${id}:restore`, () => restoreClient(db, id, req.body?.expectedRevision), () => getClient(db, id)));
  });

  api.get('/appointments', (req, res) => {
    res.json(listAppointments(db, { from: queryString(req.query.from), to: queryString(req.query.to) }));
  });
  api.get('/appointments/next', (req, res) => {
    res.json({ appointment: nextScheduledAfter(db, queryString(req.query.after) ?? '') });
  });
  api.get('/appointments/unpaid', (_req, res) => {
    res.json(listUnpaid(db));
  });
  api.post('/appointments', (req, res) => {
    const result = write(
      req,
      'appointments:create',
      () => createAppointment(db, req.body ?? {}),
      (id) => {
        const appointment = getAppointment(db, id ?? 0);
        return { appointment, client: getClient(db, appointment.clientId), createdCount: 0, clientCreated: false, duplicate: true };
      },
      (created) => created.appointment.id,
    );
    res.status(result.duplicate ? 200 : 201).json(result);
  });
  api.get('/appointments/:id', (req, res) => {
    res.json(getAppointment(db, idParam(req)));
  });
  api.put('/appointments/:id', (req, res) => {
    const id = idParam(req);
    res.json(write(req, `appointments:${id}:update`, () => updateAppointment(db, id, req.body ?? {}), () => getAppointment(db, id)));
  });
  api.post('/appointments/:id/status', (req, res) => {
    const id = idParam(req);
    const body = req.body ?? {};
    res.json(
      write(
        req,
        `appointments:${id}:status`,
        () => setStatus(db, id, body.status, body.allowConflict === true, body.expectedRevision),
        () => getAppointment(db, id),
      ),
    );
  });
  api.post('/appointments/:id/payment', (req, res) => {
    const id = idParam(req);
    res.json(write(req, `appointments:${id}:payment`, () => recordPayment(db, id, req.body ?? {}), () => getAppointment(db, id)));
  });
  api.post('/appointments/:id/payment-date', (req, res) => {
    const id = idParam(req);
    res.json(
      write(req, `appointments:${id}:payment-date`, () => correctPaymentDate(db, id, req.body ?? {}), () => getAppointment(db, id)),
    );
  });
  api.get('/appointments/:id/payments', (req, res) => {
    res.json(listPaymentEvents(db, idParam(req)));
  });

  // Money summaries (operational, not tax statements). Business dates; weeks run Sunday to Saturday.
  api.get('/finance', (req, res) => {
    res.json(financeReport(db, readRange(req.query.period, req.query.date, serverToday(db))));
  });
  api.get('/finance/export.csv', (req, res) => {
    const report = financeReport(db, readRange(req.query.period, req.query.date, serverToday(db)));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="veronica-money-${report.range.from}-to-${report.range.to}.csv"`,
    );
    res.send(financeCsv(report));
  });
  api.post('/appointments/:id/stop-repeating', (req, res) => {
    const id = idParam(req);
    res.json(
      write(
        req,
        `appointments:${id}:stop-repeating`,
        () => stopRepeating(db, id, req.body?.today, req.body?.expectedRevision),
        () => ({ appointment: getAppointment(db, id), removed: 0 }),
      ),
    );
  });

  /** A complete copy of the business data as JSON (Settings → Download backup). */
  api.get('/backup', (_req, res) => {
    // The business date (business time zone), not the UTC date: a backup made in the evening is named for that day.
    const stamp = serverToday(db);
    res.setHeader('Content-Disposition', `attachment; filename="veronica-backup-${stamp}.json"`);
    res.json(exportData(db));
  });

  api.use((_req, res) => {
    res.status(404).json({ error: 'We could not find that. It may have been removed.' });
  });

  app.use('/api', api);

  if (options.staticDir && fs.existsSync(options.staticDir)) {
    const staticDir = options.staticDir;
    app.use(
      express.static(staticDir, {
        index: false,
        setHeaders(res, filePath) {
          if (filePath.includes(`${path.sep}assets${path.sep}`)) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          } else {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    // Every other page is handled by the web app itself.
    app.get(/.*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(staticDir, 'index.html'));
    });
  }

  // Friendly errors only. Details go to the server log, never to the screen.
  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(err);
    if (err instanceof ConflictError) {
      res.status(409).json({ error: err.message, field: err.field, code: err.code, conflict: err.conflict });
      return;
    }
    if (err instanceof StaleError) {
      res.status(409).json({ error: err.message, code: err.code, latest: err.latest });
      return;
    }
    if (err instanceof UserError) {
      res.status(err.status).json({ error: err.message, field: err.field, code: err.code });
      return;
    }
    const status = (err as { status?: number; type?: string })?.status;
    if (status === 400 || status === 413) {
      res.status(status).json({ error: 'Something about that request was not right. Please try again.' });
      return;
    }
    // Log what went wrong for the developer, but never the request body (it holds customer details).
    if (options.logErrors !== false) console.error('Unexpected error:', err instanceof Error ? err.stack : String(err));
    res.status(500).json({ error: 'Something went wrong on our side. Please try again in a moment.' });
  });

  return app;
}
