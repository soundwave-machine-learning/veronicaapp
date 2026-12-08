/**
 * v1.1 Sprint-04: free-time suggestions, visible double bookings, message previews, the week plan and print.
 * Project v1-1 (port 3203). Fixed dates in September 2027 so nothing depends on today. Fictional data only.
 */
import { expect, test, type APIRequestContext } from '@playwright/test';
import { E2E_PASSWORD } from '../playwright.config';

test.describe.configure({ mode: 'serial' });

const BASE = 'http://localhost:3203';
const DAY = '2027-09-14'; // a Tuesday
const NOTES = 'Gate code 1122 (fictional). Key under the blue pot.';

async function signIn(request: APIRequestContext) {
  expect((await request.post('/api/login', { data: { password: E2E_PASSWORD } })).status()).toBe(200);
}

test.beforeEach(async ({ page }) => {
  await signIn(page.request);
});

let avaId = 0;

test('setup: two fictional clients booked back to back', async ({ page }) => {
  const ava = await page.request.post('/api/clients', {
    data: { name: 'Ava Brightwater-Zoë', phone: '555-010-0177', address: '7 Example Court, Springfield', notes: NOTES },
  });
  expect(ava.status()).toBe(201);
  const a = await page.request.post('/api/appointments', {
    data: { clientName: 'Ava Brightwater-Zoë', date: DAY, time: '10:00', requestId: crypto.randomUUID() },
  });
  avaId = (await a.json()).appointment.id;
  expect(
    (await page.request.post('/api/appointments', { data: { clientName: 'Ben Sample', date: DAY, time: '12:00', requestId: crypto.randomUUID() } })).status(),
  ).toBe(201);
});

test('SC04-1/SC04-3: a taken time offers real free times; picking one books it without extra fields', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add Cleaning', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add Cleaning' });
  await dialog.getByRole('combobox', { name: 'Client' }).fill('Cara Placeholder');
  await dialog.getByLabel('Date').fill(DAY);
  await dialog.getByLabel('Time').selectOption('11:00');
  await dialog.getByRole('button', { name: 'Add to Schedule' }).click();
  const notice = dialog.getByRole('alert');
  await expect(notice).toContainText('You already have a cleaning scheduled around this time.');
  await expect(notice).toContainText('Free on Tuesday, September 14 for the same length:');
  // 10:00-12:00 and 12:00-14:00 are taken, so a 2-hour cleaning fits from 2:00 PM.
  await expect(notice.getByRole('button', { name: /^Use / })).toHaveText(['Use 2:00 PM', 'Use 2:15 PM', 'Use 2:30 PM']);
  await notice.getByRole('button', { name: 'Use 2:00 PM' }).click();
  await expect(dialog.getByLabel('Time')).toHaveValue('14:00');
  await dialog.getByRole('button', { name: 'Add to Schedule' }).click();
  await expect(page.getByRole('status')).toContainText('Cleaning added for Cara Placeholder');
});

test('SC04-3: an intentional double booking stays visible everywhere it is listed', async ({ page }) => {
  const anyway = await page.request.post('/api/appointments', {
    data: { clientName: 'Dee Overlap', date: DAY, time: '15:00', allowConflict: true, requestId: crypto.randomUUID() },
  });
  expect(anyway.status()).toBe(201);
  await page.goto(`/calendar?view=week&date=${DAY}`);
  const tuesday = page.getByRole('region', { name: 'Tuesday, September 14' });
  await expect(tuesday.getByRole('link', { name: /Cara Placeholder/ })).toContainText('Overlaps another cleaning');
  await expect(tuesday.getByRole('link', { name: /Dee Overlap/ })).toContainText('Overlaps another cleaning');
  await expect(tuesday.getByRole('link', { name: /Ben Sample/ })).not.toContainText('Overlaps');
  // Seven desktop columns are narrow: the mark wraps inside its card and never widens the column.
  await page.setViewportSize({ width: 1440, height: 900 });
  const column = await tuesday.boundingBox();
  for (const item of await tuesday.locator('.week-item').all()) {
    const box = await item.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(column!.x + column!.width);
    const badge = item.locator('.badge-overlap');
    if (await badge.count()) {
      const b = await badge.boundingBox();
      expect(b!.x + b!.width).toBeLessThanOrEqual(box!.x + box!.width);
    }
  }
  await tuesday.getByRole('link', { name: /Dee Overlap/ }).click();
  await expect(page.locator('.badge-row')).toContainText('Overlaps another cleaning');
});

