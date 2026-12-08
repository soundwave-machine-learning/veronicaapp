/**
 * v1.1 Sprint-06: a computer and a phone on one server (SY06-5). Two browser contexts, each signed in on
 * its own, on the isolated v1-1 test database. Fixed dates in November 2027 so nothing collides with
 * today's cleanings from other files. Fictional data only.
 */
import crypto from 'node:crypto';
import { devices, expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { E2E_PASSWORD } from '../playwright.config';

test.describe.configure({ mode: 'serial' });

const BASE = 'http://localhost:3203';
const DAY = '2027-11-16'; // a Tuesday
const WEEK = `/calendar?view=week&date=${DAY}`;

async function signIn(request: APIRequestContext) {
  expect((await request.post('/api/login', { data: { password: E2E_PASSWORD } })).status()).toBe(200);
}

async function device(browser: Browser, kind: 'desktop' | 'phone', extra: Parameters<Browser['newContext']>[0] = {}) {
  const context = await browser.newContext({
    ...(kind === 'desktop' ? { viewport: { width: 1440, height: 900 } } : devices['iPhone 13']),
    baseURL: BASE,
    ...extra,
  });
  const page = await context.newPage();
  await signIn(page.request);
  return { context, page };
}

/** What a browser does when the owner comes back to the window (TanStack refreshes on visibilitychange). */
async function refocus(page: Page) {
  await page.evaluate(() => {
    const set = (state: string) => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
    };
    set('hidden');
    set('visible');
  });
}

let appointmentId = 0;

test('SY06-1: a booking made on the computer appears on the phone by itself within 20 seconds', async ({ browser }) => {
  const desktop = await device(browser, 'desktop');
  const phone = await device(browser, 'phone');
  await phone.page.goto(WEEK);
  await expect(phone.page.locator('.week-summary')).toBeVisible();
  await expect(phone.page.locator('.week-grid').getByText('Sync Desktopbooking')).toHaveCount(0);

  await desktop.page.goto(WEEK);
  await desktop.page.getByRole('button', { name: 'Add Cleaning', exact: true }).first().click();
  const dialog = desktop.page.getByRole('dialog', { name: 'Add Cleaning' });
  await dialog.getByRole('combobox', { name: 'Client' }).fill('Sync Desktopbooking');
  await dialog.getByLabel('Date').fill(DAY);
  await dialog.getByLabel('Time').selectOption('10:00');
  await dialog.getByRole('button', { name: 'Add to Schedule' }).click();
  await expect(dialog).toBeHidden();
  const saved = Date.now();

  // No reload, no tap on the phone: the 15-second refresh brings it in.
  await expect(phone.page.locator('.week-grid').getByText('Sync Desktopbooking')).toBeVisible({ timeout: 25_000 });
  const seconds = (Date.now() - saved) / 1000;
  test.info().annotations.push({ type: 'convergence', description: `computer → phone: ${seconds.toFixed(1)} s` });
  console.log(`[measure] computer -> phone convergence: ${seconds.toFixed(1)} s`);
  expect(seconds).toBeLessThanOrEqual(20);

  const list = await (await desktop.page.request.get(`/api/appointments?from=${DAY}&to=${DAY}`)).json();
  appointmentId = list.find((a: { client: { name: string } }) => a.client.name === 'Sync Desktopbooking').id;
  await desktop.context.close();
  await phone.context.close();
});

