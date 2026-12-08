/**
 * v1.1 Sprint-05: installable desktop and mobile experience, and SUP-2 (phone reading order on Today).
 * Project v1-1 (port 3203), production build with its real service worker. Fictional data only.
 */
import crypto from 'node:crypto';
import { chromium, devices, expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { E2E_PASSWORD } from '../playwright.config';
import { day } from './helpers';

test.describe.configure({ mode: 'serial' });

const BASE = 'http://localhost:3203';
const PHONE_ORDER = ['next-heading', 'schedule-heading', 'tomorrow-heading', 'money-heading', 'unpaid-heading'];

async function signIn(request: APIRequestContext) {
  expect((await request.post('/api/login', { data: { password: E2E_PASSWORD } })).status()).toBe(200);
}

async function sized(browser: Browser, width: number, height: number, extra: Parameters<Browser['newContext']>[0] = {}) {
  const context = await browser.newContext({ viewport: { width, height }, baseURL: BASE, ...extra });
  const page = await context.newPage();
  await signIn(page.request);
  return { context, page };
}

const overflow = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** Section heading ids in DOM order, i.e. the order a screen reader reads them. */
const domOrder = (page: Page) =>
  page.locator('main section[aria-labelledby]').evaluateAll((sections) => sections.map((s) => s.getAttribute('aria-labelledby')));

/** Section heading ids from top to bottom on screen. */
const visualOrder = (page: Page) =>
  page.locator('main section[aria-labelledby]').evaluateAll((sections) =>
    sections
      .map((s) => ({ id: s.getAttribute('aria-labelledby'), y: s.getBoundingClientRect().top + window.scrollY }))
      .sort((a, b) => a.y - b.y)
      .map((s) => s.id),
  );

/** Presses Tab through the page and lists the Today sections in the order keyboard focus enters them. */
async function tabOrder(page: Page) {
  await page.locator('.today-add').focus();
  const seen: string[] = [];
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press('Tab');
    const where = await page.evaluate(() => {
      const active = document.activeElement;
      if (!active || active === document.body || active.closest('.bottomnav')) return 'end';
      return active.closest('section[aria-labelledby]')?.getAttribute('aria-labelledby') ?? null;
    });
    if (where === 'end') break;
    if (where && seen[seen.length - 1] !== where) seen.push(where);
  }
  return seen;
}

test('setup: today, tomorrow and an unpaid cleaning so every Today section shows', async ({ page }) => {
  await signIn(page.request);
  const book = async (clientName: string, date: string, time: string, extra = {}) => {
    const res = await page.request.post('/api/appointments', {
      data: { clientName, date, time, requestId: crypto.randomUUID(), phone: '555-010-0190', address: '5 Sample Lane', ...extra },
    });
    expect(res.status(), await res.text()).toBe(201);
    return (await res.json()).appointment;
  };
  await book('Gia Readorder', day(0), '20:00', { price: '90' });
  await book('Hugo Readorder', day(1), '09:00');
  const past = await book('Ivy Unpaid', day(-3), '10:00', { price: '75' });
  expect((await page.request.post(`/api/appointments/${past.id}/status`, { data: { status: 'completed' } })).status()).toBe(200);
});

