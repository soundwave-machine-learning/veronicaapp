/**
 * v1.1 Sprint-08 guard (raised while reviewing the final screenshots; no defect was found): with no
 * business time zone chosen yet, the Settings list must show the zone actually in use (the server's),
 * even when the device is in another zone and the server's time answer arrives late, and saving another
 * setting (the owner name) must not silently switch the business to the device's zone.
 * This file runs its own short-lived server on a fresh database (no zone chosen), because Sprint-06 tests
 * choose a zone in the shared v1-1 database. Fictional data only.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { E2E_PASSWORD } from '../playwright.config';

const PORT = 3994;
const BASE = `http://localhost:${PORT}`;
let server: ChildProcess;
let dir = '';

test.beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veronica-zone-'));
  server = spawn(process.execPath, [path.resolve('dist/server/server/index.js')], {
    cwd: dir, // no .env here
    env: { ...process.env, PORT: String(PORT), LISTEN_HOST: '127.0.0.1', NODE_ENV: 'production', APP_PASSWORD: E2E_PASSWORD, DATABASE_PATH: path.join(dir, 'zone.db'), TZ: 'America/Denver' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    const ok = await fetch(`${BASE}/api/health`).then((r) => r.ok).catch(() => false);
    if (ok) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('zone test server did not start');
});

test.afterAll(async () => {
  server?.kill();
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('I08 guard: saving Settings on a device in another zone does not silently change the business zone', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: BASE, timezoneId: 'Pacific/Honolulu', serviceWorkers: 'block' });
  const page = await context.newPage();
  expect((await page.request.post('/api/login', { data: { password: E2E_PASSWORD } })).status()).toBe(200);
  expect(await (await page.request.get('/api/time')).json()).toMatchObject({ timeZone: 'America/Denver', chosen: false });

  // The server's time answer arrives late (a slow phone connection).
  await page.route('**/api/time', async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.goto('/settings');
  const zone = page.locator('[data-field="settings-timeZone"]');
  // The list shows the zone actually in use (the server's), never the device's.
  await expect(zone).toHaveValue('America/Denver');
  await expect(page.getByText('This device is set to Pacific/Honolulu.', { exact: false })).toBeVisible();

  await page.getByLabel('Owner name').fill('Robin Example');
  await page.getByRole('button', { name: 'Save Settings' }).click();
  await expect(page.getByRole('status')).toContainText(/saved/i);
  const saved = await (await page.request.get('/api/settings')).json();
  expect(saved.ownerName).toBe('Robin Example');
  expect(saved.timeZone === null || saved.timeZone === 'America/Denver').toBe(true);
  expect((await (await page.request.get('/api/time')).json()).timeZone).toBe('America/Denver');
  await context.close();
});
