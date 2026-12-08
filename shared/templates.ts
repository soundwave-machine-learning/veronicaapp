/** Prepared text messages. */
import { formatDateFriendly, formatTime } from './dates.js';

/** Placeholder until the owner enters their own business name in Settings. */
export const DEFAULT_BUSINESS_NAME = 'My Cleaning Business';

export const DEFAULT_REMINDER_TEMPLATE =
  'Hi {client}, this is a reminder that your cleaning with {business} is scheduled for {date} at {time}. Thank you!';

export const DEFAULT_ON_MY_WAY_TEMPLATE = "Hi {client}, I'm on my way for your cleaning. See you soon!";

export const TEMPLATE_VARIABLES = ['{client}', '{date}', '{time}', '{business}'] as const;

export interface TemplateValues {
  client: string;
  date: string;
  time: string;
  business: string;
}

/**
 * Replace {client}, {date}, {time} and {business}. Matching ignores case and
 * spaces inside the braces ("{ Client }" works too). Unknown placeholders are
 * left untouched so the user can see them.
 */
export function fillTemplate(template: string, values: TemplateValues): string {
  return template.replace(/\{\s*(client|date|time|business)\s*\}/gi, (_match, key: string) => {
    return values[key.toLowerCase() as keyof TemplateValues] ?? '';
  });
}

/** Build values for an appointment. Uses the client's first name for a friendly tone. */
export function appointmentTemplateValues(input: {
  clientName: string;
  date: string;
  time: string;
  businessName: string;
}): TemplateValues {
  return {
    client: firstName(input.clientName),
    date: formatDateFriendly(input.date),
    time: formatTime(input.time),
    business: input.businessName.trim() || 'us',
  };
}

export function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? '';
}

/** Characters the basic text-message alphabet (GSM 03.38) can send without switching to Unicode. */
const GSM_BASIC = new Set(
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà",
);
const GSM_EXTENDED = new Set(['^', '{', '}', String.fromCharCode(92), '[', '~', ']', '|', '€']);

/**
 * Rough size of a text message: how many characters, and how many separate texts a phone may split it into
 * (160 characters per text, or 70 when the message has emoji or other characters outside the basic alphabet;
 * longer messages use 153 or 67 per part). For the owner's information only; the phone does the real sending.
 */
export function messageSize(text: string): { characters: number; parts: number; unicode: boolean } {
  const chars = Array.from(text);
  const unicode = chars.some((c) => !GSM_BASIC.has(c) && !GSM_EXTENDED.has(c));
  const units = unicode
    ? chars.reduce((n, c) => n + (c.codePointAt(0)! > 0xffff ? 2 : 1), 0)
    : chars.reduce((n, c) => n + (GSM_EXTENDED.has(c) ? 2 : 1), 0);
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  const parts = units === 0 ? 0 : units <= single ? 1 : Math.ceil(units / multi);
  return { characters: chars.length, parts, unicode };
}
