/**
 * `npm start` (scripts/start.ts) must run production mode on Windows, Linux
 * and macOS alike, and keep the production safety checks.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanupServerProcesses, freePort, PROCESS_TIMEOUT, repo, runServer, START_SCRIPT } from './server-process';

afterEach(cleanupServerProcesses);

describe('package scripts', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8')) as { scripts: Record<string, string> };

  it('npm start runs the cross-platform production launcher', () => {
    expect(pkg.scripts.start).toBe('node dist/server/scripts/start.js');
  });

  it('no script uses Linux-only inline environment variables (they fail on Windows)', () => {
    for (const [name, command] of Object.entries(pkg.scripts)) {
      expect(command, `script "${name}"`).not.toMatch(/(^|&&|;|\|\|)\s*[A-Za-z_][A-Za-z0-9_]*=\S/);
    }
  });
});

describe('production launcher', () => {
  it(
    'runs production mode with the password required',
    async () => {
      const port = await freePort();
      const server = runServer(START_SCRIPT, {
        PORT: String(port),
        DATABASE_PATH: './prod.db',
        APP_PASSWORD: 'startup-test-password',
        LISTEN_HOST: '127.0.0.1',
      });
      await server.waitFor('Veronica is running');
      const session = await fetch(`http://127.0.0.1:${port}/api/session`).then((r) => r.json());
      expect(session).toEqual({ authRequired: true, authenticated: false });
      expect((await fetch(`http://127.0.0.1:${port}/api/clients`)).status).toBe(401);
      expect(server.output()).not.toContain('startup-test-password');
    },
    PROCESS_TIMEOUT,
  );

  it.each([
    ['APP_PASSWORD is missing', { DATABASE_PATH: './prod.db' }, 'APP_PASSWORD is not set'],
    ['APP_PASSWORD is too short', { DATABASE_PATH: './prod.db', APP_PASSWORD: 'short' }, 'APP_PASSWORD is too short'],
    ['DATABASE_PATH is missing', { APP_PASSWORD: 'startup-test-password' }, 'DATABASE_PATH is not set'],
  ])(
    'refuses to start when %s',
    async (_label, env, message) => {
      const server = runServer(START_SCRIPT, { ...env, PORT: String(await freePort()), LISTEN_HOST: '127.0.0.1' });
      expect(await server.exited).toBe(1);
      expect(server.output()).toContain(message);
      expect(server.output()).not.toContain('Veronica is running');
    },
    PROCESS_TIMEOUT,
  );
});
