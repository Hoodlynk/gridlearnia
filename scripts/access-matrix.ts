/**
 * Regenerate docs/ACCESS_MATRIX.md from the route decorators.
 *   npm run access-matrix
 */
import 'reflect-metadata';
import { writeFileSync } from 'fs';
import { join } from 'path';
import { accessMatrix, allRoutes } from '../src/rbac/route-access';

const rows = allRoutes(join(__dirname, '..', 'src'));
const undeclared = rows.filter((row) => row.problems.length > 0);
writeFileSync(join(__dirname, '..', 'docs', 'ACCESS_MATRIX.md'), accessMatrix(rows));
console.log(`Wrote docs/ACCESS_MATRIX.md: ${rows.length} routes`);
for (const row of undeclared) {
  console.log(`  ${row.method} ${row.path} (${row.handler}): ${row.problems.join('; ')}`);
}
