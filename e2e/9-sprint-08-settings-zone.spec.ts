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

// RC-CI correction (founder disposition 2026-12-08). Found by GitHub Actions: its runners use UTC, which
// the Settings list did not offer once another zone was saved; the local gate runs in a zone that is on the
// short list. This file's own server runs in UTC on every machine, so the checks do not depend on where
// they run. A valid zone must stay selectable after another one is selected or saved, UTC is offered, and a
// save never switches the zone shown.
test.describe('RC-CI: the time zone list keeps every valid zone (server in UTC)', () => {
  let utcServer: OwnServer;
  test.beforeAll(async () => {
    utcServer = await startOwnServer(3996, { TZ: 'UTC' });
  });
  test.afterAll(async () => utcServer?.stop());

  const open = async (browser: import('@playwright/test').Browser) => {
    const context = await browser.newContext({ baseURL: utcServer.base, timezoneId: 'America/Chicago', serviceWorkers: 'block' });
    const page = await context.newPage();
    expect((await page.request.post('/api/login', { data: { password: E2E_PASSWORD } })).status()).toBe(200);
    return { context, page, zone: page.locator('[data-field="settings-timeZone"]') };
  };
  const saveSettings = async (page: import('@playwright/test').Page) => {
    await page.getByRole('button', { name: 'Save Settings' }).click();
    await expect(page.getByText('Settings saved.').last()).toBeVisible();
  };
  const zoneNow = async (page: import('@playwright/test').Page) => (await (await page.request.get('/api/time')).json()).timeZone;

  test('UTC is offered; after another zone is saved it can be selected and saved again', async ({ browser }) => {
    const { context, page, zone } = await open(browser);
    const before = await (await page.request.get('/api/time')).json();
    expect(before.chosen).toBe(false);
    expect(['UTC', 'Etc/UTC']).toContain(before.timeZone);

    await page.goto('/settings');
    await expect(zone).toHaveValue(before.timeZone);
    await expect(zone.locator('option[value="UTC"]')).toHaveCount(1);
    // Saving another setting keeps the zone shown (no silent switch).
    await page.getByLabel('Owner name').fill('Casey Example');
    await saveSettings(page);
    expect(await zoneNow(page)).toBe(before.timeZone);

    await zone.selectOption('Pacific/Honolulu');
    await saveSettings(page);
    expect(await zoneNow(page)).toBe('Pacific/Honolulu');
    // The CI failure: the server's zone was no longer offered here.
    await zone.selectOption(before.timeZone);
    await saveSettings(page);
    expect(await (await page.request.get('/api/time')).json()).toMatchObject({ timeZone: before.timeZone, chosen: true });

    // After a reload (nothing remembered), UTC is still offered.
    await zone.selectOption('Pacific/Honolulu');
    await saveSettings(page);
    await page.reload();
    await expect(zone).toHaveValue('Pacific/Honolulu');
    await zone.selectOption('UTC');
    await saveSettings(page);
    expect(await zoneNow(page)).toBe('UTC');
    await context.close();
  });

  test('a saved uncommon zone stays selectable after another is saved, also after a reload', async ({ browser }) => {
    const { context, page, zone } = await open(browser);
    const settings = await (await page.request.get('/api/settings')).json();
    expect((await page.request.put('/api/settings', { data: { ...settings, timeZone: 'America/Boise' } })).status()).toBe(200);

    await page.goto('/settings');
    await expect(zone).toHaveValue('America/Boise');
    await zone.selectOption('America/Chicago');
    await saveSettings(page);
    expect(await zoneNow(page)).toBe('America/Chicago');
    await expect(zone.locator('option[value="America/Boise"]')).toHaveCount(1);
    await page.reload();
    await expect(zone).toHaveValue('America/Chicago');
    await zone.selectOption('America/Boise');
    await saveSettings(page);
    expect(await zoneNow(page)).toBe('America/Boise');
    await context.close();
  });

  test('a saved alias zone is shown, kept by an unrelated save, and stays selectable after another is picked', async ({ browser }) => {
    const { context, page, zone } = await open(browser);
    const settings = await (await page.request.get('/api/settings')).json();
    expect((await page.request.put('/api/settings', { data: { ...settings, timeZone: 'US/Arizona' } })).status()).toBe(200);

    await page.goto('/settings');
    await expect(zone).toHaveValue('US/Arizona');
    await page.getByLabel('Owner name').fill('Jordan Example');
    await saveSettings(page);
    expect(await zoneNow(page)).toBe('US/Arizona');

    await zone.selectOption('America/Denver');
    await saveSettings(page);
    expect(await zoneNow(page)).toBe('America/Denver');
    await zone.selectOption('US/Arizona');
    await saveSettings(page);
    expect(await zoneNow(page)).toBe('US/Arizona');
    await context.close();
  });
});