test('SY06-1: completed and paid on the phone shows on the computer as soon as it is looked at again', async ({ browser }) => {
  const desktop = await device(browser, 'desktop');
  const phone = await device(browser, 'phone');
  await desktop.page.goto(`/appointments/${appointmentId}`);
  await expect(desktop.page.locator('.badge-row')).toContainText('Scheduled');

  await phone.page.goto(`/appointments/${appointmentId}`);
  await phone.page.getByRole('button', { name: 'Mark Complete' }).click();
  await expect(phone.page.locator('.badge-row')).toContainText('Completed');
  await phone.page.getByRole('button', { name: 'Mark Paid' }).click();
  await phone.page.getByRole('dialog', { name: 'Mark as Paid' }).getByRole('button', { name: 'Mark Paid' }).click();
  await expect(phone.page.getByText(/^Paid/).first()).toBeVisible();

  const back = Date.now();
  await refocus(desktop.page);
  await expect(desktop.page.locator('.badge-row')).toContainText('Completed', { timeout: 5_000 });
  await expect(desktop.page.getByText(/^Paid/).first()).toBeVisible({ timeout: 5_000 });
  const seconds = (Date.now() - back) / 1000;
  console.log(`[measure] phone -> computer on focus: ${seconds.toFixed(1)} s`);
  test.info().annotations.push({ type: 'convergence', description: `phone → computer on focus: ${seconds.toFixed(1)} s` });
  await desktop.context.close();
  await phone.context.close();
});

test('SY06-2: both edit the same cleaning: the second save is refused, Load Latest, re-apply, saved', async ({ browser }) => {
  const desktop = await device(browser, 'desktop');
  const phone = await device(browser, 'phone');
  const fresh = await desktop.page.request.post('/api/appointments', {
    data: { clientName: 'Edna Editboth', date: DAY, time: '13:00', requestId: crypto.randomUUID() },
  });
  expect(fresh.status()).toBe(201);
  const id = (await fresh.json()).appointment.id;

  for (const p of [desktop.page, phone.page]) {
    await p.goto(`/appointments/${id}`);
    await p.getByRole('button', { name: 'Edit', exact: true }).click();
  }
  const desktopForm = desktop.page.getByRole('dialog', { name: 'Edit Cleaning' });
  const phoneForm = phone.page.getByRole('dialog', { name: 'Edit Cleaning' });
  await desktopForm.getByLabel('Notes').fill('Bring the tall ladder (desktop)');
  await desktopForm.getByRole('button', { name: 'Save Changes' }).click();
  await expect(desktopForm).toBeHidden();

  await phoneForm.getByLabel('Time').selectOption('15:00');
  await phoneForm.getByRole('button', { name: 'Save Changes' }).click();
  const notice = phoneForm.getByRole('alert').filter({ hasText: 'This was changed on another device.' });
  await expect(notice).toContainText('Your changes were not saved.');
  // Nothing from the phone was written.
  let saved = await (await phone.page.request.get(`/api/appointments/${id}`)).json();
  expect(saved).toMatchObject({ time: '13:00', notes: 'Bring the tall ladder (desktop)' });

  await notice.getByRole('button', { name: 'Load Latest' }).click();
  await expect(phoneForm.getByLabel('Notes')).toHaveValue('Bring the tall ladder (desktop)');
  await expect(phoneForm.getByLabel('Time')).toHaveValue('13:00');
  await phoneForm.getByLabel('Time').selectOption('15:00');
  await phoneForm.getByRole('button', { name: 'Save Changes' }).click();
  await expect(phoneForm).toBeHidden();
  saved = await (await phone.page.request.get(`/api/appointments/${id}`)).json();
  expect(saved).toMatchObject({ time: '15:00', notes: 'Bring the tall ladder (desktop)', revision: 3 });
  await desktop.context.close();
  await phone.context.close();
});

test('SY06-2: a status tap from an out-of-date screen is refused and the screen shows the latest', async ({ browser }) => {
  const desktop = await device(browser, 'desktop');
  const phone = await device(browser, 'phone');
  const fresh = await desktop.page.request.post('/api/appointments', {
    data: { clientName: 'Cal Cancelfirst', date: DAY, time: '18:00', requestId: crypto.randomUUID() },
  });
  const id = (await fresh.json()).appointment.id;
  await phone.page.goto(`/appointments/${id}`);
  await expect(phone.page.getByRole('button', { name: 'Mark Complete' })).toBeVisible();
  // The computer cancels it; the phone still shows Scheduled and taps Mark Complete.
  expect((await desktop.page.request.post(`/api/appointments/${id}/status`, { data: { status: 'canceled' } })).status()).toBe(200);
  await phone.page.getByRole('button', { name: 'Mark Complete' }).click();
  await expect(phone.page.getByText('This was changed on another device, so your change was not saved.')).toBeVisible();
  await expect(phone.page.locator('.badge-row')).toContainText('Canceled');
  expect((await (await phone.page.request.get(`/api/appointments/${id}`)).json()).status).toBe('canceled');
  await desktop.context.close();
  await phone.context.close();
});

