/**
 * v1.1 Sprint-08 (I08-1): one business journey across every accepted feature, in two independent sessions
 * (a computer and a phone). It runs its own short-lived server on a fresh database (e2e/own-server.ts):
 * the repeat series reaches today, so in the shared v1-1 database it could meet another file's cleaning,
 * and "no duplicates" is clearest on a database nobody else writes to. Fictional data only.
 */
import { devices, expect, test, type Browser, type Page } from '@playwright/test';
import { E2E_PASSWORD } from '../playwright.config';
import { startOwnServer, type OwnServer } from './own-server';

test.describe.configure({ mode: 'serial' });

let server: OwnServer;
test.beforeAll(async () => {
  server = await startOwnServer(3993);
});
test.afterAll(async () => server?.stop());
const DAY = '2026-03-03'; // a Tuesday
const NAME = 'Juniper Journeyfield';
const NOTE = 'Fictional side gate 9911';

async function device(browser: Browser, kind: 'desktop' | 'phone') {
  const context = await browser.newContext({ ...(kind === 'desktop' ? { viewport: { width: 1440, height: 900 } } : devices['iPhone 13']), baseURL: server.base });
  const page = await context.newPage();
  expect((await page.request.post('/api/login', { data: { password: E2E_PASSWORD } })).status()).toBe(200);
  return { context, page };
}

const paymentRow = (page: Page) => page.locator('.details > div').filter({ has: page.locator('dt', { hasText: /^Payment$/ }) });

