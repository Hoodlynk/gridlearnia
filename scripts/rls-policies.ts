/**
 * Prints the row-level-security SQL for every table (or the tables named on
 * the command line), derived from the Prisma schema. Use it when a migration
 * adds a table:
 *
 *   npx tsx scripts/rls-policies.ts                  # every table
 *   npx tsx scripts/rls-policies.ts homework_items   # just one
 *
 * and paste the output into that migration. The cross-tenant test suite
 * fails if any table is left without RLS, so a forgotten table is caught.
 *
 * How a table is classified (see docs/MULTI_TENANCY.md, "Row-level security"):
 *   tenant     tenantId NOT NULL: rows visible only to their own school
 *   shared     tenantId nullable: system rows (null) readable by every school,
 *              writable only by the platform; school rows as `tenant`
 *   child      no tenantId: visible when its parent row is visible
 *   user       no tenantId, owned by a user (tokens, onboarding requests)
 *   special    tenants, users, user_roles, audit_logs, refresh_tokens, permissions
 */
import { Prisma } from '@prisma/client';

type Model = (typeof Prisma.dmmf.datamodel.models)[number];

const ROLE = 'gridlearnia_app';
const BYPASS = 'app_rls_bypass()';
const TENANT = 'app_tenant_id()';
const USER = 'app_user_id()';

const models = Prisma.dmmf.datamodel.models;
const tableOf = (m: Model) => m.dbName ?? m.name;
const q = (ident: string) => `"${ident}"`;

/** Parent used by `child` tables: their first required FK to a scoped table. */
const CHILD_PARENT: Record<string, { fk: string; parent: string }> = {
  grading_bands: { fk: 'schemeId', parent: 'grading_schemes' },
  academic_terms: { fk: 'academicYearId', parent: 'academic_years' },
  role_permissions: { fk: 'roleId', parent: 'roles' },
  student_guardians: { fk: 'studentId', parent: 'students' },
  department_subjects: { fk: 'departmentId', parent: 'departments' },
  school_request_documents: { fk: 'schoolRequestId', parent: 'school_requests' },
  exam_paper_items: { fk: 'paperId', parent: 'exam_papers' },
};

const USER_OWNED = new Set([
  'login_two_factor_codes',
  'email_verification_tokens',
  'password_reset_tokens',
  'school_requests',
]);

const SHARED = new Set(['roles', 'curricula', 'subjects', 'grading_schemes']);

function policy(
  table: string,
  name: string,
  command: 'ALL' | 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE',
  using: string | null,
  check: string | null,
): string {
  const parts = [`CREATE POLICY ${q(name)} ON ${q(table)} AS PERMISSIVE FOR ${command} TO ${ROLE}`];
  if (using) parts.push(`  USING (${using})`);
  if (check) parts.push(`  WITH CHECK (${check})`);
  return parts.join('\n') + ';';
}

function hasTenantColumn(table: string): boolean {
  const model = models.find((m) => tableOf(m) === table);
  return !!model?.fields.find((f) => f.name === 'tenantId');
}

