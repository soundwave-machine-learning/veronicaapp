/**
 * v1.1 Sprint-08 (I08-2): an accessibility sweep of the real screens, in Playwright (no extra tools).
 * On every main screen at 1440 and 390 px it checks: accessible names, visible keyboard focus, touch
 * target size, text contrast and no sideways scrolling. Plus a keyboard-only booking. This is evidence for
 * the checks listed, not a claim of formal WCAG conformance. Fictional data only.
 */
import crypto from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { E2E_PASSWORD } from '../playwright.config';

test.describe.configure({ mode: 'serial' });

const BASE = 'http://localhost:3203';
const DAY = '2026-02-10'; // a Tuesday no other file uses

let clientId = 0;
let appointmentId = 0;

async function session(browser: Browser, width: number) {
  const context = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 900 }, baseURL: BASE, isMobile: width < 600, hasTouch: width < 600 });
  const page = await context.newPage();
  expect((await page.request.post('/api/login', { data: { password: E2E_PASSWORD } })).status()).toBe(200);
  return { context, page };
}

type Issue = { check: string; what: string; detail: string };

/** Static checks on what is on screen now: names, target size, contrast. */
function auditScreen(page: Page): Promise<Issue[]> {
  return page.evaluate(() => {
    const issues: { check: string; what: string; detail: string }[] = [];
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0;
    };
    const describe = (el: Element) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''} "${(el.textContent ?? '').trim().slice(0, 40)}"`;
    const nameOf = (el: Element): string => {
      const aria = el.getAttribute('aria-label');
      if (aria?.trim()) return aria.trim();
      const by = el.getAttribute('aria-labelledby');
      if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
      const labels = (el as HTMLInputElement).labels;
      if (labels?.length) return Array.from(labels).map((l) => l.textContent ?? '').join(' ').trim();
      const text = (el.textContent ?? '').trim();
      if (text) return text;
      const img = el.querySelector('img[alt]');
      if (img?.getAttribute('alt')?.trim()) return img.getAttribute('alt')!.trim();
      return el.getAttribute('title')?.trim() ?? '';
    };

    const controls = document.querySelectorAll('button, a[href], input:not([type=hidden]), select, textarea, [role=button], [role=checkbox], [role=combobox]');
    for (const el of Array.from(controls)) {
      if (!visible(el) || el.closest('[aria-hidden="true"]')) continue;
      if (!nameOf(el)) issues.push({ check: 'name', what: describe(el), detail: 'no accessible name' });

      // Touch targets: 44 x 44 CSS px. Inline links inside a sentence are excepted (WCAG 2.5.8 inline
      // exception); a checkbox or radio is measured with the label that wraps it.
      const style = getComputedStyle(el);
      if (el.tagName === 'A' && style.display === 'inline') continue;
      const target = (el.tagName === 'INPUT' && ['checkbox', 'radio'].includes((el as HTMLInputElement).type) && el.closest('label')) || el;
      const r = target.getBoundingClientRect();
      if (r.height < 43.5 || r.width < 43.5) issues.push({ check: 'target', what: describe(el), detail: `${Math.round(r.width)}x${Math.round(r.height)}` });
    }

    // Contrast of every visible text node against the first solid background behind it.
    const parse = (c: string) => {
      const m = c.match(/rgba?\(([^)]+)\)/);
      if (!m) return null;
      const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return { r, g, b, a };
    };
    const lum = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const f = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const background = (el: Element | null) => {
      for (let node = el; node; node = node.parentElement) {
        const bg = parse(getComputedStyle(node).backgroundColor);
        if (bg && bg.a >= 0.99) return bg;
      }
      return { r: 255, g: 255, b: 255, a: 1 };
    };
    const seen = new Set<Element>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el || seen.has(el) || !(node.textContent ?? '').trim() || !visible(el) || el.closest('[aria-hidden="true"], svg')) continue;
      seen.add(el);
      const s = getComputedStyle(el);
      const fg = parse(s.color);
      if (!fg) continue;
      const bg = background(el);
      const blended = { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a) };
      const [hi, lo] = [lum(blended), lum(bg)].sort((a, b) => b - a);
      const ratio = (hi + 0.05) / (lo + 0.05);
      const size = parseFloat(s.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
      const disabled = el.closest('button:disabled, [aria-disabled="true"]');
      if (!disabled && ratio < (large ? 3 : 4.5)) issues.push({ check: 'contrast', what: describe(el), detail: `${ratio.toFixed(2)}:1 at ${size}px` });
    }
    if (document.documentElement.scrollWidth - document.documentElement.clientWidth > 0) {
      issues.push({ check: 'overflow', what: 'page', detail: `${document.documentElement.scrollWidth - document.documentElement.clientWidth}px sideways` });
    }
    return issues;
  });
}

/** Tab through the screen; every element that takes focus must show it (outline, ring or focus-within). */
async function auditFocus(page: Page, maxTabs = 60): Promise<Issue[]> {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const issues: Issue[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press('Tab');
    const state = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const shows = (node: Element | null) => {
        if (!node) return false;
        const s = getComputedStyle(node);
        return (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2) || (s.boxShadow !== 'none' && s.boxShadow !== '');
      };
      const visibleFocus = shows(el) || shows(el.parentElement) || shows(el.parentElement?.parentElement ?? null);
      const key = `${el.tagName}|${el.id}|${el.getAttribute('href') ?? ''}|${(el.textContent ?? '').trim().slice(0, 30)}|${el.getAttribute('name') ?? ''}`;
      return { key, visibleFocus, label: `${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}"` };
    });
    if (!state) continue;
    if (seen.has(state.key)) break; // wrapped around
    seen.add(state.key);
    if (!state.visibleFocus) issues.push({ check: 'focus', what: state.label, detail: 'no visible focus indicator' });
  }
  return issues;
}

