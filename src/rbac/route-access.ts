import { RequestMethod, Type } from '@nestjs/common';
import { readdirSync, statSync } from 'fs';
import { join } from 'path';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator';
import { REQUIRE_TENANT_KEY } from '../common/decorators/require-tenant.decorator';
import { ACCESS_KEY, AccessPolicy } from './decorators/access.decorator';
import { PERMISSIONS_KEY } from './decorators/require-permissions.decorator';
import { REQUIRE_SUPER_ADMIN_KEY } from './decorators/require-super-admin.decorator';
import { isKnownPermission } from './permission-catalogue';

/** Who may call a route, read from its decorators the way the guards read them. */
export type RouteAccess =
  | { kind: 'public' }
  | { kind: 'super-admin' }
  | { kind: 'permission'; permissions: string[] }
  | { kind: 'signed-in' }
  | { kind: 'member' }
  | { kind: 'persona'; personas: string[] }
  | { kind: 'undeclared' };

export interface RouteRow {
  method: string;
  path: string;
  handler: string;
  tenant: boolean;
  access: RouteAccess;
  /** Problems the audit fails on. */
  problems: string[];
}

/** Handler metadata overrides class metadata, as Reflector.getAllAndOverride does. */
function meta<T>(key: string, handler: object, controller: object): T | undefined {
  const own = Reflect.getMetadata(key, handler) as T | undefined;
  return own !== undefined ? own : (Reflect.getMetadata(key, controller) as T | undefined);
}

export function isController(value: unknown): value is Type {
  return typeof value === 'function' && Reflect.hasMetadata(PATH_METADATA, value);
}

/** Every route of a controller class with its declared access. */
export function routesOf(controller: Type): RouteRow[] {
  const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
  const rows: RouteRow[] = [];
  for (const name of Object.getOwnPropertyNames(controller.prototype)) {
    const handler = (controller.prototype as Record<string, unknown>)[name];
    if (
      name === 'constructor' ||
      typeof handler !== 'function' ||
      !Reflect.hasMetadata(METHOD_METADATA, handler)
    ) {
      continue;
    }
    const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
    const sub = String(Reflect.getMetadata(PATH_METADATA, handler) ?? '');
    const path = `/${[base, sub]
      .map((part) => part.replace(/^\/+|\/+$/g, ''))
      .filter(Boolean)
      .join('/')}`;

    const permissions = meta<string[]>(PERMISSIONS_KEY, handler, controller) ?? [];
    const policy = meta<AccessPolicy>(ACCESS_KEY, handler, controller);
    let access: RouteAccess;
    if (meta<boolean>(IS_PUBLIC_KEY, handler, controller)) access = { kind: 'public' };
    else if (permissions.length > 0) access = { kind: 'permission', permissions };
    else if (meta<boolean>(REQUIRE_SUPER_ADMIN_KEY, handler, controller)) {
      access = { kind: 'super-admin' };
    } else if (policy?.kind === 'persona') access = { kind: 'persona', personas: policy.personas };
    else if (policy) access = { kind: policy.kind };
    else access = { kind: 'undeclared' };

    const tenant = meta<boolean>(REQUIRE_TENANT_KEY, handler, controller) === true;
    const problems: string[] = [];
    if (access.kind === 'undeclared') {
      problems.push(
        'declares no access: add @RequirePermissions, @SignedIn, @AnyMember or @ForPersona',
      );
    }
    if (access.kind === 'permission') {
      for (const p of access.permissions) {
        if (!isKnownPermission(p)) problems.push(`requires unknown permission "${p}"`);
      }
    }
    if (access.kind === 'signed-in' && tenant) {
      problems.push('is @SignedIn but needs a school: use @AnyMember or a permission');
    }
    rows.push({ method, path, handler: `${controller.name}.${name}`, tenant, access, problems });
  }
  return rows;
}

/** One line of the access matrix. */
export function describeAccess(access: RouteAccess): string {
  switch (access.kind) {
    case 'permission':
      return access.permissions.map((p) => `\`${p}\``).join(' + ');
    case 'persona':
      return `persona: ${access.personas.join(', ')}`;
    case 'super-admin':
      return 'platform admin';
    case 'signed-in':
      return 'any signed-in account';
    case 'member':
      return 'any member of the school';
    case 'public':
      return 'public';
    default:
      return '**UNDECLARED**';
  }
}

function controllerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return controllerFiles(path);
    return name.endsWith('.controller.ts') ? [path] : [];
  });
}

/**
 * Every route under `srcDir` (TypeScript sources: for tests and scripts run
 * with ts-node or jest, not the compiled server).
 */
export function allRoutes(srcDir: string): RouteRow[] {
  const rows: RouteRow[] = [];
  for (const file of controllerFiles(srcDir)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require(file) as Record<string, unknown>;
    for (const value of Object.values(mod)) {
      if (isController(value)) rows.push(...routesOf(value));
    }
  }
  return rows.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

/** The matrix as markdown, grouped by the first path segment. */
export function accessMatrix(rows: RouteRow[]): string {
  const counts = rows.reduce<Record<string, number>>((acc, row) => {
    acc[row.access.kind] = (acc[row.access.kind] ?? 0) + 1;
    return acc;
  }, {});
  const lines = [
    '# Access matrix',
    '',
    'Generated from the route decorators by `npm run access-matrix`; do not edit by hand.',
    'The route audit test fails when this file is out of date or a route declares no access.',
    '',
    `${rows.length} routes: ${Object.entries(counts)
      .sort()
      .map(([kind, n]) => `${n} ${kind}`)
      .join(', ')}.`,
    '',
  ];
  let section = '';
  for (const row of rows) {
    const top = row.path.split('/')[1] ?? '';
    if (top !== section) {
      section = top;
      lines.push('', `## /${top}`, '', '| Method | Path | Who | School |', '|---|---|---|---|');
    }
    lines.push(
      `| ${row.method} | \`${row.path}\` | ${describeAccess(row.access)} | ${row.tenant ? 'yes' : ''} |`,
    );
  }
  return lines.join('\n') + '\n';
}
