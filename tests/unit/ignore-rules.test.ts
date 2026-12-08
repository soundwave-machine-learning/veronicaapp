import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

// Customer data and secrets must never reach Git or a Docker image. Paths are names only;
// no files are created. Names are fictional.
const SENSITIVE = [
  'data/veronica.db',
  'dev.db',
  'dev.db-wal',
  'dev.db-shm',
  'dev.db-journal',
  'old.sqlite',
  'old.sqlite-wal',
  'old.sqlite3-shm',
  'tools/copy/customers.db',
  'backups/veronica-2099-01-01-103000.db',
  'veronica-backup-2099-01-01.json',
  'veronica-backup-2099-01-01 (1).json',
  'Downloads/veronica-backup-2099-01-01.json.crdownload',
  '.env',
  '.env.production',
  'tools/.env',
  'veronicaapp.env',
  'veronicaapp.env.before-change',
];
const KEPT = [
  'package.json',
  'package-lock.json',
  '.env.example',
  'public/manifest.webmanifest',
  'server/backup.ts',
  'tests/api/backup.test.ts',
  'src/vite-env.d.ts',
  'notes-backup.json',
  'veronica-settings.json',
];

const gitIgnores = (path: string) => spawnSync('git', ['check-ignore', '--no-index', '-q', '--', path]).status === 0;

describe('privacy ignore rules', () => {
  it('git ignores databases, backups and env files in every folder', () => {
    expect(SENSITIVE.filter((p) => !gitIgnores(p))).toEqual([]);
  });

  it('git still tracks ordinary JSON, the env template and source files', () => {
    expect(KEPT.filter((p) => gitIgnores(p))).toEqual([]);
  });

  it('no tracked file is hidden by the ignore rules', () => {
    const out = spawnSync('git', ['ls-files', '-ci', '--exclude-standard'], { encoding: 'utf8' });
    expect(out.status).toBe(0);
    expect(out.stdout.trim()).toBe('');
  });

  it('the Docker build leaves out customer data and secrets in every folder', () => {
    // .dockerignore patterns are anchored to the build-context root, so these need "**/".
    const lines = fs.readFileSync('.dockerignore', 'utf8').split(/\r?\n/).map((l) => l.trim());
    const required = ['data', 'backups', '**/*.db', '**/*.db-wal', '**/*.db-shm', '**/*.sqlite', '**/*.sqlite-*', '**/veronica-backup-*', '**/.env', '**/.env.*', '**/*.env', '**/*.env.*'];
    expect(required.filter((rule) => !lines.includes(rule))).toEqual([]);
    // The template exception must come last ("last matching line wins").
    expect(lines.filter(Boolean).at(-1)).toBe('!.env.example');
  });
});
