/**
 * Sprint-01 on the Today screen: Tomorrow (S1), client notes (S2), the workload line (S3) and Today's Money (S4).
 * Runs on its own server and brand-new database (port 3202), so the money totals are exact.
 * All names, addresses and "gate codes" are fictional.
 */
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { addCleaning, day } from './helpers';
import { formatMonthDay, formatWeekday } from '../shared/dates';
import { E2E_PASSWORD } from '../playwright.config';

test.describe.configure({ mode: 'serial' });

const MARIA_NOTES = [
  'Gate code 4321 (fictional). Friendly dog named Biscuit, please keep the back door closed.',
  'Spare key under the blue pot by the side door.',
  'Use the green cloths in the hall closet for the kitchen counters.',
  'Do not move the plants on the window sill.',
  'Leave the porch light on when you finish.',
].join('\n');
const LINDA_NOTES = '<b>Ring twice</b> & wait <script>(plain text test)</script>';

async function signIn(request: APIRequestContext) {
  expect((await request.post('/api/login', { data: { password: E2E_PASSWORD } })).status()).toBe(200);
}

async function api(request: APIRequestContext, method: 'post' | 'put', path: string, data: object) {
  const res = await request[method](path, { data });
  expect(res.status(), `${method} ${path}`).toBeLessThan(300);
  return res.json();
}

const book = async (request: APIRequestContext, clientName: string, date: string, time: string, extra: object = {}) =>
  (await api(request, 'post', '/api/appointments', { clientName, date, time, requestId: crypto.randomUUID(), ...extra })).appointment as {
    id: number;
  };

async function phonePage(browser: Browser, width = 390) {
  const context = await browser.newContext({ viewport: { width, height: 844 }, baseURL: 'http://localhost:3202' });
  const page = await context.newPage();
  await signIn(page.request);
  return { context, page };
}

const region = (page: Page, name: string) => page.getByRole('region', { name });

test.beforeEach(async ({ page }) => {
  await signIn(page.request);
});

test('empty day: Tomorrow says nothing is booked, no money or workload lines', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('No cleanings today', { exact: true })).toBeVisible();
  const tomorrow = region(page, 'Tomorrow');
  await expect(tomorrow).toContainText('Nothing booked for tomorrow.');
  await expect(tomorrow).toContainText(`${formatWeekday(day(1))}, ${formatMonthDay(day(1))}`);
  await expect(tomorrow.getByRole('link', { name: 'See tomorrow in the Calendar' })).toHaveAttribute(
    'href',
    `/calendar?view=week&date=${day(1)}`,
  );
  await expect(page.getByRole('region', { name: "Today's Money" })).toHaveCount(0);
  await expect(page.locator('.today-workload')).toHaveCount(0);
});

test('seed a fictional day', async ({ page }) => {
  const r = page.request;
  await api(r, 'post', '/api/clients', { name: 'Maria Johnson', address: '123 Main Street, Springfield', defaultPrice: '120', notes: MARIA_NOTES });
  await api(r, 'post', '/api/clients', { name: 'Jennifer Smith', address: '456 Oak Avenue, Springfield', defaultPrice: '95' });
  await api(r, 'post', '/api/clients', { name: 'Robert Davis', address: '789 Pine Road, Springfield', defaultPrice: '150', notes: 'Allergic to scented products.' });
  await api(r, 'post', '/api/clients', { name: 'Linda Garcia', address: '22 Elm Court, Springfield', notes: LINDA_NOTES });
  await api(r, 'post', '/api/clients', { name: 'Quinn Testwell', address: '12 Placeholder Lane, Springfield', defaultPrice: '110' });
  await api(r, 'post', '/api/clients', { name: 'Avery Placeholder', address: '8 Sample Street, Springfield', defaultPrice: '85' });

  const old = await book(r, 'Robert Davis', day(-3), '09:00'); // finished earlier, still unpaid
  await api(r, 'post', `/api/appointments/${old.id}/status`, { status: 'completed' });

  const jen = await book(r, 'Jennifer Smith', day(0), '08:00'); // done and paid
  await api(r, 'post', `/api/appointments/${jen.id}/status`, { status: 'completed' });
  await api(r, 'post', `/api/appointments/${jen.id}/payment`, { paymentStatus: 'paid' });
  const maria = await book(r, 'Maria Johnson', day(0), '10:00', { notes: 'Bring extra vacuum bags.' });
  await api(r, 'post', `/api/appointments/${maria.id}/payment`, { paymentStatus: 'paid' }); // paid in advance
  await book(r, 'Linda Garcia', day(0), '13:00'); // no price
  await book(r, 'Robert Davis', day(0), '15:30'); // unpaid
  const avery = await book(r, 'Avery Placeholder', day(0), '17:30'); // paid, then canceled
  await api(r, 'post', `/api/appointments/${avery.id}/payment`, { paymentStatus: 'paid' });
  await api(r, 'post', `/api/appointments/${avery.id}/status`, { status: 'canceled' });

  await book(r, 'Quinn Testwell', day(1), '09:00');
  await book(r, 'Maria Johnson', day(1), '13:30');
  const canceled = await book(r, 'Robert Davis', day(1), '16:00');
  await api(r, 'post', `/api/appointments/${canceled.id}/status`, { status: 'canceled' });
});

