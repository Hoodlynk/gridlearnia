import 'reflect-metadata';
import { readFileSync } from 'fs';
import { join, relative } from 'path';
import { accessMatrix, allRoutes } from './route-access';

/**
 * Deny by default, enforced in CI: every route must say who may call it.
 * PermissionsGuard refuses undeclared routes at run time; this test stops
 * one from being merged at all. It also keeps docs/ACCESS_MATRIX.md in step
 * with the code (run `npm run access-matrix` to regenerate it).
 */

const SRC = join(__dirname, '..');

describe('route access audit', () => {
  const rows = allRoutes(SRC);

  it('finds the controllers', () => {
    expect(rows.length).toBeGreaterThan(200);
  });

  it('every route declares who may call it, with known permissions', () => {
    const problems = rows.flatMap((row) =>
      row.problems.map((p) => `${row.method} ${row.path} (${row.handler}) ${p}`),
    );
    expect(problems).toEqual([]);
  });

  it('docs/ACCESS_MATRIX.md is up to date', () => {
    const path = join(SRC, '..', 'docs', 'ACCESS_MATRIX.md');
    const current = readFileSync(path, 'utf8');
    expect({ file: relative(process.cwd(), path), same: current === accessMatrix(rows) }).toEqual({
      file: relative(process.cwd(), path),
      same: true,
    });
  });
});
