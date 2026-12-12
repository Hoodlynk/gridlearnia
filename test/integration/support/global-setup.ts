/**
 * Integration tests run against a throwaway, in-memory Postgres (PGlite)
 * started here, never against a configured database: DATABASE_URL from the
 * developer's environment or .env is ignored and replaced.
 */
import { migrate, startDatabase } from './database';

export default async function globalSetup(): Promise<void> {
  const { url, server } = await startDatabase();
  migrate(url);
  process.env.INTEGRATION_DATABASE_URL = url;
  (globalThis as Record<string, unknown>).__PGLITE__ = server;
}