test('S3: the workload line sits under the unchanged count and ignores canceled cleanings', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.today-count')).toHaveText('4 Cleanings Today · 1 done');
  await expect(page.locator('.today-workload')).toHaveText('3 left · about 6 hours to go');
  await expect(page.locator('.today-workload')).not.toContainText(/driv/i);
});

test("S4: Today's Money counts today's cleanings only, with advance payments, missing prices and cancellations", async ({ page }) => {
  await page.goto('/');
  const money = region(page, "Today's Money");
  await expect(money).toContainText("for today's 4 cleanings");
  await expect(money.locator('.details > div')).toHaveText([/Expected\s*\$365/, /Marked paid\s*\$215/, /Still unpaid\s*\$150/]);
  await expect(money).toContainText('1 cleaning has no price, so it is not counted.');
  await expect(money).toContainText('A canceled cleaning was marked paid ($85).');
  await expect(money).not.toContainText(/received|earned|revenue|income/i);

  // "Not Paid Yet" (finished, any day) is unchanged and kept apart from "Still unpaid" (today).
  const unpaid = region(page, 'Not Paid Yet');
  await expect(unpaid).toContainText('$150 total');
  await expect(unpaid.getByRole('link')).toHaveCount(1);
  await expect(unpaid).toContainText('Robert Davis');
  await expect(unpaid).not.toContainText('Still unpaid');
  await expect(money).not.toContainText('Not Paid Yet');
});

test('S1: Tomorrow lists booked cleanings in time order, hides canceled ones and never shows client notes', async ({ page }) => {
  await page.goto('/');
  const tomorrow = region(page, 'Tomorrow');
  await expect(tomorrow).toContainText(`${formatWeekday(day(1))}, ${formatMonthDay(day(1))} · 2 cleanings`);
  const rows = tomorrow.getByRole('listitem');
  await expect(rows).toHaveText([/9:00 AM · Quinn Testwell\s*12 Placeholder Lane/, /1:30 PM · Maria Johnson\s*123 Main Street/]);
  await expect(tomorrow).toContainText('1 canceled cleaning not shown.');
  await expect(tomorrow).not.toContainText('Robert Davis');
  for (const name of ['Tomorrow', "Today's Schedule", 'Not Paid Yet']) {
    await expect(region(page, name)).not.toContainText('Gate code');
    await expect(region(page, name)).not.toContainText('Allergic');
  }

  await tomorrow.getByRole('link', { name: 'See tomorrow in the Calendar' }).click();
  await expect(page).toHaveURL(new RegExp(`/calendar\\?view=week&date=${day(1)}$`));
  await expect(page.getByRole('main')).toContainText('Quinn Testwell');
});

