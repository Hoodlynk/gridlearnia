import { DbScopes } from '../../../src/prisma/db-scope';
import { PrismaService } from '../../../src/prisma/prisma.service';
import { SCHOOL_DATA } from '../../../src/tenants/offboarding/school-data';
import { SeededSchool } from './seed';
import { Route, TestApp } from './app';

export interface Finding {
  request: string;
  status: number;
  problem: string;
}

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z]/g, '');
const singular = (s: string) => [s, s.replace(/ies$/, 'y'), s.replace(/es$/, ''), s.replace(/s$/, '')];

/** Which of a school's ids to try for a path parameter, guessed from its name. */
function candidatesFor(route: Route, param: string, school: SeededSchool): string[] {
  if (/subdomain/i.test(param)) return [school.subdomain];
  const segments = route.url.split('/');
  const index = segments.findIndex((s) => s === `:${param}`);
  const hints = [
    param !== 'id' ? normalize(param.replace(/Id$/, '')) : null,
    index > 0 ? normalize(segments[index - 1]) : null,
  ].filter((h): h is string => !!h);
  for (const hint of hints) {
    for (const form of singular(hint)) {
      for (const [model, row] of school.rows) {
        if (normalize(model) === form && typeof row.id === 'string') return [row.id];
      }
    }
  }
  return [...school.ids]; // unknown entity: try every id the school owns
}

/** Every concrete request for the routes with path parameters, filled from `school`. */
export function requestsFor(
  routes: Route[],
  school: SeededSchool,
  methods: string[],
): { method: string; url: string }[] {
  const out = new Map<string, { method: string; url: string }>();
  for (const route of routes) {
    if (!methods.includes(route.method)) continue;
    const params = [...route.url.matchAll(/:(\w+)/g)].map((m) => m[1]);
    if (params.length === 0) continue;
    // One candidate list per parameter; fill all parameters per combination,
    // keeping the count bounded by varying one parameter at a time.
    const lists = params.map((p) => candidatesFor(route, p, school));
    const first = lists.map((l) => l[0]);
    params.forEach((param, i) => {
      for (const value of lists[i]) {
        const values = [...first];
        values[i] = value;
        let url = route.url;
        params.forEach((p, j) => (url = url.replace(`:${p}`, values[j])));
        out.set(`${route.method} ${url}`, { method: route.method, url });
      }
    });
  }
  return [...out.values()];
}

/**
 * Send every request as `actor`, aimed at `victim`'s records, and report any
 * response that shows the victim's data (its text marker or ids it did not
 * receive in the URL) or that crashes (5xx).
 */
export async function sweep(
  t: TestApp,
  token: string,
  requests: { method: string; url: string }[],
  victim: SeededSchool,
): Promise<{ findings: Finding[]; statuses: Map<string, number> }> {
  const findings: Finding[] = [];
  const statuses = new Map<string, number>();
  for (const { method, url } of requests) {
    const hasBody = method === 'POST' || method === 'PATCH' || method === 'PUT';
    const response = await t.request(method, url, token, hasBody ? {} : undefined);
    const label = `${method} ${url}`;
    statuses.set(label, response.status);
    if (response.status >= 500 && response.status !== 503) {
      findings.push({ request: label, status: response.status, problem: `server error: ${response.body.slice(0, 200)}` });
    }
    if (response.body.includes(victim.marker)) {
      findings.push({ request: label, status: response.status, problem: `response contains ${victim.marker} data` });
    }
    for (const id of victim.ids) {
      if (!url.includes(id) && response.body.includes(id)) {
        findings.push({ request: label, status: response.status, problem: `response contains ${victim.key}'s id ${id}` });
        break;
      }
    }
  }
  return { findings, statuses };
}

/** Every row a school owns, for before/after comparison. */
export function snapshot(prisma: PrismaService, school: SeededSchool): Promise<Record<string, unknown[]>> {
  return DbScopes.asPlatform('test snapshot', async () => {
    const out: Record<string, unknown[]> = {};
    for (const entry of SCHOOL_DATA) {
      if (entry.model.name === 'AuditLog' || entry.model.name === 'TenantUsageDaily') continue;
      const idField = entry.model.fields.find((f) => f.isId)?.name;
      out[entry.model.name] = await (prisma as unknown as Record<string, { findMany: (a: object) => Promise<unknown[]> }>)[
        entry.delegate
      ].findMany({
        where: entry.where(school.tenantId),
        ...(entry.select ? { select: entry.select } : {}),
        ...(idField ? { orderBy: { [idField]: 'asc' } } : {}),
      });
    }
    return JSON.parse(JSON.stringify(out));
  });
}

/** Rows of `owner` that point at any id of `other` (a cross-school link). */
export async function crossLinks(
  prisma: PrismaService,
  owner: SeededSchool,
  other: SeededSchool,
): Promise<string[]> {
  const rows = await snapshot(prisma, owner);
  const links: string[] = [];
  for (const [model, list] of Object.entries(rows)) {
    for (const row of list as Record<string, unknown>[]) {
      for (const [field, value] of Object.entries(row)) {
        if (typeof value === 'string' && other.ids.has(value)) links.push(`${model}.${field} → ${value}`);
      }
    }
  }
  return links;
}
