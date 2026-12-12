import { ChildProcess } from 'child_process';

export default async function globalTeardown(): Promise<void> {
  const server = (globalThis as Record<string, unknown>).__PGLITE__ as ChildProcess | undefined;
  server?.kill();
}
