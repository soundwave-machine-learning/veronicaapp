import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectPlatform } from '../../src/pwa/install';

const root = join(__dirname, '..', '..');
const publicFile = (src: string) => join(root, 'public', src.replace(/^\//, ''));

/** Width and height from a PNG file's IHDR header (bytes 16–23), so declared sizes are checked against the file. */
function pngSize(file: string) {
  const bytes = readFileSync(file);
  expect(bytes.subarray(0, 8).toString('hex'), `${file} is a PNG`).toBe('89504e470d0a1a0a');
  expect(bytes.subarray(12, 16).toString('ascii')).toBe('IHDR');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe('install manifest (P05-1)', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'public', 'manifest.webmanifest'), 'utf8'));

  it('keeps the app identity installed copies already have, and the brand', () => {
    // Browsers derived the id from start_url before it was explicit; it must stay "/" so installs are not duplicated.
    expect(manifest.id).toBe('/');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.name).toBe('Veronica');
    expect(manifest.short_name).toBe('Veronica');
    expect(manifest.display).toBe('standalone');
    expect(manifest.lang).toBe('en');
    expect(manifest.dir).toBe('ltr');
    expect(manifest.theme_color).toBe('#1f5f5b');
    expect(manifest.background_color).toBe('#faf7f2');
  });

  it('every icon exists, and each PNG really has the size it declares', () => {
    for (const icon of manifest.icons) {
      const file = publicFile(icon.src);
      expect(existsSync(file), icon.src).toBe(true);
      if (icon.type === 'image/png') {
        const [w, h] = icon.sizes.split('x').map(Number);
        expect(pngSize(file), icon.src).toEqual({ width: w, height: h });
      }
    }
    const sizes = manifest.icons.filter((i: { type: string }) => i.type === 'image/png').map((i: { sizes: string }) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(['192x192', '512x512']));
  });

  it('has a maskable icon for Android and an Apple touch icon for iPhone', () => {
    const maskable = manifest.icons.find((i: { purpose?: string }) => i.purpose === 'maskable');
    expect(maskable).toBeTruthy();
    expect(pngSize(publicFile(maskable.src)).width).toBeGreaterThanOrEqual(512);
    const html = readFileSync(join(root, 'index.html'), 'utf8');
    expect(html).toContain('<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png" />');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    const apple = pngSize(publicFile('/icons/apple-touch-icon.png'));
    expect(apple.width).toBe(apple.height);
    expect(apple.width).toBeGreaterThanOrEqual(180);
  });
});

describe('service worker rules (P05-4)', () => {
  const sw = readFileSync(join(root, 'public', 'sw.js'), 'utf8');

  it('never caches business data and uses a new cache name so the old one is removed', () => {
    expect(sw).toContain("url.pathname.startsWith('/api/')) return;");
    expect(sw).toContain("const CACHE = 'veronica-shell-v3';");
    expect(sw).toMatch(/keys\.filter\(\(key\) => key !== CACHE\)/);
  });

  it('the offline page is self-contained and holds no business data', () => {
    const page = sw.slice(sw.indexOf('const OFFLINE_PAGE'), sw.indexOf('function offlinePage'));
    expect(page).toContain("You're offline");
    expect(page).not.toMatch(/<script|src=|\/api\//);
  });
});

describe('install steps choose the right device (P05-2)', () => {
  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1', 5, 'ios'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 5, 'ios'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0 Safari/537.36', 0, 'desktop'],
    ['Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36', 5, 'android'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36 Edg/131.0', 0, 'desktop'],
  ])('%s → %s', (ua, touch, expected) => {
    expect(detectPlatform(ua, touch as number)).toBe(expected);
  });
});
