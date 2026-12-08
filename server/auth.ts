/**
 * Simple password protection.
 *
 * When APP_PASSWORD is set, the whole app asks for that one password and
 * then remembers the device with a signed cookie for a year. There are no
 * user accounts on purpose: one business, one password.
 *
 * Cookies are signed with a key made from a random secret (SESSION_SECRET,
 * or one generated and kept in the database) plus the password, so changing
 * APP_PASSWORD or SESSION_SECRET signs every device out, and a cookie can
 * never be used to guess the password.
 */
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const COOKIE_NAME = 'veronica_session';
const MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

export interface AuthConfig {
  password: string | null;
  secret: string;
  secureCookies: boolean;
}

/** `storedSecret` is the random secret kept in the database (see getSessionSecret). */
export function authConfigFromEnv(env: NodeJS.ProcessEnv, storedSecret: string): AuthConfig {
  const password = env.APP_PASSWORD?.trim() || null;
  const secret = env.SESSION_SECRET?.trim() || storedSecret;
  return { password, secret, secureCookies: env.NODE_ENV === 'production' };
}

function sign(value: string, config: AuthConfig): string {
  const key = crypto.createHash('sha256').update(`${config.secret}\u0000${config.password ?? ''}`).digest();
  return crypto.createHmac('sha256', key).update(value).digest('base64url');
}

/**
 * Fingerprint of who this server is for offline use (Sprint-07): derived from the same password-based key
 * as the session cookie, so it changes whenever APP_PASSWORD or SESSION_SECRET changes. A device keeps it
 * with its offline schedule and queued changes, and sends nothing queued under a different fingerprint.
 * It reveals nothing about the password and cannot be used as a session.
 */
export function offlineIdentity(config: AuthConfig): string {
  return sign('veronica-offline-identity-v1', config).slice(0, 22);
}

function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function createToken(config: AuthConfig, nowMs = Date.now()): string {
  const payload = `v1.${nowMs + MAX_AGE_MS}`;
  return `${payload}.${sign(payload, config)}`;
}

export function verifyToken(config: AuthConfig, token: string | undefined, nowMs = Date.now()): boolean {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return false;
  const payload = `${parts[0]}.${parts[1]}`;
  if (!safeEqual(parts[2], sign(payload, config))) return false;
  const expires = Number(parts[1]);
  return Number.isFinite(expires) && expires > nowMs;
}

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

export function isAuthenticated(config: AuthConfig, req: Request): boolean {
  if (!config.password) return true;
  return verifyToken(config, readCookie(req, COOKIE_NAME));
}

export function requireAuth(config: AuthConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (isAuthenticated(config, req)) return next();
    res.status(401).json({ error: 'Please sign in.', code: 'unauthorized' });
  };
}

const failures = new Map<string, { count: number; first: number }>();

/** Forget old failed attempts so the list can't grow forever. */
function pruneFailures(nowMs: number) {
  if (failures.size < 1000) return;
  for (const [key, record] of failures) {
    if (nowMs - record.first >= FAILURE_WINDOW_MS) failures.delete(key);
  }
  if (failures.size >= 5000) failures.clear();
}

export function loginHandler(config: AuthConfig) {
  return (req: Request, res: Response) => {
    if (!config.password) {
      res.json({ authenticated: true });
      return;
    }
    const key = req.ip ?? 'unknown';
    const record = failures.get(key);
    const nowMs = Date.now();
    pruneFailures(nowMs);
    if (record && nowMs - record.first < FAILURE_WINDOW_MS && record.count >= MAX_FAILURES) {
      res.status(429).json({ error: 'Too many tries. Please wait 15 minutes and try again.' });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!password || !safeEqual(password, config.password)) {
      const fresh = !record || nowMs - record.first >= FAILURE_WINDOW_MS;
      failures.set(key, fresh ? { count: 1, first: nowMs } : { count: record.count + 1, first: record.first });
      res.status(401).json({ error: 'That password is not right. Please try again.', field: 'password' });
      return;
    }
    failures.delete(key);
    res.cookie(COOKIE_NAME, createToken(config), {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.secureCookies,
      maxAge: MAX_AGE_MS,
      path: '/',
    });
    res.json({ authenticated: true });
  };
}

export function logoutHandler(config: AuthConfig) {
  return (_req: Request, res: Response) => {
    res.clearCookie(COOKIE_NAME, { httpOnly: true, sameSite: 'lax', secure: config.secureCookies, path: '/' });
    res.json({ authenticated: false });
  };
}