test('S1: a cleaning paid in advance tomorrow says so in words; a new one appears without reloading', async ({ page }) => {
  await page.goto('/');
  const tomorrow = region(page, 'Tomorrow');
  await tomorrow.getByRole('link', { name: /Quinn Testwell/ }).click();
  await page.getByRole('button', { name: 'Mark Paid' }).click();
  // v1.1 Sprint-03: Mark Paid asks when the money arrived (today is filled in) before recording it.
  await page.getByRole('dialog', { name: 'Mark as Paid' }).getByRole('button', { name: 'Mark Paid' }).click();
  await expect(page.getByRole('status')).toContainText('Marked as paid.');
  await page.getByRole('navigation', { name: 'Main' }).first().getByRole('link', { name: 'Today' }).click();
  await expect(tomorrow.getByRole('link', { name: /Quinn Testwell/ })).toContainText('Paid in advance');
  // Tomorrow's money is not today's money.
  await expect(region(page, "Today's Money").locator('.details > div').first()).toHaveText(/\$365/);

  await addCleaning(page, { client: 'Jennifer Smith', date: day(1), time: '11:00', pick: true });
  await expect(page.getByRole('status')).toContainText('Cleaning added');
  await expect(tomorrow).toContainText('3 cleanings');
  await expect(tomorrow.getByRole('listitem').nth(1)).toContainText('11:00 AM · Jennifer Smith');
});

test('S2: client notes on the Next Cleaning card are labelled, kept apart from cleaning notes, and shortened', async ({ page }) => {
  await page.goto('/');
  const card = page.getByRole('article', { name: 'Next cleaning: Maria Johnson' });
  const notes = card.locator('.next-client-notes');
  await expect(notes).toContainText('Client notes');
  await expect(notes).toContainText('Gate code 4321 (fictional)');
  await expect(notes).toContainText('See all details for the full notes.');
  await expect(card.locator('.next-notes')).toHaveText(/Notes for this cleaning:\s*Bring extra vacuum bags\./);
  // The long notes are limited to 4 lines on the card.
  const box = await notes.locator('.next-client-notes-text').evaluate((el) => ({
    height: el.clientHeight,
    line: parseFloat(getComputedStyle(el).lineHeight),
  }));
  expect(box.height).toBeLessThanOrEqual(box.line * 4 + 2);
});

test('S2: the appointment page shows the full client notes and the cleaning notes separately', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('article', { name: 'Next cleaning: Maria Johnson' }).getByRole('link', { name: 'See all details' }).click();
  const terms = page.locator('.details dt');
  await expect(terms.filter({ hasText: 'Client notes' })).toHaveCount(1);
  await expect(page.locator('.client-notes-full')).toContainText('Leave the porch light on when you finish.');
  const cleaningNotes = page.locator('.details > div').filter({ has: page.locator('dt', { hasText: 'Notes for this cleaning' }) });
  await expect(cleaningNotes).toContainText('Bring extra vacuum bags.');
  await expect(cleaningNotes).not.toContainText('Gate code');
});

test('S2: notes that look like HTML are shown as plain text; missing notes offer a link to add some', async ({ page }) => {
  await page.goto('/');
  await region(page, "Today's Schedule").getByRole('link', { name: /Linda Garcia/ }).click();
  const full = page.locator('.client-notes-full');
  await expect(full).toHaveText(LINDA_NOTES);
  await expect(full.locator('b, script')).toHaveCount(0);

  await page.goto('/');
  await region(page, "Today's Schedule").getByRole('link', { name: /Jennifer Smith/ }).click();
  const row = page.locator('.details > div').filter({ has: page.locator('dt', { hasText: 'Client notes' }) });
  await expect(row).toContainText('No client notes.');
  await expect(row.getByRole('link', { name: /Add notes on the client page/ })).toBeVisible();
});

test('S3/S4: completing a cleaning updates the workload line at once; money follows payment, not completion', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('article', { name: 'Next cleaning: Maria Johnson' }).getByRole('button', { name: 'Complete' }).click();
  await expect(page.getByRole('status')).toContainText("Maria Johnson's cleaning is marked complete.");
  await expect(page.locator('.today-count')).toHaveText('4 Cleanings Today · 2 done');
  await expect(page.locator('.today-workload')).toHaveText('2 left · about 4 hours to go');
  await expect(region(page, "Today's Money").locator('.details > div')).toHaveText([/\$365/, /\$215/, /\$150/]);
});

