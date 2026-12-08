/**
 * Which network address the server listens on.
 *
 * - Development (NODE_ENV is not "production"): 127.0.0.1 only, so other
 *   computers and phones on the same Wi-Fi cannot reach the development
 *   server. This does not depend on any firewall setting.
 * - Production: every network interface (Node's default). Hosts such as
 *   Render and Docker need this to send visitors to the app.
 * - LISTEN_HOST overrides both. For example LISTEN_HOST=0.0.0.0 lets a phone
 *   on the same Wi-Fi open a development server (trusted networks only).
 *
 * Returns undefined for "every interface" so Node keeps its normal default.
 */
export function listenHost(env: NodeJS.ProcessEnv): string | undefined {
  const override = env.LISTEN_HOST?.trim();
  if (override) return override;
  return env.NODE_ENV === 'production' ? undefined : '127.0.0.1';
}

/** A short, plain description of where the server can be reached from. */
export function describeHost(host: string | undefined): string {
  if (host === undefined || host === '0.0.0.0' || host === '::') return 'all network interfaces';
  if (host === '127.0.0.1' || host === '::1' || host === 'localhost') return `${host}, this computer only`;
  return host;
}
