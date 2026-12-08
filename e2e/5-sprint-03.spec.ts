/**
 * v1.1 Sprint-03: received dates, corrections, reversals and the Money page.
 * Project v1-1 (port 3203). Fixed past dates (2024 and 2025) so the figures never depend on today. Fictional data.
 */
import fs from 'node:fs';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { addDays } from '../shared/dates';
import { E2E_PASSWORD } from '../playwright.config';

test.describe.configure({ mode: 'serial' });

const BASE = 'http://localhost:3203';

async function signIn(request: APIRequestContext) {
  expect((await request.post('/api/login', { data: { password: E2E_PASSWORD } })).status()).toBe(200);
}

async function book(request: APIRequestContext, clientName: string, date: string, price?: string) {
  const res = await request.post('/api/appointments', { data: { clientName, date, time: '10:00', price, requestId: crypto.randomUUID() } });
  expect(res.status()).toBeLessThan(300);
  return (await res.json()).appointment as { id: number };
}

async function pay(request: APIRequestContext, id: number, paidOn: string) {
  expect((await request.post(`/api/appointments/${id}/payment`, { data: { paymentStatus: 'paid', paidOn } })).status()).toBe(200);
}

/** Today on the business calendar (the server's zone; the e2e servers run in UTC, the browser may not). */
async function businessToday(request: APIRequestContext): Promise<string> {
  return (await (await request.get('/api/time')).json()).today;
}

const paymentRow = (page: Page) => page.locator('.details > div').filter({ has: page.locator('dt', { hasText: /^Payment$/ }) });

test.beforeEach(async ({ page }) => {
  await signIn(page.request);
});

let irisId = 0;

test('F03-1: Mark Paid asks when the money arrived; an earlier date is kept after a reload', async ({ page }) => {
  irisId = (await book(page.request, 'Iris Ledger', '2025-06-10', '140')).id;
  await page.goto(`/appointments/${irisId}`);
  await page.getByRole('button', { name: 'Mark Paid' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark as Paid' });
  await expect(dialog).toContainText('Iris Ledger');
  await expect(dialog.getByLabel('Money received on')).toHaveValue(await businessToday(page.request));
  await dialog.getByLabel('Money received on').fill('2025-06-12');
  await dialog.getByRole('button', { name: 'Mark Paid' }).click();
  await expect(page.getByRole('status')).toContainText('Marked as paid. Received Thu, Jun 12, 2025.');
  await expect(paymentRow(page)).toContainText('Paid, received Thu, Jun 12, 2025');
  await page.reload();
  await expect(paymentRow(page)).toContainText('Paid, received Thu, Jun 12, 2025');
  await expect(page.getByRole('button', { name: 'Mark Unpaid' })).toBeVisible();
});

test('F03-1: a received date in the future is refused before anything is saved', async ({ page }) => {
  const today = await businessToday(page.request);
  const id = (await book(page.request, 'Iris Ledger', today, '140')).id;
  await page.goto(`/appointments/${id}`);
  await page.getByRole('button', { name: 'Mark Paid' }).click();
  const dialog = page.getByRole('dialog', { name: 'Mark as Paid' });
  await dialog.getByLabel('Money received on').fill(addDays(today, 1));
  await dialog.getByRole('button', { name: 'Mark Paid' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('The payment date cannot be in the future.');
  await dialog.getByRole('button', { name: 'Go Back' }).click();
  await expect(paymentRow(page)).toHaveText(/Unpaid/);
  // The usual case: today is already filled in, so it is one more tap.
  await page.getByRole('button', { name: 'Mark Paid' }).click();
  await dialog.getByRole('button', { name: 'Mark Paid' }).click();
  await expect(page.getByRole('status')).toContainText('Marked as paid. Received today.');
});

test('F03-4: the received date can be corrected, and unmarking asks first; the history keeps every step', async ({ page }) => {
  await page.goto(`/appointments/${irisId}`);
  await paymentRow(page).getByRole('button', { name: 'Change date' }).click();
  const dialog = page.getByRole('dialog', { name: 'Change Payment Date' });
  await expect(dialog.getByLabel('Money received on')).toHaveValue('2025-06-12');
  await dialog.getByLabel('Money received on').fill('2025-06-11');
  await dialog.getByRole('button', { name: 'Save Date' }).click();
  await expect(page.getByRole('status')).toContainText('Payment date changed to Wed, Jun 11, 2025.');
  await expect(paymentRow(page)).toContainText('Paid, received Wed, Jun 11, 2025');

  await page.getByRole('button', { name: 'Mark Unpaid' }).click();
  const confirm = page.getByRole('dialog', { name: 'Mark as unpaid?' });
  await expect(confirm).toContainText('will no longer count as money received');
  await confirm.getByRole('button', { name: 'Yes, Mark Unpaid' }).click();
  await expect(page.getByRole('status')).toContainText('Marked as unpaid.');
  await expect(paymentRow(page)).toContainText('Unpaid');

  await paymentRow(page).getByText('Payment history (3)').click();
  const items = paymentRow(page).locator('.payment-history-list li');
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText('Marked paid, received Thu, Jun 12, 2025 · $140');
  await expect(items.nth(1)).toContainText('Payment date changed, from Thu, Jun 12, 2025 to Wed, Jun 11, 2025');
  await expect(items.nth(2)).toContainText('Marked unpaid, had been received Wed, Jun 11, 2025');
});

test('F03-2/F03-3: the Money page separates money received from cleanings in the period, for any period', async ({ page }) => {
  const r = page.request;
  const hal = await book(r, 'Hal Sample', '2024-06-03', '100');
  await pay(r, hal.id, '2024-06-03');
  const jo = await book(r, 'Jo Example', '2024-06-20', '85.50');
  await pay(r, jo.id, '2024-07-02'); // paid late, in July
  await book(r, 'Kit Placeholder', '2024-06-25'); // no price
  await book(r, '@Formula Fiction', '2024-06-26', '50'); // unpaid
  const lee = await book(r, 'Lee Canceled', '2024-06-27', '70');
  await pay(r, lee.id, '2024-06-26');
  await r.post(`/api/appointments/${lee.id}/status`, { data: { status: 'canceled' } });
  const mo = await book(r, 'Mo Advance', '2024-07-15', '120');
  await pay(r, mo.id, '2024-06-30'); // paid in advance, in June

  await page.goto('/settings');
  await page.getByRole('link', { name: 'See Money Summary' }).click();
  await expect(page).toHaveURL(/\/money$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Money' })).toBeVisible();
  await expect(page.getByText('not a tax statement')).toBeVisible();

  await page.goto('/money?period=month&date=2024-06-15');
  await expect(page.getByRole('heading', { level: 2, name: 'June 2024' })).toBeVisible();
  const received = page.getByRole('region', { name: 'Money Received' });
  await expect(received.locator('.money-big')).toHaveText('$290');
  await expect(received).toContainText('3 payments received this month');
  await expect(received).toContainText('$120 of it was paid in advance for a later cleaning.');
  const service = page.getByRole('region', { name: /^Cleanings/ });
  await expect(service).toContainText('4 cleanings');
  const row = (label: string) => service.locator('.details > div').filter({ has: page.locator('dt', { hasText: label }) });
  await expect(row('Expected')).toContainText('$235.50');
  await expect(row('Marked paid')).toContainText('$185.50');
  await expect(row('Still unpaid')).toContainText('$50');
  await expect(service).toContainText('1 cleaning has no price, so not counted.');
  await expect(service).toContainText('A canceled cleaning is still marked paid ($70)');
  await expect(page.getByRole('region', { name: 'Payments Received' }).getByRole('listitem')).toHaveCount(3);

  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'July 2024' })).toBeVisible();
  await expect(received.locator('.money-big')).toHaveText('$85.50');
  await expect(row('Expected')).toContainText('$120');

  await page.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'Year' }).click();
  await expect(page.getByRole('heading', { level: 2, name: '2024' })).toBeVisible();
  await expect(received.locator('.money-big')).toHaveText('$375.50'); // 100 + 70 + 120 + 85.50

  await page.goto('/money?period=day&date=2024-06-30');
  await expect(page.getByRole('region', { name: /Cleanings on This Day/ })).toContainText('0 cleanings');
  await expect(received.locator('.money-big')).toHaveText('$120');
  await expect(row('Expected')).toContainText('$0');
});

