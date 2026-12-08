/**
 * v1.1 Sprint-02: client defaults (usual length and price), cleaning preferences and private notes.
 * Own server and database (project v1-1, port 3203). Fictional names and access details only.
 */
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { addCleaning, day } from './helpers';
import { E2E_PASSWORD } from '../playwright.config';

test.describe.configure({ mode: 'serial' });

const BASE = 'http://localhost:3203';
const NOTES = 'Gate code 2468 (fictional). Spare key in the lockbox.';
const PREFS = 'Unscented products. Start upstairs, finish in the kitchen.';

async function signIn(request: APIRequestContext) {
  expect((await request.post('/api/login', { data: { password: E2E_PASSWORD } })).status()).toBe(200);
}

test.beforeEach(async ({ page }) => {
  await signIn(page.request);
});

async function openClient(page: Page, name: string) {
  await page.goto('/clients');
  await page.getByRole('link', { name: new RegExp(name) }).first().click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
}

test('C02-1: a client can get a usual length, usual price, preferences and private notes', async ({ page }) => {
  await page.goto('/clients');
  await page.getByRole('button', { name: 'Add Client' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add Client' });
  await dialog.getByLabel('Name').fill('Nora Fieldstone');
  await dialog.getByLabel('Address').fill('40 Sample Avenue, Springfield');
  await dialog.getByLabel('Phone').fill('555-010-0140');
  await dialog.getByLabel('Usual price').fill('135');
  await dialog.getByLabel('Usual length').selectOption('150');
  await dialog.getByLabel('Cleaning preferences').fill(PREFS);
  await dialog.getByLabel('Client notes').fill(NOTES);
  await expect(dialog.getByText('Shown only to you, never in text messages.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Add Client' }).click();
  await expect(dialog).toBeHidden();

  await openClient(page, 'Nora Fieldstone');
  const details = page.getByRole('region', { name: 'Client details' });
  await expect(details).toContainText('$135');
  await expect(details).toContainText('2 hours 30 minutes');
  await expect(details).toContainText(PREFS);
  await expect(details).toContainText(NOTES);
  // Still there after a reload (saved on the server).
  await page.reload();
  await expect(details).toContainText('2 hours 30 minutes');
});

test('C02-3: Quick Add explains and uses the usual price and length', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Add Cleaning', exact: true }).first().click();
  const dialog = page.getByRole('dialog', { name: 'Add Cleaning' });
  await dialog.getByRole('combobox', { name: 'Client' }).fill('Nora');
  await dialog.getByRole('option', { name: /Nora Fieldstone/ }).click();
  await expect(dialog.getByText("Uses Nora Fieldstone's usual price ($135) and length (2 hours 30 minutes).")).toBeVisible();
  await dialog.getByLabel('Date').fill(day(2));
  await dialog.getByLabel('Time').selectOption('09:00');
  await dialog.getByRole('button', { name: 'Add to Schedule' }).click();
  await expect(page.getByRole('status')).toContainText('Cleaning added for Nora Fieldstone');
  await page.getByRole('status').getByRole('button', { name: 'View' }).click();
  await expect(page.locator('.details')).toContainText('9:00 AM – 11:30 AM (2 hours 30 minutes)');
  await expect(page.locator('.details')).toContainText('$135');
});

test('C02-3: a length or price typed for one cleaning wins over the usual values', async ({ page }) => {
  await page.goto('/');
  await addCleaning(page, {
    client: 'Nora Fieldstone',
    pick: true,
    date: day(3),
    time: '13:00',
    more: async (p) => {
      const dialog = p.getByRole('dialog', { name: 'Add Cleaning' });
      await dialog.getByRole('button', { name: /More options/ }).click();
      await dialog.getByLabel('How long').selectOption('60');
      await dialog.getByLabel('Price').fill('90');
      await expect(dialog.getByText(/Uses Nora Fieldstone's usual/)).toBeHidden();
    },
  });
  await page.getByRole('status').getByRole('button', { name: 'View' }).click();
  await expect(page.locator('.details')).toContainText('1:00 PM – 2:00 PM (1 hour)');
  await expect(page.locator('.details')).toContainText('$90');
});

test('C02-3: changing the usual length later does not change cleanings already booked', async ({ page }) => {
  await openClient(page, 'Nora Fieldstone');
  await page.getByRole('button', { name: 'Edit Client' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit Client' });
  await dialog.getByLabel('Usual length').selectOption('90');
  await dialog.getByRole('button', { name: 'Save Client' }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole('region', { name: 'Upcoming Cleanings' }).getByRole('link').first().click();
  await expect(page.locator('.details')).toContainText('9:00 AM – 11:30 AM (2 hours 30 minutes)');
});

test('C02-1: a client with no defaults still books with just name, date and time', async ({ page }) => {
  await page.goto('/');
  const dialog = await addCleaning(page, { client: 'Owen Placeholder', date: day(4), time: '10:00' });
  await expect(dialog).toBeHidden();
  await page.getByRole('status').getByRole('button', { name: 'View' }).click();
  await expect(page.locator('.details')).toContainText('10:00 AM – 12:00 PM (2 hours)');
  await expect(page.locator('.details')).toContainText('Not set');
});

test('C02-2: preferences and private notes are shown apart, and never put in text messages', async ({ page }) => {
  const booked = await page.request.post('/api/appointments', {
    data: { clientName: 'Nora Fieldstone', date: day(0), time: '08:00', requestId: crypto.randomUUID() },
  });
  expect(booked.status()).toBeLessThan(300);
  await page.goto('/');
  const card = page.getByRole('article', { name: 'Next cleaning: Nora Fieldstone' });
  await expect(card.locator('.next-client-notes')).toContainText(NOTES);
  await expect(card.locator('.next-preferences')).toHaveText(`Preferences: ${PREFS}`);
  const text = card.getByRole('link', { name: /Text/ }).first();
  const href = (await text.getAttribute('href')) ?? '';
  expect(decodeURIComponent(href)).not.toMatch(/Gate code|lockbox|Unscented|upstairs/);
  // Not in the schedule list.
  await expect(page.getByRole('region', { name: "Today's Schedule" })).not.toContainText(/Gate code|Unscented/);

  await card.getByRole('link', { name: 'See all details' }).click();
  const row = (label: string) => page.locator('.details > div').filter({ has: page.locator('dt', { hasText: label }) });
  await expect(row('Client notes')).toContainText(NOTES);
  await expect(row('Cleaning preferences')).toContainText(PREFS);
  await expect(row('Cleaning preferences')).not.toContainText('Gate code');
});

test('C02-5: markup-looking text is shown as text; long notes fit a 320 px phone', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 720 }, baseURL: BASE });
  const page = await context.newPage();
  await signIn(page.request);
  const longWord = 'Doorcode'.repeat(40);
  const created = await page.request.post('/api/clients', {
    data: { name: 'Zoë Ångström-Nakamura', preferences: `<img src=x onerror=alert(1)> ${longWord}`, notes: `${'Long fictional note. '.repeat(60)}` },
  });
  expect(created.status()).toBe(201);
  await page.goto(`/clients/${(await created.json()).id}`);
  const details = page.getByRole('region', { name: 'Client details' });
  await expect(details).toContainText('<img src=x onerror=alert(1)>');
  await expect(details.locator('img')).toHaveCount(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  await context.close();
});

test('C02-5: the client form works with the keyboard alone', async ({ page }) => {
  await openClient(page, 'Owen Placeholder');
  await page.getByRole('button', { name: 'Edit Client' }).focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Edit Client' });
  await expect(dialog.getByLabel('Name')).toBeFocused();
  const length = dialog.getByLabel('Usual length');
  for (let i = 0; i < 10 && !(await length.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(length).toBeFocused();
  await length.selectOption('180');
  await dialog.getByLabel('Usual price').focus();
  await page.keyboard.type('-5');
  await page.keyboard.press('Enter');
  await expect(dialog.getByText('Please enter a price like 120 or 120.50.')).toBeVisible();
  await dialog.getByLabel('Usual price').fill('');
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('region', { name: 'Client details' })).toContainText('3 hours');
});
