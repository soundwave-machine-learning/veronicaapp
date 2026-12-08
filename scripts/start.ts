/**
 * `npm start`: run the built server in production mode.
 *
 * Sets NODE_ENV=production, then starts the server. This replaces the old
 * `NODE_ENV=production node ...` script, which only worked in Linux/macOS
 * shells; this works the same on Windows, Linux (Render) and macOS.
 *
 * Production mode keeps every safety check: the server still refuses to
 * start without DATABASE_PATH, or with a missing or short APP_PASSWORD.
 */
process.env.NODE_ENV = 'production';
await import('../server/index.js');

export {};