test('layout: two columns on a laptop, the approved order on a phone, no sideways scrolling', async ({ page, browser }) => {
  await page.goto('/');
  const box = async (p: Page, name: string) => (await region(p, name).boundingBox())!;
  const [next, tomorrow, schedule, money, unpaid] = await Promise.all(
    ['Next Cleaning', 'Tomorrow', "Today's Schedule", "Today's Money", 'Not Paid Yet'].map((n) => box(page, n)),
  );
  // Left: Next, then Tomorrow. Right: Schedule, Money, Not Paid Yet.
  expect(tomorrow.x).toBeCloseTo(next.x, 0);
  expect(tomorrow.y).toBeGreaterThan(next.y + next.height - 1);
  expect(schedule.x).toBeGreaterThan(next.x + next.width - 1);
  expect(money.y).toBeGreaterThan(schedule.y + schedule.height - 1);
  expect(unpaid.y).toBeGreaterThan(money.y + money.height - 1);

  for (const width of [1024, 768, 390, 320]) {
    const { context, page: phone } = await phonePage(browser, width);
    await phone.goto('/');
    await expect(region(phone, 'Tomorrow')).toContainText('3 cleanings');
    const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `Today at ${width}px`).toBeLessThanOrEqual(0);
    if (width < 1024) {
      const ys = await Promise.all(
        ['Next Cleaning', "Today's Schedule", 'Tomorrow', "Today's Money", 'Not Paid Yet'].map(async (n) => (await box(phone, n)).y),
      );
      expect(ys, `section order at ${width}px`).toEqual([...ys].sort((a, b) => a - b));
    }
    await context.close();
  }
});

test.describe('dates at month and year ends, and across time zones', () => {
  const seedAround = async (page: Page) => {
    for (const date of ['2031-01-01', '2031-03-01', '2032-02-29']) await book(page.request, 'Quinn Testwell', date, '09:00');
  };

  test('seed cleanings on the days after month and year ends', async ({ page }) => {
    await seedAround(page);
  });

  for (const [now, label, expected] of [
    ['2030-12-31T12:00:00', 'Wednesday, Jan 1', 'year end'],
    ['2031-02-28T12:00:00', 'Saturday, Mar 1', 'month end (not a leap year)'],
    ['2032-02-28T12:00:00', 'Sunday, Feb 29', 'leap day'],
  ] as const) {
    test(`Tomorrow after ${expected}`, async ({ page }) => {
      await page.clock.setFixedTime(new Date(now));
      await page.goto('/');
      const tomorrow = region(page, 'Tomorrow');
      await expect(tomorrow).toContainText(`${label} · 1 cleaning`);
      await expect(tomorrow).toContainText('9:00 AM · Quinn Testwell');
    });
  }

  test('Today and Tomorrow follow the business time zone on every device, wherever it is (SUP-3)', async ({ browser, page }) => {
    // Replaces the Sprint-01 "device's own calendar day" check, as approved in SUP-3.
    // 05:30 UTC on Jan 1, 2031 is still Dec 31 in Denver, but already the afternoon of Jan 1 in Tokyo.
    const instant = new Date('2031-01-01T05:30:00Z');
    const before = (await (await page.request.get('/api/time')).json()).timeZone;
    const choose = async (timeZone: string) => {
      const settings = await (await page.request.get('/api/settings')).json();
      expect((await page.request.put('/api/settings', { data: { ...settings, timeZone } })).status()).toBe(200);
    };
    await choose('America/Denver');
    try {
      for (const timezoneId of ['America/Denver', 'Asia/Tokyo']) {
        const context = await browser.newContext({ timezoneId, baseURL: 'http://localhost:3202', viewport: { width: 1440, height: 900 } });
        const device = await context.newPage();
        await signIn(device.request);
        await device.clock.setFixedTime(instant);
        await device.goto('/');
        await expect(device.locator('.today-date'), `device in ${timezoneId}`).toHaveText('Tuesday, December 31, 2030');
        await expect(region(device, 'Tomorrow'), `device in ${timezoneId}`).toContainText('Wednesday, Jan 1 · 1 cleaning');
        await context.close();
      }
    } finally {
      await choose(before);
    }
  });
});