test('SUP-2: on phones the markup, screen-reader order and Tab order all follow the visual order', async ({ browser }) => {
  for (const width of [320, 390]) {
    const { context, page } = await sized(browser, width, 800);
    await page.goto('/');
    await expect(page.getByRole('region', { name: /Not Paid Yet/ })).toBeVisible();
    await expect(page.locator('.today-col')).toHaveCount(0);
    expect(await domOrder(page), `DOM order at ${width}px`).toEqual(PHONE_ORDER);
    expect(await visualOrder(page), `visual order at ${width}px`).toEqual(PHONE_ORDER);
    const headings = await page.locator('main h2').allTextContents();
    expect(headings).toEqual([
      'Next Cleaning',
      "Today's Schedule",
      expect.stringMatching(/^Tomorrow/),
      expect.stringMatching(/^Today's Money/),
      expect.stringMatching(/^Not Paid Yet/),
    ]);
    // Keyboard focus enters the sections in the same order (sections without links are skipped by Tab).
    const tabs = await tabOrder(page);
    const indexes = tabs.map((id) => PHONE_ORDER.indexOf(id));
    expect(indexes, `Tab order at ${width}px: ${tabs.join(', ')}`).toEqual([...indexes].sort((a, b) => a - b));
    expect(tabs.length).toBeGreaterThanOrEqual(3);
    expect(await overflow(page), `sideways scroll at ${width}px`).toBeLessThanOrEqual(0);
    await context.close();
  }
});

test('SUP-2: the approved two-column desktop layout is unchanged, and resizing switches layouts live', async ({ page }) => {
  await signIn(page.request);
  await page.goto('/');
  await expect(page.locator('.today-col-main > section')).toHaveCount(2);
  expect(
    await page.locator('.today-col-main > section').evaluateAll((s) => s.map((x) => x.getAttribute('aria-labelledby'))),
  ).toEqual(['next-heading', 'tomorrow-heading']);
  expect(
    await page.locator('.today-col-side > section').evaluateAll((s) => s.map((x) => x.getAttribute('aria-labelledby'))),
  ).toEqual(['schedule-heading', 'money-heading', 'unpaid-heading']);
  const next = (await page.getByRole('region', { name: 'Next Cleaning' }).boundingBox())!;
  const schedule = (await page.getByRole('region', { name: "Today's Schedule" }).boundingBox())!;
  expect(schedule.x).toBeGreaterThan(next.x + next.width - 1);
  expect(Math.abs(schedule.y - next.y)).toBeLessThan(2);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.today-col')).toHaveCount(0);
  expect(await domOrder(page)).toEqual(PHONE_ORDER);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator('.today-col')).toHaveCount(2);
});

test('SUP-2: landscape phone and 200% zoom keep everything readable above the fixed bars, without sideways scrolling', async ({ browser }) => {
  // 200% zoom on a 1440 px laptop is a 720 px CSS viewport.
  for (const [width, height] of [
    [844, 390],
    [720, 450],
  ]) {
    const { context, page } = await sized(browser, width, height, width === 844 ? { isMobile: true, hasTouch: true } : {});
    await page.goto('/');
    const unpaid = page.getByRole('region', { name: /Not Paid Yet/ });
    await expect(unpaid).toBeVisible();
    expect(await overflow(page), `sideways scroll at ${width}x${height}`).toBeLessThanOrEqual(0);
    expect(await domOrder(page)).toEqual(PHONE_ORDER);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const clear = await page.evaluate(() => {
      const last = document.querySelector('.today-unpaid')!.getBoundingClientRect();
      const nav = document.querySelector('.bottomnav');
      const navTop = nav && getComputedStyle(nav).display !== 'none' ? nav.getBoundingClientRect().top : window.innerHeight;
      return { lastBottom: last.bottom, navTop };
    });
    expect(clear.lastBottom, `last section clears the bottom bar at ${width}x${height}`).toBeLessThanOrEqual(clear.navTop);
    await context.close();
  }
});

test('P05-2: Settings explains installing for this device; Install appears only when the browser offers it', async ({ page }) => {
  await signIn(page.request);
  await page.goto('/settings');
  const section = page.getByRole('region', { name: 'Install Veronica' });
  await expect(section).toContainText('Windows or Mac computer (Chrome or Edge)');
  await expect(section.getByRole('button', { name: 'Install Veronica' })).toHaveCount(0);
  await section.getByText('Steps for other devices').click();
  await expect(section).toContainText('iPhone or iPad (Safari)');
  await expect(section).toContainText('Add to Home Screen');
  await expect(section).toContainText('Android phone or tablet (Chrome)');

  // The browser offers installation: the button appears and opens the browser's own dialog, once.
  await page.evaluate(() => {
    const offer = new Event('beforeinstallprompt', { cancelable: true }) as Event & Record<string, unknown>;
    offer.prompt = async () => {
      (window as unknown as Record<string, number>).__prompted = ((window as unknown as Record<string, number>).__prompted ?? 0) + 1;
    };
    offer.userChoice = Promise.resolve({ outcome: 'dismissed' });
    window.dispatchEvent(offer);
  });
  const install = section.getByRole('button', { name: 'Install Veronica' });
  await expect(install).toBeVisible();
  await install.click();
  await expect(install).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as Record<string, number>).__prompted)).toBe(1);
});