test.beforeAll(async ({ browser }) => {
  const { context, page } = await session(browser, 1440);
  const client = await page.request.post('/api/clients', { data: { name: 'Ada Accessibility', phone: '555-010-0155', address: '5 Readable Road, Springfield', defaultPrice: '110' } });
  clientId = (await client.json()).id;
  const booked = await page.request.post('/api/appointments', {
    data: { clientId, clientName: 'Ada Accessibility', date: DAY, time: '10:00', price: '110', allowConflict: true, requestId: crypto.randomUUID() },
  });
  appointmentId = (await booked.json()).appointment.id;
  await context.close();
});

const screens = () => [
  ['Today', '/'],
  ['Calendar week', `/calendar?view=week&date=${DAY}`],
  ['Clients', '/clients'],
  ['Client profile', `/clients/${clientId}`],
  ['Cleaning', `/appointments/${appointmentId}`],
  ['Money', '/money'],
  ['Settings', '/settings'],
  ['Offline schedule page', '/offline'],
];

for (const width of [1440, 390]) {
  test(`I08-2: names, focus, targets, contrast and no sideways scroll on every screen at ${width} px`, async ({ browser }) => {
    test.setTimeout(120_000);
    const { context, page } = await session(browser, width);
    const found: Record<string, Issue[]> = {};
    for (const [name, url] of screens()) {
      await page.goto(url);
      await page.locator('main h1').first().waitFor();
      await page.waitForLoadState('networkidle');
      found[name] = [...(await auditScreen(page)), ...(await auditFocus(page))];
    }
    // The Add Cleaning dialog, opened from Today.
    await page.goto('/');
    await page.getByRole('button', { name: 'Add Cleaning', exact: true }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Add Cleaning' });
    await dialog.getByRole('button', { name: /More options/ }).click();
    found['Add Cleaning dialog'] = [...(await auditScreen(page)), ...(await auditFocus(page, 40))];
    await page.keyboard.press('Escape');

    const report = Object.entries(found).flatMap(([screen, issues]) => issues.map((i) => `${screen} | ${i.check} | ${i.what} | ${i.detail}`));
    test.info().attachments.push({ name: `a11y-${width}.txt`, contentType: 'text/plain', body: Buffer.from(report.join('\n') || 'no issues') });
    console.log(`[a11y ${width}px] ${report.length} issue(s)${report.length ? `\n${report.join('\n')}` : ''}`);
    expect(report).toEqual([]);
    await context.close();
  });
}

test('I08-2: a cleaning can be booked with the keyboard alone, and the result is announced', async ({ browser }) => {
  const { context, page } = await session(browser, 1440);
  await page.goto('/');
  await page.locator('main h1').first().waitFor();
  // Tab to the big Add Cleaning button (no mouse anywhere in this test).
  let found = false;
  for (let i = 0; i < 30 && !found; i++) {
    await page.keyboard.press('Tab');
    found = await page.evaluate(() => (document.activeElement?.textContent ?? '').trim() === 'Add Cleaning');
  }
  expect(found).toBe(true);
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Add Cleaning' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Client' })).toBeFocused();
  await page.keyboard.type('Kit Keyboardonly');
  await page.keyboard.press('Tab');
  await expect(dialog.getByLabel('Date')).toBeFocused();
  await dialog.getByLabel('Date').pressSequentially('02172026'); // typed as a person would, mm dd yyyy
  await expect(dialog.getByLabel('Date')).toHaveValue('2026-02-17');
  // Tab passes the Today and Tomorrow shortcut chips, then reaches Time.
  const passed: string[] = [];
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    if (await dialog.getByLabel('Time').evaluate((el) => el === document.activeElement)) break;
    passed.push(await page.evaluate(() => { const el = document.activeElement as HTMLElement; return `${el.tagName} ${el.getAttribute('type') ?? ''} ${el.getAttribute('aria-label') ?? ''} ${(el.textContent ?? '').trim()}`; }));
  }
  // Chromium's own date field may take one Tab between its month/day/year parts; that is the browser's.
  expect(passed.filter((p) => !p.startsWith('INPUT date'))).toEqual(['BUTTON button  Today', 'BUTTON button  Tomorrow']);
  await expect(dialog.getByLabel('Time')).toBeFocused();
  await page.keyboard.type('7:30 P');
  await expect(dialog.getByLabel('Time')).toHaveValue('19:30');
  // Tab on to the save button and press it.
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press('Tab');
    if (await page.evaluate(() => (document.activeElement?.textContent ?? '').trim() === 'Add to Schedule')) break;
  }
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('status')).toContainText('Kit Keyboardonly');
  const saved = (await (await page.request.get('/api/appointments?from=2026-02-17&to=2026-02-17')).json()).filter((a: { client: { name: string } }) => a.client.name === 'Kit Keyboardonly');
  expect(saved).toHaveLength(1);
  expect(saved[0].time).toBe('19:30');

  // An error is announced too: saving with no client name.
  await page.keyboard.press('Tab');
  await page.goto('/');
  await page.getByRole('button', { name: 'Add Cleaning', exact: true }).first().focus();
  await page.keyboard.press('Enter');
  await dialog.getByRole('button', { name: 'Add to Schedule' }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('alert').first()).toBeVisible();
  await context.close();
});

