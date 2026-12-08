/**
 * Helpers for tests that start the real server as its own process.
 *
 * Each server runs in a brand-new temporary folder, so the developer's own
 * .env and databases are never read or touched. Call cleanupServerProcesses()
 * in afterEach.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const repo = fileURLToPath(new URL('../..', import.meta.url));
export const SERVER_SCRIPT = path.join(repo, 'server', 'index.ts');
export const START_SCRIPT = path.join(repo, 'scripts', 'start.ts');
export const PROCESS_TIMEOUT = 30_000;

const tsxLoader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const children: ChildProcess[] = [];
const folders: string[] = [];
const blockers: net.Server[] = [];

export async function cleanupServerProcesses(): Promise<void> {
  for (const child of children.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    // Wait for the exit: Windows keeps the folder locked while the process is alive.
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await exited;
  }
  for (const server of blockers.splice(0)) await new Promise((resolve) => server.close(resolve));
  for (const folder of folders.splice(0)) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

export async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Occupy a port on 127.0.0.1 (closed again by cleanupServerProcesses). */
export async function occupyPort(): Promise<number> {
  const server = net.createServer();
  blockers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as net.AddressInfo).port;
}

/** Environment without any Veronica settings from the developer's shell. */
function cleanEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of ['NODE_ENV', 'APP_PASSWORD', 'DATABASE_PATH', 'PORT', 'LISTEN_HOST', 'SESSION_SECRET', 'STATIC_DIR']) {
    delete env[key];
  }
  return { ...env, ...extra };
}

export interface ServerRun {
  output: () => string;
  /** Resolves with the output once `text` appears; rejects if the process exits first. */
  waitFor: (text: string) => Promise<string>;
  exited: Promise<number | null>;
}

/** Run a TypeScript entry point (server/index.ts or scripts/start.ts) with tsx. */
export function runServer(script: string, env: Record<string, string>): ServerRun {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'veronica-process-'));
  folders.push(cwd);
  const child = spawn(process.execPath, ['--import', tsxLoader, script], { cwd, env: cleanEnv(env) });
  children.push(child);
  let output = '';
  const listeners = new Set<() => void>();
  const onData = (chunk: Buffer) => {
    output += chunk.toString();
    for (const listener of listeners) listener();
  };
  child.stdout!.on('data', onData);
  child.stderr!.on('data', onData);
  const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
  return {
    output: () => output,
    exited,
    waitFor: (text) =>
      new Promise((resolve, reject) => {
        const check = () => {
          if (!output.includes(text)) return;
          listeners.delete(check);
          resolve(output);
        };
        listeners.add(check);
        check();
        exited.then((code) => reject(new Error(`server exited (code ${code}) before "${text}". Output:\n${output}`)));
      }),
  };
}

/** Try a TCP connection; true when something accepted it. */
export function canConnect(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (result: boolean) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(5000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** A non-loopback IPv4 address of this computer (its Wi-Fi/LAN address), if it has one. */
export function nonLoopbackIPv4(): string | undefined {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === 'IPv4' && !address.internal && !address.address.startsWith('169.254.')) return address.address;
    }
  }
  return undefined;
}
