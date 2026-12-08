/**
 * v1.1 Sprint-07: the opt-in offline schedule (O07-1..O07-5), in a real browser with the real service
 * worker and IndexedDB, on the isolated v1-1 test database. Business today/tomorrow come from the server.
 * Every booking uses a unique fictional client and "Book It Anyway", so other files' cleanings never
 * collide. Fictional data only.
 */
import crypto from 'node:crypto';
import { chromium, devices, expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { E2E_PASSWORD } from '../playwright.config';

test.describe.configure({ mode: 'serial' });

const BASE = 'http://localhost:3203';
const FORBIDDEN = ['Gate code 4417', 'blue pot', '742 Fictional Lane', '555-010-0177', 'Bring ladder', 'Allergic to lilies', 'Offlinetest', '14000', '"140'];
const ALLOWED_FIELDS = ['date', 'durationMinutes', 'id', 'label', 'revision', 'status', 'time'];

let browser: Browser;
let desk: { context: BrowserContext; page: Page };
let today = '';
let tomorrow = '';

test.beforeAll(async () => {
  // Playwright applies offline mode to the service worker's own requests only with this switch, so
  // this file uses its own browser (a reload while offline really gets the saved app screen).
  process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1';
  browser = await chromium.launch();
  desk = await device('desktop');
  const time = await (await desk.page.request.get('/api/time')).json();
  today = time.today;
  tomorrow = time.tomorrow;
});

test.afterAll(async () => {
  await browser?.close();
  delete process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS;
});

async function device(kind: 'desktop' | 'phone' | 'small', extra: Parameters<Browser['newContext']>[0] = {}) {
  const options =
    kind === 'desktop'
      ? { viewport: { width: 1440, height: 900 } }
      : kind === 'small'
        ? { viewport: { width: 320, height: 720 }, isMobile: true, hasTouch: true }
        : devices['iPhone 13'];
  const context = await browser.newContext({ ...options, baseURL: BASE, ...extra });
  const page = await context.newPage();
  expect((await page.request.post('/api/login', { data: { password: E2E_PASSWORD } })).status()).toBe(200);
  return { context, page };
}

/** Open the app and wait until the service worker controls the page (so it can open offline). */
async function controlled(page: Page) {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  // The app registers /sw.js on the load event; wait for it, so a test's own registration is never overridden.
  await page.waitForFunction(() => document.readyState === 'complete');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
}

/** Book a cleaning for a unique fictional client, with private details that must never go offline. */
async function book(name: string, date: string, time: string) {
  const client = await desk.page.request.post('/api/clients', {
    data: { name, phone: '555-010-0177', address: '742 Fictional Lane', notes: 'Gate code 4417. Key under the blue pot.', preferences: 'Allergic to lilies' },
  });
  expect(client.status()).toBe(201);
  const res = await desk.page.request.post('/api/appointments', {
    data: { clientId: (await client.json()).id, clientName: name, date, time, price: '140', notes: 'Bring ladder', allowConflict: true, requestId: crypto.randomUUID() },
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()).appointment as { id: number; revision: number };
}

const serverRecord = async (id: number) => (await desk.page.request.get(`/api/appointments/${id}`)).json();

type Dump = { databases: string[]; flag: string | null; meta: Record<string, unknown>; queue: Record<string, Record<string, unknown>> };

/** Everything Veronica stored in this browser: IndexedDB, the on/off flag, nothing else. */
async function storage(page: Page): Promise<Dump> {
  return page.evaluate(async () => {
    const databases = (await indexedDB.databases()).map((d) => d.name ?? '');
    const flag = localStorage.getItem('veronica.offline');
    if (!databases.includes('veronica-offline')) return { databases, flag, meta: {}, queue: {} };
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('veronica-offline');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const all = (name: string) =>
      new Promise<Record<string, unknown>>((resolve) => {
        const store = db.transaction(name).objectStore(name);
        const keys = store.getAllKeys();
        keys.onsuccess = () => {
          const values = store.getAll();
          values.onsuccess = () => resolve(Object.fromEntries(keys.result.map((k, i) => [String(k), values.result[i]])));
        };
      });
    const result = { databases, flag, meta: await all('meta'), queue: (await all('queue')) as Record<string, Record<string, unknown>> };
    db.close();
    return result;
  });
}

/** Change what is stored (to simulate an old copy, a moved clock or another identity). */
async function tamper(page: Page, change: { syncedAtShiftMs?: number; identity?: string }) {
  await page.evaluate(async ({ syncedAtShiftMs, identity }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const r = indexedDB.open('veronica-offline');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    await new Promise<void>((resolve) => {
      const tx = db.transaction(['meta', 'queue'], 'readwrite');
      const meta = tx.objectStore('meta');
      const get = meta.get('snapshot');
      get.onsuccess = () => {
        const snap = get.result;
        if (snap) {
          if (syncedAtShiftMs !== undefined) snap.syncedAt = Date.now() + syncedAtShiftMs;
          if (identity) snap.identity = identity;
          meta.put(snap, 'snapshot');
        }
      };
      if (identity) {
        const queue = tx.objectStore('queue');
        const all = queue.getAll();
        all.onsuccess = () => all.result.forEach((c) => queue.put({ ...c, identity }));
      }
      tx.oncomplete = () => resolve();
    });
    db.close();
  }, change);
}

const snapshotIds = async (page: Page) => {
  const snap = (await storage(page)).meta.snapshot as { items?: { id: number }[] } | undefined;
  return (snap?.items ?? []).map((i) => i.id);
};
const queueOf = async (page: Page) => Object.values((await storage(page)).queue);

async function turnOn(page: Page) {
  await page.goto('/settings');
  const section = page.locator('section[aria-labelledby="offline-heading"]');
  await section.scrollIntoViewIfNeeded();
  const button = section.getByRole('button', { name: 'Turn On Offline Schedule' });
  await expect(button).toBeDisabled();
  await section.getByRole('checkbox', { name: /This is my own device/ }).check();
  await button.click();
  await expect(section.getByText('On.', { exact: true })).toBeVisible();
}

const rowFor = (page: Page, label: string) => page.locator('.offline-item', { hasText: label });

let phone: { context: BrowserContext; page: Page };
let first: { id: number };
let later: { id: number };

test('O07-1: offline mode is off by default: nothing stored, nothing shown offline', async () => {
  const { context, page } = await device('phone');
  await controlled(page);
  const before = await storage(page);
  expect(before.databases).not.toContain('veronica-offline');
  expect(before.flag).toBeNull();
  await page.goto('/settings');
  const section = page.locator('section[aria-labelledby="offline-heading"]');
  await expect(section).toContainText('It is not encrypted by Veronica');
  await expect(section).toContainText('Never saved: addresses, phone numbers, notes, gate codes');
  await expect(section.getByRole('button', { name: 'Turn On Offline Schedule' })).toBeDisabled();

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText("We couldn't reach Veronica")).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Offline Schedule', exact: true })).toHaveCount(0);
  expect((await storage(page)).databases).not.toContain('veronica-offline');
  await context.close();
});

test('O07-1/O07-2: turned on for a trusted device, only the allowlist for today and tomorrow is stored', async () => {
  first = await book('Olivia Offlinetest', today, '06:00');
  later = await book('Tobias Tomorrowtest', tomorrow, '08:00');
  const beyond = await book('Dora Dayaftertest', '2099-01-05', '09:00');
  phone = await device('phone');
  await controlled(phone.page);
  await turnOn(phone.page);
  await expect.poll(() => snapshotIds(phone.page)).toEqual(expect.arrayContaining([first.id, later.id]));

  const dump = await storage(phone.page);
  expect(dump.flag).toBe('1');
  const snap = dump.meta.snapshot as { items: Record<string, unknown>[]; today: string; tomorrow: string };
  expect(snap.today).toBe(today);
  expect(snap.items.every((i) => i.date === today || i.date === tomorrow)).toBe(true);
  expect(snap.items.map((i) => i.id)).not.toContain(beyond.id);
  for (const item of snap.items) expect(Object.keys(item).sort()).toEqual(ALLOWED_FIELDS);
  expect(snap.items.find((i) => i.id === first.id)).toMatchObject({ label: 'Olivia O.', status: 'scheduled', time: '06:00' });
  const text = JSON.stringify(dump);
  for (const secret of FORBIDDEN) expect(text, secret).not.toContain(secret);
  expect(Object.keys(dump.meta).sort()).toEqual(['settings', 'snapshot']);

  // Business data is still never in the service worker's cache.
  const cached = await phone.page.evaluate(async () => {
    const urls: string[] = [];
    for (const name of await caches.keys()) for (const r of await (await caches.open(name)).keys()) urls.push(new URL(r.url).pathname);
    return urls;
  });
  expect(cached.filter((u) => u.startsWith('/api/'))).toEqual([]);
});

test('O07-2/O07-3: offline, the stored schedule opens; Mark Complete is queued once through a double tap and a reload', async () => {
  const { context, page } = phone;
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Offline Schedule', exact: true })).toBeVisible();
  await expect(page.getByText('Offline: this may be out of date.')).toBeVisible();
  await expect(page.getByText(/Last updated from Veronica .* \(just now\)/)).toBeVisible();
  await expect(page.getByText('While offline you can only mark today\'s cleanings complete.')).toBeVisible();
  await expect(rowFor(page, 'Tobias T.').getByRole('button', { name: 'Mark Complete' })).toHaveCount(0);

  const row = rowFor(page, 'Olivia O.');
  await row.getByRole('button', { name: 'Mark Complete' }).dblclick();
  await expect(row.getByText('Pending:')).toBeVisible();
  await expect(row).toContainText('It will be sent when you are back online.');
  await expect(row.locator('.badge')).toContainText('Scheduled'); // not shown as saved before the server says so
  await expect(page.getByText('1 change is waiting to be sent.')).toBeVisible();
  expect((await queueOf(page)).filter((c) => c.appointmentId === first.id)).toHaveLength(1);

  await page.reload();
  await expect(rowFor(page, 'Olivia O.').getByText('Pending:')).toBeVisible();
  const queue = await queueOf(page);
  expect(queue).toHaveLength(1);
  expect(queue[0]).toMatchObject({ appointmentId: first.id, action: 'complete', expectedRevision: 1, state: 'pending', attempts: 0 });
  expect(Object.keys(queue[0]).sort()).toEqual(['action', 'appointmentId', 'attempts', 'createdAt', 'expectedRevision', 'identity', 'requestId', 'state']);
  expect((await serverRecord(first.id)).status).toBe('scheduled'); // nothing claimed as saved

  await page.screenshot({ path: test.info().outputPath('offline-schedule-phone.png'), fullPage: true });
});

test('O07-4: back online, the queued completion is sent once and shown as Synced', async () => {
  const { context, page } = phone;
  await context.setOffline(false);
  await expect.poll(async () => (await queueOf(page))[0]?.state, { timeout: 15_000 }).toBe('synced');
  const record = await serverRecord(first.id);
  expect(record).toMatchObject({ status: 'completed', revision: 2 });
  // The app comes back by itself (on the page the phone was on), with the result in words.
  await expect(page.getByRole('heading', { name: 'Offline Schedule', exact: true })).toHaveCount(0, { timeout: 15_000 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await expect(page.locator('.offline-queue-notice')).toContainText('1 change made offline was saved.');
  await page.locator('.offline-queue-notice').getByRole('link', { name: 'Review' }).click();
  await expect(rowFor(page, 'Olivia O.').getByText('Synced:')).toBeVisible();
  await rowFor(page, 'Olivia O.').getByRole('button', { name: 'OK' }).click();
  await expect.poll(async () => (await queueOf(page)).length).toBe(0);
  // Sent again by a later sync? No: still exactly one revision step.
  expect((await serverRecord(first.id)).revision).toBe(2);
});

test('O07-4: a lost answer is retried without a second effect; a change made elsewhere is a Conflict, never overwritten', async () => {
  const lost = await book('Lark Lostreply', today, '06:15');
  const raced = await book('Cato Conflicttest', today, '06:30');
  const { context, page } = phone;
  await page.goto('/');
  await expect.poll(() => snapshotIds(page)).toEqual(expect.arrayContaining([lost.id, raced.id]));

  await context.setOffline(true);
  await page.reload();
  await rowFor(page, 'Lark L.').getByRole('button', { name: 'Mark Complete' }).click();
  await expect(rowFor(page, 'Lark L.').getByText('Pending:')).toBeVisible();
  await rowFor(page, 'Cato C.').getByRole('button', { name: 'Mark Complete' }).click();
  await expect(rowFor(page, 'Cato C.').getByText('Pending:')).toBeVisible();

  // Meanwhile the computer cancels Cato's cleaning.
  expect((await desk.page.request.post(`/api/appointments/${raced.id}/status`, { data: { status: 'canceled', expectedRevision: 1 } })).status()).toBe(200);

  // The first send of Lark's completion reaches the server, but the answer is lost.
  // Resends (the browser's own included) also fail, without reaching the server, until released below.
  let lostOnce = false;
  let released = false;
  await page.route(`**/api/appointments/${lost.id}/status`, async (route) => {
    if (released) return route.continue();
    if (!lostOnce) {
      lostOnce = true;
      await route.fetch();
    }
    await route.abort('connectionreset');
  });
  await context.setOffline(false);
  await expect.poll(() => lostOnce, { timeout: 15_000 }).toBe(true);
  await expect.poll(async () => (await serverRecord(lost.id)).status).toBe('completed');
  const afterLost = await queueOf(page);
  expect(afterLost.find((c) => c.appointmentId === lost.id)).toMatchObject({ state: 'pending', attempts: 1 });

  // Next sync (the owner looks again): same request id, applied once; the stale one becomes a Conflict.
  released = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect.poll(async () => (await queueOf(page)).find((c) => c.appointmentId === lost.id)?.state, { timeout: 15_000 }).toBe('synced');
  await expect.poll(async () => (await queueOf(page)).find((c) => c.appointmentId === raced.id)?.state).toBe('conflict');
  expect(await serverRecord(lost.id)).toMatchObject({ status: 'completed', revision: 2 });
  expect(await serverRecord(raced.id)).toMatchObject({ status: 'canceled', revision: 2 });

  await page.goto('/offline');
  await expect(page.locator('.offline-change-conflict')).toContainText('Changed on another device, so this was not saved.');
  await page.unroute(`**/api/appointments/${lost.id}/status`);
  const acknowledge = page.getByRole('button', { name: /^(OK|Dismiss)$/ });
  await expect(acknowledge).toHaveCount(2);
  await acknowledge.first().click();
  await expect(acknowledge).toHaveCount(1);
  await acknowledge.first().click();
  await expect.poll(async () => (await queueOf(page)).length).toBe(0);
});

test('O07-4: when the session has ended, nothing is sent until the owner signs in again', async () => {
  const signedOut = await book('Sami Sessiontest', today, '06:45');
  const { context, page } = phone;
  await page.goto('/');
  await expect.poll(() => snapshotIds(page)).toContain(signedOut.id);
  await context.setOffline(true);
  await page.reload();
  await rowFor(page, 'Sami S.').getByRole('button', { name: 'Mark Complete' }).click();
  await expect(rowFor(page, 'Sami S.').getByText('Pending:')).toBeVisible();

  await context.clearCookies(); // the session ended (expired, or signed out elsewhere)
  await context.setOffline(false);
  await expect(page.getByRole('textbox', { name: 'Password' })).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1500);
  expect((await queueOf(page))[0]).toMatchObject({ appointmentId: signedOut.id, state: 'pending' });
  expect((await serverRecord(signedOut.id)).status).toBe('scheduled');

  await page.getByRole('textbox', { name: 'Password' }).fill(E2E_PASSWORD);
  await page.getByRole('button', { name: 'Open Veronica' }).click();
  await expect.poll(async () => (await serverRecord(signedOut.id)).status, { timeout: 15_000 }).toBe('completed');
  await expect.poll(async () => (await queueOf(page))[0]?.state).toBe('synced');
  await page.goto('/offline');
  await page.getByRole('button', { name: 'OK' }).click();
});

test('O07-4/O07-5: after an identity change (password changed), nothing queued is sent and the old schedule is deleted', async () => {
  const blocked = await book('Ida Identitytest', today, '07:00');
  const { context, page } = phone;
  await page.goto('/');
  await expect.poll(() => snapshotIds(page)).toContain(blocked.id);
  await context.setOffline(true);
  await page.reload();
  await rowFor(page, 'Ida I.').getByRole('button', { name: 'Mark Complete' }).click();
  await expect(rowFor(page, 'Ida I.').getByText('Pending:')).toBeVisible();
  // The API tests prove the fingerprint changes with the password; here the stored copy is made to
  // belong to another identity, as it would after a password change.
  await tamper(page, { identity: 'another-identity-00000' });
  await page.reload();

  await context.setOffline(false);
  await expect.poll(async () => (await queueOf(page))[0]?.state, { timeout: 15_000 }).toBe('blocked');
  expect((await serverRecord(blocked.id)).status).toBe('scheduled');
  await expect.poll(async () => ((await storage(page)).meta.snapshot as { identity?: string } | undefined)?.identity).not.toBe('another-identity-00000');
  await page.goto('/offline');
  await expect(page.locator('.offline-change-blocked')).toContainText("Not sent: Veronica's password was changed");
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await expect.poll(async () => (await queueOf(page)).length).toBe(0);
});

test('O07-2: an old copy expires after 24 hours and a clock moved backwards hides it; both are deleted', async () => {
  const { context, page } = phone;
  await page.goto('/');
  await expect.poll(async () => (await storage(page)).meta.snapshot).toBeTruthy();
  await context.setOffline(true);
  await tamper(page, { syncedAtShiftMs: -(24 * 60 * 60 * 1000 + 60_000) });
  await page.reload();
  await expect(page.getByText('The offline schedule has expired')).toBeVisible();
  await expect(page.locator('.offline-item')).toHaveCount(0);
  await expect.poll(async () => (await storage(page)).meta.snapshot).toBeUndefined();

  await context.setOffline(false);
  await expect.poll(async () => (await storage(page)).meta.snapshot, { timeout: 15_000 }).toBeTruthy();
  await context.setOffline(true);
  await tamper(page, { syncedAtShiftMs: 60 * 60 * 1000 }); // saved "in the future": the clock went back
  await page.reload();
  await expect(page.getByText("This device's clock changed")).toBeVisible();
  await expect.poll(async () => (await storage(page)).meta.snapshot).toBeUndefined();
  await context.setOffline(false);
});

test('O07-5: signing out warns about unsent changes, then deletes everything, in every open tab', async () => {
  const pendingOne = await book('Wren Warningtest', today, '07:15');
  const { context, page } = phone;
  await page.goto('/');
  await expect.poll(() => snapshotIds(page), { timeout: 15_000 }).toContain(pendingOne.id);
  const other = await context.newPage();
  // Keep the change waiting: its send never gets an answer (held open), so it stays Pending.
  await context.route(`**/api/appointments/${pendingOne.id}/status`, () => undefined);
  await context.setOffline(true);
  await other.goto('/offline');
  await rowFor(other, 'Wren W.').getByRole('button', { name: 'Mark Complete' }).click();
  await expect(rowFor(other, 'Wren W.').getByText('Pending:')).toBeVisible();
  await context.setOffline(false);
  await expect(other.locator('.topbar')).toBeVisible(); // back in the signed-in app, still on the offline page
  await expect(rowFor(other, 'Wren W.').getByText('Pending:')).toBeVisible();

  await page.goto('/settings');
  await page.getByRole('button', { name: 'Sign Out' }).click();
  const dialog = page.getByRole('dialog', { name: '1 change not sent yet' });
  await expect(dialog).toContainText('will not be saved');
  await dialog.getByRole('button', { name: 'Keep Them' }).click();
  await expect(page.getByRole('button', { name: 'Sign Out' })).toBeVisible();
  expect((await queueOf(page)).length).toBe(1);

  await page.getByRole('button', { name: 'Sign Out' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Signing Out Anyway' }).click();
  await expect(page.getByRole('textbox', { name: 'Password' })).toBeVisible();
  const after = await storage(page);
  expect(after.databases).not.toContain('veronica-offline');
  expect(after.flag).toBeNull();
  // The other tab dropped what it showed, at once.
  await expect(other.locator('.offline-item')).toHaveCount(0);
  await expect(other.getByText('Offline schedule is turned off on this device.')).toBeVisible();
  expect(await other.content()).not.toContain('Wren W.');
  expect((await serverRecord(pendingOne.id)).status).toBe('scheduled');
  await context.unroute(`**/api/appointments/${pendingOne.id}/status`);
  await context.close();
});

test('O07-5: turning it off deletes everything; a browser that refuses storage gets a plain message', async () => {
  const { context, page } = await device('phone');
  await controlled(page);
  await turnOn(page);
  await expect.poll(async () => (await storage(page)).meta.snapshot).toBeTruthy();
  await page.getByRole('button', { name: 'Turn Off and Delete' }).click();
  await expect(page.getByRole('button', { name: 'Turn On Offline Schedule' })).toBeVisible();
  const after = await storage(page);
  expect(after.databases).not.toContain('veronica-offline');
  expect(after.flag).toBeNull();
  await context.close();

  const refused = await device('phone');
  await refused.context.addInitScript(() => {
    Object.defineProperty(IDBFactory.prototype, 'open', {
      value: () => {
        throw new DOMException('The operation is insecure.', 'SecurityError');
      },
    });
  });
  await refused.page.goto('/settings');
  const section = refused.page.locator('section[aria-labelledby="offline-heading"]');
  await section.getByRole('checkbox', { name: /This is my own device/ }).check();
  await section.getByRole('button', { name: 'Turn On Offline Schedule' }).click();
  await expect(section.getByRole('alert')).toContainText("This browser won't let Veronica save the offline schedule");
  await expect(section.getByRole('button', { name: 'Turn On Offline Schedule' })).toBeVisible();
  expect(await refused.page.evaluate(() => localStorage.getItem('veronica.offline'))).toBeNull();
  await refused.context.close();
});

test('offline schedule fits a 320 px phone without sideways scrolling', async () => {
  await book('Maximiliana Wolfeschlegelsteinhausen-Bergerdorff', today, '07:30');
  const { context, page } = await device('small');
  await controlled(page);
  await turnOn(page);
  await expect.poll(async () => (await storage(page)).meta.snapshot).toBeTruthy();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Offline Schedule', exact: true })).toBeVisible();
  await expect(rowFor(page, 'Maximiliana W.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  const button = rowFor(page, 'Maximiliana W.').getByRole('button', { name: 'Mark Complete' });
  const box = await button.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 320 && box.height >= 44).toBe(true);
  await page.screenshot({ path: test.info().outputPath('offline-schedule-320.png'), fullPage: true });
  await context.setOffline(false);
  await expect(page.locator('.topbar')).toBeVisible();
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Turn Off and Delete' }).click();
  await context.close();
});