test('F03-5: the CSV download matches the page and is safe to open in a spreadsheet', async ({ page }) => {
  await page.goto('/money?period=month&date=2024-06-15');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download CSV' }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('veronica-money-2024-06-01-to-2024-06-30.csv');
  const text = fs.readFileSync((await download.path())!, 'utf8');
  expect(text).toContain('"Money received (by received date)","290.00","3 payments"');
  expect(text).toContain('"Still unpaid","50.00","1 cleanings"');
  expect(text).toContain(`"'@Formula Fiction"`);
  expect(text).not.toMatch(/(^|,)"[=+\-@]/m);
});

test('F03-5: printing shows the summary without navigation or buttons', async ({ page }) => {
  await page.goto('/money?period=month&date=2024-06-15');
  await expect(page.getByRole('region', { name: 'Money Received' })).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.topbar')).toBeHidden();
  await expect(page.getByRole('link', { name: 'Download CSV' })).toBeHidden();
  await expect(page.getByRole('region', { name: 'Money Received' })).toBeVisible();
  await page.emulateMedia({ media: 'screen' });
});

test('Money page and payment dialog fit a 320 px phone without sideways scrolling', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 720 }, baseURL: BASE });
  const page = await context.newPage();
  await signIn(page.request);
  await page.goto('/money?period=week&date=2024-06-03');
  await expect(page.getByRole('region', { name: 'Money Received' })).toBeVisible();
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(await overflow()).toBeLessThanOrEqual(0);
  const id = (await book(page.request, 'Iris Ledger', '2025-06-17', '140')).id;
  await page.goto(`/appointments/${id}`);
  await page.getByRole('button', { name: 'Mark Paid' }).click();
  await expect(page.getByRole('dialog', { name: 'Mark as Paid' }).getByRole('button', { name: 'Mark Paid' })).toBeInViewport();
  expect(await overflow()).toBeLessThanOrEqual(0);
  await context.close();
});