test('P05-2: an iPhone sees the Safari steps first; an installed app says so instead', async ({ browser }) => {
  const { context, page } = await sized(browser, 390, 844, { ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
  await page.goto('/settings');
  const section = page.getByRole('region', { name: 'Install Veronica' });
  await expect(section.locator('.install-platform').first()).toHaveText('iPhone or iPad (Safari)');
  expect(await overflow(page)).toBeLessThanOrEqual(0);
  await context.close();

  const installed = await sized(browser, 390, 844);
  await installed.page.addInitScript(() => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query: string) =>
      query === '(display-mode: standalone)' ? ({ ...original(query), matches: true, media: query } as MediaQueryList) : original(query);
  });
  await installed.page.goto('/settings');
  await expect(installed.page.getByRole('region', { name: 'Install Veronica' })).toContainText('Veronica is installed on this device');
  await installed.context.close();
});

/** Waits until the service worker controls the page (it does from the second load). */
async function controlled(page: Page) {
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  // The app registers /sw.js on the load event; wait for it, so a test's own registration is never overridden.
  await page.waitForFunction(() => document.readyState === 'complete');
  // A new worker takes over only once the current one has finished the page's in-flight requests (and
  // their cache writes); the update tests are about an open, settled page, not one still loading.
  await page.waitForLoadState('networkidle');
}

test('P05-4: a real service-worker update shows Reload and never reloads the page by itself', async ({ page }) => {
  await signIn(page.request);
  await controlled(page);
  await expect(page.locator('.update-banner')).toHaveCount(0);
  // A takeover while this page already runs the files the server has (as right after a deployment's
  // first load) is not news: no banner.
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js?update-test=0'));
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('update-test=0'));
  await page.waitForTimeout(1000);
  await expect(page.locator('.update-banner')).toHaveCount(0);

  // Pretend this open page is running an older build: its already-loaded script tag names old files.
  const runOldBuild = () =>
    page.evaluate(() => {
      document.querySelector('script[type="module"][src*="/assets/"]')!.setAttribute('src', '/assets/index-OLDBUILD.js');
    });
  await runOldBuild();
  await page.evaluate(() => {
    (window as unknown as Record<string, string>).__samePage = 'yes';
  });
  // A different script URL is a new service worker for the same scope: it installs, takes over
  // this open page (controllerchange), exactly like a new deployment.
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js?update-test=1'));
  const banner = page.getByRole('status').filter({ hasText: 'A new version of Veronica is ready.' });
  await expect(banner).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1500);
  expect(await page.evaluate(() => (window as unknown as Record<string, string>).__samePage)).toBe('yes');
  await banner.getByRole('button', { name: 'Later' }).click();
  await expect(banner).toHaveCount(0);

  // The next update: Reload loads the new version, and the saved data is all still there.
  await runOldBuild();
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js?update-test=2'));
  await expect(banner).toBeVisible({ timeout: 15_000 });
  await banner.getByRole('button', { name: 'Reload' }).click();
  await page.waitForFunction(() => (window as unknown as Record<string, string>).__samePage === undefined);
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: "Today's Schedule" })).toContainText('Gia Readorder');
  await expect(banner).toHaveCount(0);
  await page.evaluate(() => navigator.serviceWorker.register('/sw.js'));
});

