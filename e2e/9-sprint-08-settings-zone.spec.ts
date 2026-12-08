/**
 * v1.1 Sprint-08 guard (raised while reviewing the final screenshots; no defect was found): with no
 * business time zone chosen yet, the Settings list must show the zone actually in use (the server's),
 * even when the device is in another zone and the server's time answer arrives late, and saving another
 * setting (the owner name) must not silently switch the business to the device's zone.
 * This file runs its own short-lived server on a fresh database (no zone chosen), because Sprint-06 tests
 * choose a zone in the shared v1-1 database. Fictional data only.
 */
import { expect, test } from '@playwright/test';
import { E2E_PASSWORD } from '../playwright.config';
import { startOwnServer, type OwnServer } from './own-server';

let server: OwnServer;
test.beforeAll(async () => {
  server = await startOwnServer(3994, { TZ: 'America/Denver' });
});
test.afterAll(async () => server?.stop());

test('I08 guard: saving Settings on a device in another zone does not silently change the business zone', async ({ browser }) => {
  const context = await browser.newContext({ baseURL: server.base, timezoneId: 'Pacific/Honolulu', serviceWorkers: 'block' });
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

// RC-CI: GitHub Actions runners use UTC, which is not on the Settings short list; the local gate runs in a
// US zone that is. This reproduces the CI condition on any machine: a server zone that is not on the list is
// shown on Settings, and saving another setting keeps it (never silently the first zone on the list).
test.describe('RC-CI: a server zone that is not on the short list (UTC)', () => {
  let utcServer: OwnServer;
  test.beforeAll(async () => {
    utcServer = await startOwnServer(3996, { TZ: 'UTC' });
  });
  test.afterAll(async () => utcServer?.stop());

  test('Settings shows it, and saving another setting keeps it', async ({ browser }) => {
    const context = await browser.newContext({ baseURL: utcServer.base, timezoneId: 'America/Chicago', serviceWorkers: 'block' });
    const page = await context.newPage();
    expect((await page.request.post('/api/login', { data: { password: E2E_PASSWORD } })).status()).toBe(200);
    const before = await (await page.request.get('/api/time')).json();
    expect(before).toMatchObject({ chosen: false });
    expect(['UTC', 'Etc/UTC']).toContain(before.timeZone);

    await page.goto('/settings');
    const zone = page.locator('[data-field="settings-timeZone"]');
    await expect(zone).toHaveValue(before.timeZone);
    await page.getByLabel('Owner name').fill('Casey Example');
    await page.getByRole('button', { name: 'Save Settings' }).click();
    await expect(page.getByRole('status')).toContainText(/saved/i);
    expect((await (await page.request.get('/api/settings')).json()).ownerName).toBe('Casey Example');
    expect((await (await page.request.get('/api/time')).json()).timeZone).toBe(before.timeZone);
    await context.close();
  });
});