export function policiesFor(model: Model): string[] {
  const table = tableOf(model);
  const tenantField = model.fields.find((f) => f.name === 'tenantId');
  const own = `${BYPASS} OR "tenantId" = ${TENANT}`;
  const out = [`ALTER TABLE ${q(table)} ENABLE ROW LEVEL SECURITY;`];

  switch (table) {
    case 'tenants':
      out.push(policy(table, 'tenant_read', 'SELECT', `${BYPASS} OR "id" = ${TENANT}`, null));
      out.push(policy(table, 'tenant_update', 'UPDATE', `${BYPASS} OR "id" = ${TENANT}`, `${BYPASS} OR "id" = ${TENANT}`));
      out.push(policy(table, 'tenant_platform_insert', 'INSERT', null, BYPASS));
      out.push(policy(table, 'tenant_platform_delete', 'DELETE', BYPASS, null));
      return out;

    case 'users': {
      // Identity is platform-wide, but a school sees only itself and the
      // people who are (or were) its members.
      const visible = `${BYPASS} OR "id" = ${USER} OR EXISTS (SELECT 1 FROM "memberships" m WHERE m."userId" = "users"."id" AND m."tenantId" = ${TENANT})`;
      out.push(policy(table, 'user_read', 'SELECT', visible, null));
      out.push(policy(table, 'user_update', 'UPDATE', visible, visible));
      out.push(policy(table, 'user_platform_insert', 'INSERT', null, BYPASS));
      out.push(policy(table, 'user_platform_delete', 'DELETE', BYPASS, null));
      return out;
    }

    case 'user_roles':
      // A session sees its school's grants plus the user's own platform grants.
      out.push(policy(table, 'grant_read', 'SELECT', `${own} OR ("tenantId" IS NULL AND "userId" = ${USER})`, null));
      out.push(policy(table, 'grant_write', 'ALL', own, own));
      return out;

    case 'audit_logs':
      out.push(policy(table, 'audit_read', 'SELECT', own, null));
      // Platform events (no school) may be recorded from any request.
      out.push(policy(table, 'audit_insert', 'INSERT', null, `${own} OR "tenantId" IS NULL`));
      out.push(policy(table, 'audit_platform_change', 'ALL', BYPASS, BYPASS));
      return out;

    case 'refresh_tokens': {
      // The user's own sessions, and (so a school can end them when it
      // removes someone) sessions acting in the current school.
      const mine = `${BYPASS} OR "userId" = ${USER} OR "tenantId" = ${TENANT}`;
      out.push(policy(table, 'session_owner', 'ALL', mine, mine));
      return out;
    }

    case 'permissions':
      out.push(policy(table, 'catalog_read', 'SELECT', 'true', null));
      out.push(policy(table, 'catalog_platform_write', 'ALL', BYPASS, BYPASS));
      return out;
  }

  if (tenantField?.isRequired) {
    out.push(policy(table, 'tenant_isolation', 'ALL', own, own));
    return out;
  }

  if (tenantField && SHARED.has(table)) {
    out.push(policy(table, 'shared_read', 'SELECT', `${own} OR "tenantId" IS NULL`, null));
    out.push(policy(table, 'shared_write', 'ALL', own, own));
    return out;
  }

  if (USER_OWNED.has(table)) {
    const mine = `${BYPASS} OR "userId" = ${USER}`;
    out.push(policy(table, 'user_owned', 'ALL', mine, mine));
    return out;
  }

  const child = CHILD_PARENT[table];
  if (child) {
    const parentHasTenant = hasTenantColumn(child.parent);
    const visible = `${BYPASS} OR EXISTS (SELECT 1 FROM ${q(child.parent)} p WHERE p."id" = ${q(table)}.${q(child.fk)})`;
    // Writing needs the parent to be *this school's* row, not just a visible
    // system row (a school must not add bands to a system grading scheme).
    const writable = parentHasTenant
      ? `${BYPASS} OR EXISTS (SELECT 1 FROM ${q(child.parent)} p WHERE p."id" = ${q(table)}.${q(child.fk)} AND p."tenantId" = ${TENANT})`
      : visible;
    out.push(policy(table, 'child_read', 'SELECT', visible, null));
    out.push(policy(table, 'child_write', 'ALL', writable, writable));
    return out;
  }

  throw new Error(
    `No RLS rule for table "${table}". Classify it in scripts/rls-policies.ts (tenant, shared, child or user-owned).`,
  );
}

function main() {
  const wanted = new Set(process.argv.slice(2));
  const chosen = models.filter((m) => wanted.size === 0 || wanted.has(tableOf(m)));
  if (wanted.size > 0 && chosen.length !== wanted.size) {
    const known = new Set(chosen.map(tableOf));
    throw new Error(`Unknown table(s): ${[...wanted].filter((t) => !known.has(t)).join(', ')}`);
  }
  for (const model of chosen) {
    console.log(`-- ${tableOf(model)}`);
    console.log(policiesFor(model).join('\n'));
    console.log(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${q(tableOf(model))} TO ${ROLE};`);
    console.log('');
  }
}

if (require.main === module) {
  main();
}