test('SY06-3: a save whose answer was lost, then tapped again, creates one client', async ({ browser }) => {
  // No service worker here: once one controls the page, Playwright (without its experimental service-worker
  // network events) sometimes neither sees nor routes the page's requests, and the drop would not happen.
  // The service worker never handles /api/ anyway (Sprint-05 tests).
  const phone = await device(browser, 'phone', { serviceWorkers: 'block' });
  await phone.page.goto('/clients');
  // The first save reaches the server, but its answer never arrives (connection dropped).
  // Until the test lets the connection back, any resend (the browser's own included) also fails without
  // reaching the server, so the outcome never depends on network-stack timing.
  let delivered = 0;
  let connected = false;
  await phone.page.route('**/api/clients', async (route) => {
    if (route.request().method() !== 'POST' || connected) return route.continue();
    if (delivered === 0) {
      delivered += 1;
      await route.fetch();
    }
    await route.abort('internetdisconnected');
  });
  await phone.page.getByRole('button', { name: 'Add Client' }).first().click();
  const form = phone.page.getByRole('dialog', { name: 'Add Client' });
  await form.getByLabel('Name').fill('Lena Lostanswer');
  await form.getByRole('button', { name: 'Add Client' }).click();
  await expect(form.getByRole('alert')).toContainText("We couldn't reach Veronica");
  expect(delivered).toBe(1); // the server did receive and save it
  connected = true;
  await form.getByRole('button', { name: 'Add Client' }).click();
  await expect(form).toBeHidden();
  const all = await (await phone.page.request.get('/api/clients?search=Lena')).json();
  expect(all.filter((c: { name: string }) => c.name === 'Lena Lostanswer')).toHaveLength(1);
  await phone.context.close();
});

test('SY06-4: offline and unreachable are said in words; nothing is shown as saved; it recovers by itself', async ({ browser }) => {
  const phone = await device(browser, 'phone');
  const fresh = await phone.page.request.post('/api/appointments', {
    data: { clientName: 'Olly Offline', date: DAY, time: '07:00', requestId: crypto.randomUUID() },
  });
  const id = (await fresh.json()).appointment.id;
  await phone.page.goto(`/appointments/${id}`);
  await expect(phone.page.getByRole('button', { name: 'Mark Complete' })).toBeVisible();

  await phone.context.setOffline(true);
  await expect(phone.page.getByRole('status').filter({ hasText: "You're offline." })).toContainText("Changes can't be saved");
  await phone.page.getByRole('button', { name: 'Mark Complete' }).click();
  await expect(phone.page.getByText("We couldn't reach Veronica")).toBeVisible();
  await expect(phone.page.getByText(/marked complete/i)).toHaveCount(0);
  await expect(phone.page.locator('.badge-row')).toContainText('Scheduled');
  await phone.context.setOffline(false);
  await expect(phone.page.getByRole('status').filter({ hasText: "You're offline." })).toHaveCount(0);
  expect((await (await phone.page.request.get(`/api/appointments/${id}`)).json()).status).toBe('scheduled');

  // Online, but the server does not answer.
  await phone.page.route('**/api/**', (route) => route.abort('connectionrefused'));
  await refocus(phone.page);
  await expect(phone.page.getByRole('status').filter({ hasText: "Can't reach Veronica right now." })).toBeVisible({ timeout: 15_000 });
  await phone.page.unroute('**/api/**');
  await refocus(phone.page);
  await expect(phone.page.getByRole('status').filter({ hasText: "Can't reach Veronica" })).toHaveCount(0, { timeout: 15_000 });
  await phone.context.close();
});