test('I08-1: client → repeat booking → phone → text → complete → paid → corrected → money → remove/bring back → backup', async ({ browser }) => {
  test.setTimeout(90_000);
  const desk = await device(browser, 'desktop');
  const phone = await device(browser, 'phone');
  const d = desk.page;
  const p = phone.page;

  // 1. The client, with a usual price and length, and private notes.
  await d.goto('/clients');
  await d.getByRole('button', { name: 'Add Client' }).first().click();
  const clientForm = d.getByRole('dialog', { name: 'Add Client' });
  await clientForm.getByLabel('Name').fill(NAME);
  await clientForm.getByLabel('Phone').fill('555-010-0166');
  await clientForm.getByLabel('Address').fill('66 Storybook Lane, Springfield');
  await clientForm.getByLabel('Usual price').fill('145');
  await clientForm.getByLabel('Usual length').selectOption('150');
  await clientForm.getByLabel('Client notes').fill(NOTE);
  await clientForm.getByRole('button', { name: 'Add Client' }).click();
  await expect(clientForm).toBeHidden();

  // 2. The phone has the week open before anything is booked.
  await p.goto(`/calendar?view=week&date=${DAY}`);
  await expect(p.locator('.week-summary')).toBeVisible();
  await expect(p.locator('.week-grid').getByText(NAME)).toHaveCount(0);

  // 3. Book it on the computer, repeating every 2 weeks; the usual price and length are used.
  await d.goto(`/calendar?view=week&date=${DAY}`);
  await d.getByRole('button', { name: 'Add Cleaning', exact: true }).first().click();
  const add = d.getByRole('dialog', { name: 'Add Cleaning' });
  await add.getByRole('combobox', { name: 'Client' }).fill('Juniper');
  await add.getByRole('option', { name: new RegExp(NAME) }).click();
  await add.getByLabel('Date').fill(DAY);
  await add.getByLabel('Time').selectOption('09:00');
  await add.getByRole('button', { name: /More options/ }).click();
  await add.getByLabel('Every 2 weeks').check();
  await add.getByRole('button', { name: 'Add to Schedule' }).click();
  await expect(d.getByRole('status')).toContainText('Repeats every 2 weeks');

  // 4. The phone shows it by itself (cross-device refresh).
  await expect(p.locator('.week-grid').getByText(NAME)).toBeVisible({ timeout: 25_000 });

  const all = async () => (await (await d.request.get(`/api/appointments?from=2026-03-01&to=2026-04-30`)).json()).filter((a: { client: { name: string } }) => a.client.name === NAME);
  const booked = await all();
  const first = booked.find((a: { date: string }) => a.date === DAY);
  expect(booked.map((a: { date: string }) => a.date)).toEqual(['2026-03-03', '2026-03-17', '2026-03-31', '2026-04-14', '2026-04-28']);
  expect(first).toMatchObject({ time: '09:00', durationMinutes: 150, priceCents: 14500, status: 'scheduled' });

  // 5. On the phone: the reminder text (native sms: link, no private notes), then Mark Complete.
  await p.goto(`/appointments/${first.id}`);
  const text = (await p.getByRole('link', { name: 'Text' }).first().getAttribute('href')) ?? '';
  expect(text).toMatch(/^sms:\+15550100166[?&]body=/);
  expect(decodeURIComponent(text)).not.toContain(NOTE);
  await p.getByRole('button', { name: 'Mark Complete' }).click();
  await expect(p.locator('.badge-row')).toContainText('Completed');

  // 6. Paid, with the day the money arrived; then that date is corrected.
  await p.getByRole('button', { name: 'Mark Paid' }).click();
  const paid = p.getByRole('dialog', { name: 'Mark as Paid' });
  await paid.getByLabel('Money received on').fill('2026-03-05');
  await paid.getByRole('button', { name: 'Mark Paid' }).click();
  await expect(paymentRow(p)).toContainText('Paid, received Thu, Mar 5');
  await paymentRow(p).getByRole('button', { name: 'Change date' }).click();
  const change = p.getByRole('dialog', { name: 'Change Payment Date' });
  await change.getByLabel('Money received on').fill('2026-03-04');
  await change.getByRole('button', { name: 'Save Date' }).click();
  await expect(paymentRow(p)).toContainText('Paid, received Wed, Mar 4');

  // 7. The computer sees both when it looks again, and Money counts it in March by the corrected date.
  await d.goto(`/appointments/${first.id}`);
  await expect(d.locator('.badge-row')).toContainText('Completed');
  await expect(paymentRow(d)).toContainText('Paid, received Wed, Mar 4');
  await d.goto('/money?period=month&date=2026-03-15');
  await expect(d.locator('.money-period-title')).toContainText('March 2026');
  await expect(d.locator('main')).toContainText(NAME);
  const march = await (await d.request.get('/api/finance?period=month&date=2026-03-15')).json();
  expect(JSON.stringify(march)).toContain(NAME);

  // 8. Remove the client, then bring them back: history stays, nothing is duplicated.
  await d.goto(`/clients/${first.clientId}`);
  await d.getByRole('button', { name: 'Remove Client' }).click();
  await d.getByRole('dialog').getByRole('button', { name: `Yes, Remove ${NAME}` }).click();
  await expect(d.getByText('This client was removed. Their history is kept below.')).toBeVisible();
  await d.getByRole('button', { name: 'Bring Back' }).click();
  await expect(d.getByText(`${NAME} is back in your client list.`)).toBeVisible();
  const after = await all();
  const kept = after.find((a: { id: number }) => a.id === first.id);
  expect(kept).toMatchObject({ status: 'completed', paymentStatus: 'paid', paidOn: '2026-03-04' });
  expect(new Set(after.map((a: { id: number }) => a.id)).size).toBe(after.length);
  expect(after.filter((a: { date: string }) => a.date === DAY)).toHaveLength(1);
  const clients = (await (await d.request.get('/api/clients?search=Juniper')).json()).filter((c: { name: string }) => c.name === NAME);
  expect(clients).toHaveLength(1);
  expect(clients[0].archivedAt).toBeNull();

  // 9. The backup holds the client, the cleaning and its payment history.
  const backup = await (await d.request.get('/api/backup')).json();
  const backupClient = backup.clients.find((c: { name: string }) => c.name === NAME);
  expect(backupClient).toBeTruthy();
  expect(backup.appointments.find((a: { id: number }) => a.id === first.id)).toMatchObject({ status: 'completed', payment_status: 'paid', paid_on: '2026-03-04' });
  expect(backup.payment_events.filter((e: { appointment_id: number }) => e.appointment_id === first.id).length).toBeGreaterThanOrEqual(2);

  await desk.context.close();
  await phone.context.close();
});
