/**
 * Performance baseline (Sprint-08, I08-3). Repeatable, fictional data only, throwaway files only.
 *
 *   npm run build && npm run perf -- [output-dir]
 *
 * For each dataset (standard: 100 clients / ~1,000 cleanings; stress: 1,000 / ~10,000) it:
 *   1. builds a fresh database in a temporary folder (seeded random, so every run has the same data);
 *   2. starts the production server (dist) on 127.0.0.1 with a throwaway password;
 *   3. times common API requests (30 runs each: p50 / p95 / max, in ms);
 *   4. times screen loads in Chromium: cold (new browser profile) and warm (reload), until the screen's
 *      main content is visible.
 * Results are written as JSON and Markdown. Nothing touches the real database or .env.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { openDatabase } from '../server/db.js';
import { createClient } from '../server/clients.js';
import { createAppointment, setStatus } from '../server/appointments.js';
import { recordPayment } from '../server/payments.js';
import { addDays } from '../shared/dates.js';
import { businessDates, systemTimeZone } from '../shared/businessTime.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.resolve(process.argv[2] ?? path.join(repo, 'perf-results'));
const PASSWORD = 'perf-baseline-fictional-pass';
const RUNS = 30;

/** Small seeded random generator (mulberry32), so datasets are identical on every run. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const FIRST = ['Ava', 'Ben', 'Cora', 'Dev', 'Eli', 'Faye', 'Gus', 'Hana', 'Ira', 'Juno', 'Kai', 'Lia', 'Milo', 'Nia', 'Omar', 'Pia'];
const LAST = ['Fable', 'Fiction', 'Sample', 'Example', 'Placeholder', 'Testwood', 'Mockridge', 'Demoson'];
const TIMES = ['08:00', '09:00', '10:30', '12:00', '13:30', '15:00', '16:30'];

function seed(file: string, clients: number, cleanings: number) {
  const db = openDatabase(file);
  const rand = random(clients * 7 + cleanings);
  const today = businessDates(systemTimeZone()).today;
  const started = Date.now();
  const ids: { id: number; name: string }[] = [];
  db.transaction(() => {
    for (let i = 0; i < clients; i++) {
      const name = `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]} ${i + 1}`;
      const client = createClient(db, {
        name,
        phone: `555-010-${String(1000 + (i % 9000)).slice(-4)}`,
        address: `${i + 1} Fictional Street, Springfield`,
        defaultPrice: String(80 + (i % 10) * 10),
        notes: i % 3 === 0 ? 'Fictional note: side door.' : '',
      });
      ids.push({ id: client.id, name });
    }
    // About 5 % of clients repeat every 2 weeks; the rest of the cleanings are one-offs spread over
    // roughly 6 months back and 2 months ahead, most of them in the past (completed, mostly paid).
    const repeating = Math.max(1, Math.round(clients * 0.05));
    for (let i = 0; i < repeating; i++) {
      createAppointment(db, { clientName: ids[i].name, clientId: ids[i].id, date: addDays(today, -i % 14), time: TIMES[i % TIMES.length], price: '120', repeat: 'biweekly', allowConflict: true });
    }
    for (let n = 0; n < cleanings; n++) {
      const who = ids[Math.floor(rand() * ids.length)];
      const offset = Math.floor(rand() * 240) - 180;
      const date = addDays(today, offset);
      const created = createAppointment(db, { clientName: who.name, clientId: who.id, date, time: TIMES[Math.floor(rand() * TIMES.length)], price: String(80 + Math.floor(rand() * 8) * 10), allowConflict: true });
      const id = created.appointment.id;
      if (offset < 0) {
        const r = rand();
        if (r < 0.06) setStatus(db, id, 'canceled', true);
        else {
          setStatus(db, id, 'completed', true);
          if (r < 0.85) {
            const paidOn = addDays(date, Math.floor(rand() * 4));
            recordPayment(db, id, { paymentStatus: 'paid', paidOn: paidOn > today ? today : paidOn });
          }
        }
      }
    }
  })();
  const total = (db.prepare('SELECT COUNT(*) AS n FROM appointments').get() as { n: number }).n;
  db.close();
  return { clients, appointments: total, seedMs: Date.now() - started, sizeBytes: fs.statSync(file).size, today };
}

async function waitForHealth(base: string) {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server did not start');
}

function startServer(file: string, port: number): ChildProcess {
  // Run from an empty temporary folder so no local .env file is read.
  return spawn(process.execPath, [path.join(repo, 'dist', 'server', 'server', 'index.js')], {
    cwd: path.dirname(file),
    env: { ...process.env, NODE_ENV: 'production', DATABASE_PATH: file, APP_PASSWORD: PASSWORD, PORT: String(port), LISTEN_HOST: '127.0.0.1' },
    stdio: 'ignore',
  });
}

const stats = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { p50: +at(0.5).toFixed(1), p95: +at(0.95).toFixed(1), max: +sorted[sorted.length - 1].toFixed(1) };
};

async function timeApi(base: string, cookie: string, today: string) {
  const weekStart = addDays(today, -3);
  const requests: [string, string][] = [
    ['Today: cleanings for today', `/api/appointments?from=${today}&to=${today}`],
    ['Calendar: one week', `/api/appointments?from=${weekStart}&to=${addDays(weekStart, 6)}`],
    ['Calendar: one month', `/api/appointments?from=${addDays(today, -15)}&to=${addDays(today, 15)}`],
    ['Clients: full list', '/api/clients'],
    ['Clients: search', '/api/clients?search=Cora'],
    ['Client profile with history', '/api/clients/1'],
    ['Unpaid list', '/api/appointments/unpaid'],
    ['Money: this month', `/api/finance?period=month&date=${today}`],
    ['Money: this year', `/api/finance?period=year&date=${today}`],
    ['Offline schedule', '/api/offline/schedule'],
    ['Backup (whole database as JSON)', '/api/backup'],
  ];
  const results: { name: string; path: string; bytes: number; p50: number; p95: number; max: number }[] = [];
  for (const [name, url] of requests) {
    const times: number[] = [];
    let bytes = 0;
    for (let i = 0; i < RUNS + 3; i++) {
      const t = performance.now();
      const res = await fetch(`${base}${url}`, { headers: { Cookie: cookie } });
      const body = await res.arrayBuffer();
      if (!res.ok) throw new Error(`${url} -> ${res.status}`);
      if (i >= 3) times.push(performance.now() - t); // first 3 are warm-up
      bytes = body.byteLength;
    }
    results.push({ name, path: url.replace(/\d{4}-\d{2}-\d{2}/g, 'DATE'), bytes, ...stats(times) });
  }
  // A write: book a cleaning (with the conflict check and request id), 30 times on different days.
  const writes: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    const res = await fetch(`${base}/api/appointments`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientName: 'Perf Writer', date: addDays(today, 400 + i), time: '19:00', requestId: `perf-${Date.now()}-${i}` }),
    });
    await res.arrayBuffer();
    if (res.status !== 201) throw new Error(`book -> ${res.status}`);
    writes.push(performance.now() - t);
  }
  results.push({ name: 'Book a cleaning (write)', path: 'POST /api/appointments', bytes: 0, ...stats(writes) });
  return results;
}

async function timeScreens(base: string, today: string) {
  const screens: [string, string, string][] = [
    ['Today', '/', '.today-header'],
    ['Calendar week', `/calendar?view=week&date=${today}`, '.week-grid'],
    ['Clients', '/clients', '.client-list .client-row'],
    ['Money', '/money', '.page-title'],
  ];
  const browser = await chromium.launch();
  const out: { name: string; coldMs: number[]; warmMs: number[] }[] = screens.map(([name]) => ({ name, coldMs: [], warmMs: [] }));
  try {
    for (let round = 0; round < 5; round++) {
      for (const [index, [, url, selector]] of screens.entries()) {
        const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const page = await context.newPage();
        expect200(await page.request.post(`${base}/api/login`, { data: { password: PASSWORD } }));
        let t = performance.now();
        await page.goto(`${base}${url}`);
        await page.locator(selector).first().waitFor();
        out[index].coldMs.push(performance.now() - t);
        t = performance.now();
        await page.reload();
        await page.locator(selector).first().waitFor();
        out[index].warmMs.push(performance.now() - t);
        await context.close();
      }
    }
  } finally {
    await browser.close();
  }
  return out.map((s) => ({ name: s.name, cold: stats(s.coldMs), warm: stats(s.warmMs) }));
}

function expect200(res: { status(): number }) {
  if (res.status() !== 200) throw new Error(`login -> ${res.status()}`);
}

async function main() {
  if (!fs.existsSync(path.join(repo, 'dist', 'server', 'server', 'index.js'))) throw new Error('Run npm run build first.');
  fs.mkdirSync(outDir, { recursive: true });
  const machine = {
    date: new Date().toISOString(),
    platform: `${os.type()} ${os.release()} ${os.arch()}`,
    cpu: `${os.cpus()[0]?.model ?? 'unknown'} × ${os.cpus().length}`,
    memoryGB: +(os.totalmem() / 1024 ** 3).toFixed(1),
    node: process.version,
    timeZone: systemTimeZone(),
    note: 'Server and browser on the same machine (loopback); no network latency included.',
  };
  const datasets = [
    { name: 'standard', clients: 100, cleanings: 1000, port: 3991 },
    { name: 'stress', clients: 1000, cleanings: 10000, port: 3992 },
  ];
  const results = [];
  for (const set of datasets) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), `veronica-perf-${set.name}-`));
    const file = path.join(folder, 'perf.db');
    console.log(`[perf] ${set.name}: seeding ${set.clients} clients / ${set.cleanings} cleanings…`);
    const data = seed(file, set.clients, set.cleanings);
    const server = startServer(file, set.port);
    const base = `http://127.0.0.1:${set.port}`;
    try {
      await waitForHealth(base);
      const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
      const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
      console.log(`[perf] ${set.name}: API timings…`);
      const api = await timeApi(base, cookie, data.today);
      console.log(`[perf] ${set.name}: screen timings…`);
      // Cookies are Secure in production mode; Chromium accepts them on http://localhost only.
      const screens = await timeScreens(`http://localhost:${set.port}`, data.today);
      results.push({ dataset: set.name, data: { ...data, today: undefined }, api, screens });
    } finally {
      server.kill();
      await new Promise((r) => setTimeout(r, 300));
      fs.rmSync(folder, { recursive: true, force: true });
    }
  }
  const report = { machine, runsPerRequest: RUNS, results };
  fs.writeFileSync(path.join(outDir, 'perf-baseline.json'), JSON.stringify(report, null, 2));
  const lines = [`# Performance baseline (${machine.date})`, '', '```', JSON.stringify(machine, null, 2), '```', ''];
  for (const r of results) {
    lines.push(`## ${r.dataset}: ${r.data.clients} clients, ${r.data.appointments} cleanings (database ${(r.data.sizeBytes / 1024 / 1024).toFixed(1)} MB, seeded in ${(r.data.seedMs / 1000).toFixed(1)} s)`, '');
    lines.push('| Request | Bytes | p50 ms | p95 ms | max ms |', '|---|---|---|---|---|');
    for (const a of r.api) lines.push(`| ${a.name} (\`${a.path}\`) | ${a.bytes.toLocaleString('en-US')} | ${a.p50} | ${a.p95} | ${a.max} |`);
    lines.push('', '| Screen (1440 px) | cold p50 ms | cold max ms | warm p50 ms | warm max ms |', '|---|---|---|---|---|');
    for (const s of r.screens) lines.push(`| ${s.name} | ${s.cold.p50} | ${s.cold.max} | ${s.warm.p50} | ${s.warm.max} |`);
    lines.push('');
  }
  fs.writeFileSync(path.join(outDir, 'perf-baseline.md'), lines.join('\n'));
  console.log(`[perf] written to ${outDir}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