test('I08-2: the audit itself catches planted defects (so a clean result means something)', async ({ browser }) => {
  const { context, page } = await session(browser, 1440);
  await page.goto('/settings');
  await page.locator('main h1').first().waitFor();
  // The app's CSP refuses inline style attributes and <style> elements, so the defects are planted
  // through the CSSOM (which the CSP allows), the same way a script on the page would.
  await page.evaluate(() => {
    const add = (tag: string, id: string, text: string, styles: Record<string, string>) => {
      const el = document.createElement(tag);
      el.id = id;
      el.textContent = text;
      for (const [k, v] of Object.entries(styles)) el.style.setProperty(k, v, 'important');
      document.querySelector('main')!.prepend(el);
    };
    add('button', 'planted-unnamed', '', { width: '60px', height: '60px' });
    add('button', 'planted-small', 'x', { width: '20px', height: '20px', 'min-height': '0', 'min-width': '0', padding: '0' });
    add('p', 'planted-faint', 'Faint text', { color: '#cccccc', background: '#ffffff' });
    add('button', 'planted-nofocus', 'No ring', { outline: 'none', 'box-shadow': 'none', width: '60px', height: '60px' });
    add('div', 'planted-wide', '', { width: '3000px', height: '1px' });
  });
  const issues = [...(await auditScreen(page)), ...(await auditFocus(page, 80))];
  const has = (check: string, text: string) => issues.some((i) => i.check === check && (i.what + i.detail).includes(text));
  expect(has('name', 'planted-unnamed')).toBe(true);
  expect(has('target', 'planted-small')).toBe(true);
  expect(has('contrast', 'planted-faint')).toBe(true);
  expect(has('focus', 'No ring')).toBe(true);
  expect(has('overflow', 'sideways')).toBe(true);
  await context.close();
});
