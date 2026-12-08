/**
 * A short-lived production server on its own fresh database, for e2e files whose checks need a database
 * nobody else writes to (exact counts, no zone chosen, repeat series that reach today). Runs the same
 * built entry file as playwright.config.ts, from a temporary folder (so no .env is read), on loopback.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { E2E_PASSWORD } from '../playwright.config';

export interface OwnServer {
  base: string;
  stop: () => Promise<void>;
}

export async function startOwnServer(port: number, env: Record<string, string> = {}): Promise<OwnServer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'veronica-e2e-'));
  const base = `http://localhost:${port}`;
  const child: ChildProcess = spawn(process.execPath, [path.resolve('dist/server/server/index.js')], {
    cwd: dir,
    env: {
      ...process.env,
      PORT: String(port),
      LISTEN_HOST: '127.0.0.1',
      NODE_ENV: 'production',
      APP_PASSWORD: E2E_PASSWORD,
      DATABASE_PATH: path.join(dir, 'own.db'),
      TZ: process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...env,
    },
    stdio: 'ignore',
  });
  const stop = async () => {
    child.kill();
    await new Promise((r) => setTimeout(r, 300));
    fs.rmSync(dir, { recursive: true, force: true });
  };
  for (let i = 0; i < 60; i++) {
    if (await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false)) return { base, stop };
    await new Promise((r) => setTimeout(r, 250));
  }
  await stop();
  throw new Error(`the e2e server on port ${port} did not start`);
}