test('P05-4: the cache holds app files only, never business data, before and after signing out', async ({ page }) => {
  await signIn(page.request);
  await controlled(page);
  for (const path of ['/calendar', '/clients', '/settings', '/money']) {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
  }
  const inspect = () =>
    page.evaluate(async () => {
      const names = await caches.keys();
      const urls: string[] = [];
      let page = '';
      for (const name of names) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) {
          urls.push(new URL(request.url).pathname);
          if (new URL(request.url).pathname === '/') page = await (await cache.match(request))!.text();
        }
      }
      return { names, urls, page };
    });
  const before = await inspect();
  expect(before.names).toEqual(['veronica-shell-v3']);
  expect(before.urls.length).toBeGreaterThan(0);
  expect(before.urls.filter((u) => u.startsWith('/api/'))).toEqual([]);
  expect(before.page).not.toContain('Readorder');

  await page.goto('/settings');
  await page.getByRole('button', { name: 'Sign Out' }).click();
  await expect(page.getByRole('textbox', { name: 'Password' })).toBeVisible();
  const after = await inspect();
  expect(after.urls.filter((u) => u.startsWith('/api/'))).toEqual([]);
  expect(after.page).not.toMatch(/Readorder|Unpaid|555-010/);
});

test('P05-4: offline with nothing saved yet shows a friendly page, not the browser error', async () => {
  // Playwright applies offline mode to the service worker's own requests only with this switch,
  // so this test uses its own browser and turns the switch off again afterwards.
  process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS = '1';
  const browser = await chromium.launch();
  try {
    const { context, page } = await sized(browser, 390, 844);
    await controlled(page);
    await page.evaluate(async () => {
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const request of await cache.keys()) await cache.delete(request);
      }
    });
    await context.setOffline(true);
    const response = await page.goto('/clients');
    expect(response?.status()).toBe(503);
    await expect(page.getByRole('heading', { name: "You're offline" })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Try Again' })).toHaveAttribute('href', '/');
    expect(await page.content()).not.toMatch(/Readorder|555-010/);
    await context.setOffline(false);
    await page.getByRole('link', { name: 'Try Again' }).click();
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await context.close();
  } finally {
    await browser.close();
    delete process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS;
  }
});

test('P05-3: long names and addresses wrap on a 320 px phone; primary buttons stay fully on screen', async ({ browser }) => {
  const { context, page } = await sized(browser, 320, 720);
  const longName = 'Maximiliana Wolfeschlegelsteinhausen-Bergerdorff Readorder';
  const longAddress = '12345 Extraordinarily Long Placeholder Boulevard Northwest, Apartment 1234B, Springfield';
  // A layout check: other spec files share this database, so the time may already be taken (intentional overlap).
  const res = await page.request.post('/api/appointments', {
    data: { clientName: longName, date: day(0), time: '07:00', phone: '555-010-0191', address: longAddress, allowConflict: true, requestId: crypto.randomUUID() },
  });
  expect(res.status()).toBe(201);
  const { appointment } = await res.json();
  const offscreen = () =>
    page.evaluate(() =>
      Array.from(document.querySelectorAll('main .btn, main a.btn, main button'))
        .filter((el) => (el as HTMLElement).offsetParent !== null)
        .map((el) => ({ text: (el.textContent ?? '').trim(), r: el.getBoundingClientRect() }))
        .filter(({ r }) => r.width > 0 && (r.left < -1 || r.right > document.documentElement.clientWidth + 1))
        .map(({ text }) => text),
    );
  for (const path of ['/', `/appointments/${appointment.id}`, `/clients/${appointment.client.id}`]) {
    await page.goto(path);
    await expect(page.getByText(longName).first()).toBeVisible();
    expect(await overflow(page), `sideways scroll on ${path}`).toBeLessThanOrEqual(0);
    expect(await offscreen(), `buttons cut off on ${path}`).toEqual([]);
  }
  await context.close();
});
