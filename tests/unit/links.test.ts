import { describe, expect, it } from 'vitest';
import { detectPlatform, mapsHref, smsHref, telHref } from '../../shared/links';

describe('phone and map links', () => {
  it('builds tel: links', () => {
    expect(telHref('(555) 123-4567')).toBe('tel:+15551234567');
    expect(telHref('+442079460958')).toBe('tel:+442079460958');
    expect(telHref(null)).toBeNull();
    expect(telHref('')).toBeNull();
  });

  it('builds sms: links with an encoded message for each platform', () => {
    const body = "Hi Maria, I'm on my way & see you soon!";
    expect(smsHref('(555) 123-4567', body, 'other')).toBe(
      `sms:+15551234567?body=${encodeURIComponent(body)}`,
    );
    expect(smsHref('(555) 123-4567', body, 'ios')).toBe(`sms:+15551234567&body=${encodeURIComponent(body)}`);
    expect(smsHref(null, body, 'ios')).toBeNull();
  });

  it('builds directions links with encoded addresses', () => {
    expect(mapsHref('123 Main Street, Springfield #2', 'other')).toBe(
      'https://www.google.com/maps/dir/?api=1&destination=123%20Main%20Street%2C%20Springfield%20%232',
    );
    expect(mapsHref('123 Main Street', 'ios')).toBe('https://maps.apple.com/?daddr=123%20Main%20Street');
    expect(mapsHref('   ', 'ios')).toBeNull();
  });

  it('detects iPhones and iPads', () => {
    expect(detectPlatform('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('ios');
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5)).toBe('ios');
    expect(detectPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0)).toBe('other');
    expect(detectPlatform('Mozilla/5.0 (Linux; Android 14)')).toBe('other');
  });
});

describe('text links keep every character (Sprint-04 SC04-4)', () => {
  it('encodes Unicode, emoji and punctuation once, on iPhone and Android', async () => {
    const { smsHref } = await import('../../shared/links');
    const body = "Hi Zoë & José — see you at 9:00 AM? 50% off #1 😊 'quote' \"double\" + new\nline";
    for (const platform of ['ios', 'other'] as const) {
      const href = smsHref('555-010-0140', body, platform)!;
      const marker = platform === 'ios' ? '&body=' : '?body=';
      expect(href.startsWith(`sms:+15550100140${marker}`)).toBe(true);
      const encoded = href.slice(href.indexOf(marker) + marker.length);
      expect(encoded).not.toMatch(/[ &#?\n"]/); // nothing raw that a phone could misread
      expect(decodeURIComponent(encoded)).toBe(body); // and nothing double-encoded
    }
  });

  it('no phone number means no text link at all', async () => {
    const { smsHref, telHref } = await import('../../shared/links');
    expect(smsHref('', 'Hi', 'ios')).toBeNull();
    expect(smsHref('no digits', 'Hi', 'other')).toBeNull();
    expect(telHref(null)).toBeNull();
  });
});
