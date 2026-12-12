/**
 * Throwaway in-memory Postgres (PGlite) servers for integration tests:
 * never a configured database. DATABASE_URL from the developer's
 * environment or .env is neither read nor used.
 */
import { ChildProcess, execFileSync, spawn } from 'child_process';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'fs';
import { createServer } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';

export const ROOT = join(__dirname, '..', '..', '..');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

function waitForListening(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('PGlite did not start in 60s')), 60_000);
    child.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('listening')) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on('exit', (code) => reject(new Error(`PGlite exited early (code ${code})`)));
  });
}

export interface TestDatabase {
  url: string;
  server: ChildProcess;
}

export async function startDatabase(): Promise<TestDatabase> {
  const port = await freePort();
  const server = spawn(
    process.execPath,
    [
      join(ROOT, 'node_modules/@electric-sql/pglite-socket/dist/scripts/server.cjs'),
      '--db=memory://',
      `--port=${port}`,
      '--max-connections=4',
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  await waitForListening(server);
  // One connection, no prepared statements: PGlite is a single backend.
  const url = `postgresql://postgres:postgres@127.0.0.1:${port}/postgres?sslmode=disable&connection_limit=1&pgbouncer=true`;
  return { url, server };
}

/**
 * `prisma migrate deploy`, optionally only the migrations whose folder name
 * sorts before `before` (to build an older schema and test a data migration).
 */
export function migrate(url: string, before?: string): void {
  let schema = join(ROOT, 'prisma', 'schema.prisma');
  let scratch: string | null = null;
  if (before) {
    scratch = mkdtempSync(join(tmpdir(), 'gl-migrations-'));
    cpSync(schema, join(scratch, 'schema.prisma'));
    const source = join(ROOT, 'prisma', 'migrations');
    for (const entry of readdirSync(source)) {
      if (entry === 'migration_lock.toml' || entry < before) {
        cpSync(join(source, entry), join(scratch, 'migrations', entry), { recursive: true });
      }
    }
    schema = join(scratch, 'schema.prisma');
  }
  try {
    execFileSync(join(ROOT, 'node_modules/.bin/prisma'), ['migrate', 'deploy', `--schema=${schema}`], {
      cwd: scratch ?? ROOT,
      stdio: 'pipe',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url, DIRECT_URL: url },
    });
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}
