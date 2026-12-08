/**
 * Development servers listen on 127.0.0.1 only, so other devices on the same
 * network cannot reach them (without relying on a firewall rule). Production
 * keeps listening on every interface, as Render and Docker require.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { describeHost, listenHost } from '../../server/network';
import {
  canConnect,
  cleanupServerProcesses,
  freePort,
  nonLoopbackIPv4,
  occupyPort,
  PROCESS_TIMEOUT,
  runServer,
  SERVER_SCRIPT,
} from './server-process';

afterEach(cleanupServerProcesses);

describe('listen address', () => {
  it('uses 127.0.0.1 outside production', () => {
    expect(listenHost({})).toBe('127.0.0.1');
    expect(listenHost({ NODE_ENV: 'development' })).toBe('127.0.0.1');
    expect(listenHost({ NODE_ENV: 'test' })).toBe('127.0.0.1');
  });

  it('keeps the normal all-interfaces default in production (Render, Docker)', () => {
    expect(listenHost({ NODE_ENV: 'production' })).toBeUndefined();
  });

  it('can be overridden on purpose with LISTEN_HOST', () => {
    expect(listenHost({ LISTEN_HOST: '0.0.0.0' })).toBe('0.0.0.0');
    expect(listenHost({ NODE_ENV: 'production', LISTEN_HOST: ' 127.0.0.1 ' })).toBe('127.0.0.1');
    expect(listenHost({ LISTEN_HOST: '   ' })).toBe('127.0.0.1');
  });

  it('describes the address in plain words', () => {
    expect(describeHost(undefined)).toBe('all network interfaces');
    expect(describeHost('0.0.0.0')).toBe('all network interfaces');
    expect(describeHost('127.0.0.1')).toBe('127.0.0.1, this computer only');
  });
});

describe('development server process', () => {
  it(
    'listens on 127.0.0.1 only',
    async () => {
      const port = await freePort();
      const server = runServer(SERVER_SCRIPT, { PORT: String(port), DATABASE_PATH: './dev.db' });
      const output = await server.waitFor('Veronica is running');
      expect(output).toContain(`Veronica is running on port ${port} (127.0.0.1, this computer only)`);
      expect(await canConnect('127.0.0.1', port)).toBe(true);
      // Neither the IPv6 loopback nor the computer's network address is listened on.
      expect(await canConnect('::1', port)).toBe(false);
      const lan = nonLoopbackIPv4();
      if (lan) expect(await canConnect(lan, port)).toBe(false);
    },
    PROCESS_TIMEOUT,
  );

  it(
    'stops with a plain message when the port is already in use',
    async () => {
      const port = await occupyPort();
      const server = runServer(SERVER_SCRIPT, { PORT: String(port), DATABASE_PATH: './dev.db' });
      expect(await server.exited).toBe(1);
      expect(server.output()).toContain(`port ${port} is already in use`);
      expect(server.output()).not.toContain('Veronica is running');
    },
    PROCESS_TIMEOUT,
  );
});
