/**
 * Row-level security, table by table, below the HTTP layer: every table is
 * covered by a policy, and under the application role a school can read,
 * insert into or delete from no other school's rows, whatever the query
 * says. Tables are taken from the schema, so a new table is tested (and
 * fails here until it gets a policy) without anyone listing it.
 */
import { Prisma } from '@prisma/client';
import { DbScopes } from '../../src/prisma/db-scope';
import { SCHOOL_DATA } from '../../src/tenants/offboarding/school-data';
import { bootApp, TestApp, useAppRole } from './support/app';
import { buildRow, SeededSchool, seedSchool } from './support/seed';

type Row = Record<string, unknown>;
type Delegate = {
  findMany(args?: object): Promise<Row[]>;
  create(args: { data: Row }): Promise<Row>;
  deleteMany(args: { where: Row }): Promise<{ count: number }>;
};

describe('row-level security, per table', () => {
  let t: TestApp;
  let a: SeededSchool;
  let b: SeededSchool;
  const delegate = (name: string) => (t.prisma as unknown as Record<string, Delegate>)[name];
  /** B's ids that A does not share (system rows both point at are not B's). */
  let bOnly: Set<string>;

  beforeAll(async () => {
    t = await bootApp('enforce');
    a = await seedSchool(t.prisma, 'A');
    b = await seedSchool(t.prisma, 'B');
    bOnly = new Set([...b.ids].filter((id) => !a.ids.has(id)));
  });
  afterEach(() => useAppRole(t.prisma, false).catch(() => undefined));
  afterAll(() => t?.close());

  const asA = <T>(fn: () => Promise<T>) => DbScopes.forSchool(a.tenantId, fn, a.adminId);

  it('every table has row-level security on and a policy for the application role', async () => {
    const tables = await t.prisma.$queryRaw<{ name: string; rls: boolean; policies: number }[]>`
      SELECT c.relname AS name, c.relrowsecurity AS rls,
             (SELECT count(*)::int FROM pg_policies p
               WHERE p.schemaname = 'public' AND p.tablename = c.relname
                 AND 'gridlearnia_app'::name = ANY (p.roles)) AS policies
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname <> '_prisma_migrations'`;
    const uncovered = tables.filter((x) => !x.rls || x.policies === 0).map((x) => x.name);
    expect(uncovered).toEqual([]);

    const mapped = new Set(tables.map((x) => x.name));
    const missing = Prisma.dmmf.datamodel.models
      .map((m) => m.dbName ?? m.name)
      .filter((name) => !mapped.has(name));
    expect(missing).toEqual([]);
  });

  it('the application role cannot read the migrations table', async () => {
    await useAppRole(t.prisma, true);
    await expect(t.prisma.$queryRaw`SELECT 1 FROM "_prisma_migrations" LIMIT 1`).rejects.toThrow(
      /permission denied/,
    );
  });

  it('with no filter at all, a school reads only its own rows (and does see them)', async () => {
    await useAppRole(t.prisma, true);
    const problems: string[] = [];
    for (const entry of SCHOOL_DATA) {
      const rows = await asA(() => delegate(entry.delegate).findMany());
      const text = JSON.stringify(rows, (_key, value) => (typeof value === 'bigint' ? String(value) : value));
      const leaked = [...bOnly].filter((id) => text.includes(id));
      if (leaked.length || text.includes(b.marker)) {
        problems.push(`${entry.model.name}: B's ${leaked.length ? leaked.join(', ') : 'marker'} visible`);
      }
      const own = a.rows.get(entry.model.name);
      const ownId = own && typeof own.id === 'string' ? own.id : null;
      if (own && (ownId ? !text.includes(ownId) : rows.length === 0)) {
        problems.push(`${entry.model.name}: A's own row is hidden`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("a school can't delete another school's rows, even by id", async () => {
    await useAppRole(t.prisma, true);
    const deleted: string[] = [];
    for (const entry of [...SCHOOL_DATA].reverse()) {
      const row = b.rows.get(entry.model.name);
      if (!row || typeof row.id !== 'string') continue;
      const { count } = await asA(() => delegate(entry.delegate).deleteMany({ where: { id: row.id } }));
      if (count > 0) deleted.push(entry.model.name);
    }
    expect(deleted).toEqual([]);
  });

  it("a school can't insert rows into another school", async () => {
    const attempts: { model: string; delegate: string; data: Row }[] = [];
    // Rows are built for B (B's tenant, B's parent rows) in platform scope …
    await DbScopes.asPlatform('test build', async () => {
      for (const entry of SCHOOL_DATA) {
        if (entry.model.name === 'Tenant') continue;
        try {
          attempts.push({
            model: entry.model.name,
            delegate: entry.delegate,
            data: await buildRow(t.prisma, entry.model, b),
          });
        } catch {
          // A model whose row needs more than one parent of its kind: skip.
        }
      }
    });
    expect(attempts.length).toBeGreaterThan(30);

    // … and written as A under the application role: every one is refused.
    await useAppRole(t.prisma, true);
    const accepted: string[] = [];
    for (const attempt of attempts) {
      const outcome = await asA(() => delegate(attempt.delegate).create({ data: attempt.data })).then(
        () => 'created',
        (error: Error) => (/row-level security/.test(error.message) ? 'refused' : error.message),
      );
      if (outcome !== 'refused') accepted.push(`${attempt.model}: ${outcome.split('\n').pop()}`);
    }
    expect(accepted).toEqual([]);
  });

  it('a school can still insert into every table it owns', async () => {
    const attempts: { model: string; delegate: string; data: Row }[] = [];
    await DbScopes.asPlatform('test build', async () => {
      for (const entry of SCHOOL_DATA) {
        if (entry.model.name === 'Tenant' || entry.model.name === 'User') continue; // platform-only inserts
        try {
          attempts.push({ model: entry.model.name, delegate: entry.delegate, data: await buildRow(t.prisma, entry.model, a) });
        } catch {
          // needs more than one parent of its kind: skip
        }
      }
    });
    await useAppRole(t.prisma, true);
    const refused: string[] = [];
    for (const attempt of attempts) {
      const error = await asA(() => delegate(attempt.delegate).create({ data: attempt.data })).then(
        () => null,
        (e: Error) => e.message,
      );
      // A unique clash (one site per school, …) is fine: the database let A try.
      if (error && /row-level security|permission denied|42501/.test(error)) {
        refused.push(`${attempt.model}: ${error.split('\n').pop()}`);
      }
    }
    expect(refused).toEqual([]);
  });

  it('a signed-in person with no school sees no school data', async () => {
    await useAppRole(t.prisma, true);
    const seen = await DbScopes.run({ kind: 'user', userId: a.adminId }, async () => ({
      campuses: await t.prisma.campus.count(),
      students: await t.prisma.student.count(),
      tenants: await t.prisma.tenant.count(),
      self: await t.prisma.user.count({ where: { id: a.adminId } }),
    }));
    expect(seen).toEqual({ campuses: 0, students: 0, tenants: 0, self: 1 });
  });
});