test('SY06-4: when the session ends, the sign-in screen appears and no business data stays on screen', async ({ browser }) => {
  const phone = await device(browser, 'phone');
  await phone.page.goto(`/appointments/${appointmentId}`);
  await expect(phone.page.getByText('Sync Desktopbooking').first()).toBeVisible();
  await phone.context.clearCookies();
  await refocus(phone.page);
  await expect(phone.page.getByRole('textbox', { name: 'Password' })).toBeVisible({ timeout: 15_000 });
  await expect(phone.page.locator('body')).not.toContainText('Sync Desktopbooking');
  await phone.page.getByRole('textbox', { name: 'Password' }).fill(E2E_PASSWORD);
  await phone.page.getByRole('button', { name: 'Open Veronica' }).click();
  await expect(phone.page.getByText('Sync Desktopbooking').first()).toBeVisible();
  await phone.context.close();
});

test('SY06-1: refreshing is bounded: a few requests per 15 s while shown, none while the tab is hidden', async ({ browser }) => {
  test.setTimeout(90_000); // it watches the network for 51 seconds
  const desktop = await device(browser, 'desktop');
  await desktop.page.goto('/');
  await expect(desktop.page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await desktop.page.waitForLoadState('networkidle');
  let count = 0;
  desktop.page.on('request', (r) => {
    if (r.url().includes('/api/')) count++;
  });
  await desktop.page.waitForTimeout(31_000);
  const visible = count;
  console.log(`[measure] Today, 31 s visible: ${visible} API requests`);
  test.info().annotations.push({ type: 'traffic', description: `Today visible 31 s: ${visible} requests` });
  expect(visible).toBeGreaterThan(0); // it does refresh
  expect(visible).toBeLessThanOrEqual(30); // two rounds of the screen's few queries, no storm

  await desktop.page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  });
  count = 0;
  await desktop.page.waitForTimeout(20_000);
  console.log(`[measure] Today, 20 s hidden: ${count} API requests`);
  test.info().annotations.push({ type: 'traffic', description: `Today hidden 20 s: ${count} requests` });
  expect(count).toBe(0);
  await desktop.context.close();
});

test('SUP-3 / SY06-1: the business time zone is chosen in Settings; an untouched Settings screen follows another device', async ({ browser }) => {
  const desktop = await device(browser, 'desktop');
  const phone = await device(browser, 'phone');
  const before = await (await desktop.page.request.get('/api/time')).json();
  await phone.page.goto('/settings');
  await expect(phone.page.getByLabel('Business name')).toBeVisible();

  await desktop.page.goto('/settings');
  const zone = desktop.page.getByLabel('Business time zone');
  await expect(zone).toHaveValue(before.timeZone);
  await zone.selectOption('Pacific/Honolulu');
  await desktop.page.getByLabel('Business name').fill('Sync Sparkle Fiction');
  await desktop.page.getByRole('button', { name: 'Save Settings' }).click();
  await expect(desktop.page.getByText('Settings saved.')).toBeVisible();
  expect(await (await desktop.page.request.get('/api/time')).json()).toMatchObject({ timeZone: 'Pacific/Honolulu', chosen: true });

  // The phone's Settings screen was left untouched: it shows the new values by itself.
  await expect(phone.page.getByLabel('Business name')).toHaveValue('Sync Sparkle Fiction', { timeout: 25_000 });
  await expect(phone.page.getByLabel('Business time zone')).toHaveValue('Pacific/Honolulu');

  // Clean-up: put the test server's zone back for the files that follow. Through the API (as in
  // 3-sprint-01), not the Settings list: the list offers the short list of US zones plus the zone the form
  // starts on, so a server zone that is not on the short list (UTC on the CI runners) is no longer offered
  // once another zone is saved (RC-CI; recorded as a known limitation, not changed at RC).
  const current = await (await desktop.page.request.get('/api/settings')).json();
  expect((await desktop.page.request.put('/api/settings', { data: { ...current, timeZone: before.timeZone } })).status()).toBe(200);
  expect((await (await desktop.page.request.get('/api/time')).json()).timeZone).toBe(before.timeZone);
  await desktop.context.close();
  await phone.context.close();
});