test('SC04-4: the actual messages can be read before sending; links keep every character and no private notes', async ({ page }) => {
  await page.goto(`/appointments/${avaId}`);
  await page.getByText('See the messages before sending').click();
  const preview = page.locator('.message-preview');
  await expect(preview).toContainText('Nothing is sent until you press Send.');
  await expect(preview).toContainText('Hi Ava, this is a reminder that your cleaning');
  await expect(preview).toContainText('Tuesday, September 14 at 10:00 AM');
  await expect(preview).not.toContainText('Gate code');
  const href = (await page.getByRole('link', { name: 'Text' }).first().getAttribute('href')) ?? '';
  expect(href).toMatch(/^sms:\+15550100177[?&]body=/);
  const body = decodeURIComponent(href.slice(href.indexOf('body=') + 5));
  const shown = await preview.locator('dd').first().textContent();
  expect(body).toBe(shown);
  expect(body).not.toMatch(/Gate code|blue pot/);

  await page.goto('/settings');
  await expect(page.locator('.preview-size').first()).toContainText(/\d+ characters, 1 text/);
});

test('SC04-5: the week shows booked time only, and Print Schedule leaves out private notes', async ({ page }) => {
  await page.goto(`/calendar?view=week&date=${DAY}`);
  // Ava 2h + Ben 2h + Cara 2h + Dee 2h.
  await expect(page.locator('.week-summary')).toHaveText('4 cleanings this week · 8 hours booked (cleaning time only, no driving time)');
  await expect(page.getByRole('button', { name: 'Print Schedule' })).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  const sheet = page.locator('.print-schedule');
  await expect(sheet).toBeVisible();
  await expect(page.locator('.week-grid')).toBeHidden();
  await expect(page.locator('.calendar-header')).toBeHidden();
  await expect(page.locator('.topbar')).toBeHidden();
  await expect(sheet.locator('tbody tr')).toHaveCount(4);
  await expect(sheet).toContainText('Ava Brightwater-Zoë');
  await expect(sheet).toContainText('7 Example Court, Springfield');
  await expect(sheet).toContainText('10:00 AM – 12:00 PM');
  await expect(sheet).not.toContainText('Gate code');
  await expect(sheet).not.toContainText('blue pot');
  await page.emulateMedia({ media: 'screen' });
  await expect(sheet).toBeHidden();

  await page.goto(`/calendar?view=week&date=2027-09-28`);
  await expect(page.locator('.week-summary')).toHaveText('No cleanings booked this week.');
});

test('SC04-5: the week plan and the conflict notice fit a 320 px phone', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 720 }, baseURL: BASE });
  const page = await context.newPage();
  await signIn(page.request);
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.goto(`/calendar?view=week&date=${DAY}`);
  await expect(page.locator('.week-summary')).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
  await page.goto('/');
  await page.getByRole('button', { name: 'Add Cleaning', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add Cleaning' });
  await dialog.getByRole('combobox', { name: 'Client' }).fill('Eli Narrowphone');
  await dialog.getByLabel('Date').fill(DAY);
  await dialog.getByLabel('Time').selectOption('10:00');
  await dialog.getByRole('button', { name: 'Add to Schedule' }).click();
  await expect(dialog.getByRole('button', { name: /^Use / }).first()).toBeVisible();
  expect(await overflow()).toBeLessThanOrEqual(0);
  await context.close();
});
