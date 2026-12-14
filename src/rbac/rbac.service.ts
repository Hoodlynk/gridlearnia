import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role, RoleScope } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { CORE_MODULES, DEFAULT_ENABLED_MODULES } from '../tenants/tenant-modules.constants';
import { Persona } from './decorators/access.decorator';
import { describePermission, isSensitive } from './permission-catalogue';
import {
  MODULES,
  PERMISSION_LOCKED_ROLE_KEYS,
  PORTAL_ROLE_KEYS,
  ROLE_KEYS,
  TENANT_ROOT_ROLE,
  UNASSIGNABLE_ROLE_KEYS,
} from './rbac.constants';
import { StepUpService } from './step-up.service';

export interface UserAccess {
  /** Role keys that grant something (archived and portal roles left out). */
  roles: string[];
  /** What the user can do now: their grants, minus switched-off modules. */
  permissions: Set<string>;
  /** Their grants before module switches. */
  granted: Set<string>;
  /** Modules switched off for the school (empty without a school). */
  offModules: Set<string>;
  /**
   * Modules on which some SCHOOL-scope role of theirs grants anything. On the
   * rest, a teaching-scope role reaches only the classes they teach.
   */
  wide: Set<string>;
}

/** Why a request was refused, as the 403 body's `reason` says it. */
export type DenyReason = 'role' | 'module-off' | 'persona' | 'undeclared';

export interface Decision {
  allowed: boolean;
  reason?: DenyReason;
  missing: string[];
}

export type StaffDashboard = 'leadership' | 'finance' | 'teacher' | 'general';

export interface PersonaInfo {
  personas: Persona[];
  /** Staff dashboards this person may open, the default first. */
  dashboards: StaffDashboard[];
  staffId: string | null;
  guardianId: string | null;
  studentId: string | null;
}

interface Cached<T> {
  value: T;
  expiresAt: number;
}

const CACHE_TTL_MS = 60_000;

const LEADERSHIP_ROLE_KEYS: string[] = [
  ROLE_KEYS.ORGANIZATION_ADMIN,
  ROLE_KEYS.DIRECTOR,
  ROLE_KEYS.PRINCIPAL,
  ROLE_KEYS.DEPUTY_PRINCIPAL,
];

@Injectable()
export class RbacService {
  // Per-process caches. TODO: move to Redis when scaling past one instance
  // so role revocation propagates across instances within the TTL.
  private readonly cache = new Map<string, Cached<UserAccess>>();
  private readonly personaCache = new Map<string, Cached<PersonaInfo>>();
  private readonly moduleCache = new Map<string, Cached<Set<string>>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly stepUp: StepUpService,
  ) {}

  // ── Resolving access ──────────────────────────────────────────────────────

  /**
   * A user's roles and permissions in one school (cached ~60s). Grants are
   * per school, so the same person can be a TEACHER in one school and a
   * guardian in another; platform grants (SUPER_ADMIN, tenantId null) apply
   * everywhere. tenantId null = platform grants only.
   */
  async getAccess(userId: string, tenantId: string | null): Promise<UserAccess> {
    const cacheKey = `${userId}|${tenantId ?? '-'}`;
    const hit = this.cache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit.value;
    }

    const [assignments, offModules] = await Promise.all([
      this.prisma.userRole.findMany({
        where: {
          userId,
          OR: [{ tenantId: null }, ...(tenantId ? [{ tenantId }] : [])],
        },
        include: {
          role: { include: { permissions: { include: { permission: true } } } },
        },
      }),
      tenantId ? this.offModules(tenantId) : Promise.resolve(new Set<string>()),
    ]);

    const roles: string[] = [];
    const granted = new Set<string>();
    const wide = new Set<string>();
    for (const { role } of assignments) {
      if (role.archivedAt || PORTAL_ROLE_KEYS.includes(role.key)) continue;
      roles.push(role.key);
      for (const rp of role.permissions) {
        granted.add(`${rp.permission.module}:${rp.permission.action}`);
        if (role.scope === RoleScope.SCHOOL) wide.add(rp.permission.module);
      }
    }

    const permissions = new Set([...granted].filter((key) => !offModules.has(key.split(':')[0])));
    const value: UserAccess = { roles, permissions, granted, offModules, wide };
    this.cache.set(cacheKey, { value, expiresAt: Date.now() + CACHE_TTL_MS });
    return value;
  }

  /** Modules switched off for a school (cached ~60s). Core modules are always on. */
  private async offModules(tenantId: string): Promise<Set<string>> {
    const hit = this.moduleCache.get(tenantId);
    if (hit && hit.expiresAt > Date.now()) return hit.value;

    const rows = await this.prisma.tenantModule.findMany({
      where: { tenantId },
      select: { moduleKey: true, enabled: true },
    });
    const stored = new Map(rows.map((row) => [row.moduleKey, row.enabled]));
    const off = new Set<string>();
    for (const module of MODULES) {
      if ((CORE_MODULES as readonly string[]).includes(module)) continue;
      const enabled = stored.get(module) ?? DEFAULT_ENABLED_MODULES.includes(module);
      if (!enabled) off.add(module);
    }
    this.moduleCache.set(tenantId, { value: off, expiresAt: Date.now() + CACHE_TTL_MS });
    return off;
  }

  /** `module:manage` satisfies any action on that module. */
  can(access: UserAccess, required: string): boolean {
    return holds(access.permissions, required);
  }

  /**
   * The single decision point: may this access do all of `required`? When
   * not, says why: the module is switched off for the school, or no role of
   * theirs grants it.
   */
  decide(access: UserAccess, required: string[]): Decision {
    const missing = required.filter((p) => !holds(access.permissions, p));
    if (missing.length === 0) return { allowed: true, missing };
    const moduleOff = missing.every(
      (p) => holds(access.granted, p) && access.offModules.has(p.split(':')[0]),
    );
    return { allowed: false, reason: moduleOff ? 'module-off' : 'role', missing };
  }

  /** The 403 for a refused decision, with a code the app can act on. */
  denial(decision: Decision): ForbiddenException {
    const permission = decision.missing[0];
    if (decision.reason === 'module-off') {
      const module = permission.split(':')[0];
      return new ForbiddenException({
        code: 'MODULE_OFF',
        reason: 'module-off',
        permission,
        missing: decision.missing,
        message: `${capitalise(module.replace(/-/g, ' '))} is switched off for this school. A school administrator can switch it on in Settings.`,
      });
    }
    return new ForbiddenException({
      code: 'PERMISSION_REQUIRED',
      reason: 'role',
      permission,
      missing: decision.missing,
      message: `You don't have permission to ${describePermission(permission)}. Ask a school administrator for access.`,
    });
  }

  /** Drop a user's cached access in every school. */
  invalidate(userId: string): void {
    const prefix = `${userId}|`;
    for (const cache of [this.cache, this.personaCache]) {
      for (const key of cache.keys()) {
        if (key.startsWith(prefix)) cache.delete(key);
      }
    }
  }

  /** A school's modules changed: drop its switch cache and everyone's access in it. */
  invalidateTenant(tenantId: string): void {
    this.moduleCache.delete(tenantId);
    const suffix = `|${tenantId}`;
    for (const key of this.cache.keys()) {
      if (key.endsWith(suffix)) this.cache.delete(key);
    }
  }

  /** Drop every cached access set — for changes that affect many users. */
  invalidateAll(): void {
    this.cache.clear();
    this.personaCache.clear();
    this.moduleCache.clear();
  }

  // ── Personas ──────────────────────────────────────────────────────────────

  /**
   * Who this person is in the school: staff (holds a staff role), guardian
   * (linked to a student), student (the student's own login); possibly
   * several. Decides which home they land on and which portal routes they
   * may call.
   */
  async getPersonas(userId: string, tenantId: string | null): Promise<PersonaInfo> {
    const none: PersonaInfo = {
      personas: [],
      dashboards: [],
      staffId: null,
      guardianId: null,
      studentId: null,
    };
    if (!tenantId) return none;

    const cacheKey = `${userId}|${tenantId}`;
    const hit = this.personaCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) return hit.value;

    const [access, staff, guardian, student] = await Promise.all([
      this.getAccess(userId, tenantId),
      this.prisma.staff.findFirst({
        where: { tenantId, userId, deletedAt: null },
        select: {
          id: true,
          _count: { select: { teachingAssignments: true, classesAsClassTeacher: true } },
        },
      }),
      this.prisma.guardian.findFirst({
        where: { tenantId, userId, deletedAt: null, students: { some: {} } },
        select: { id: true },
      }),
      this.prisma.student.findFirst({
        where: { tenantId, userId, deletedAt: null },
        select: { id: true },
      }),
    ]);

    const personas: Persona[] = [];
    if (access.roles.length > 0) personas.push('staff');
    if (guardian) personas.push('guardian');
    if (student) personas.push('student');

    const dashboards: StaffDashboard[] = [];
    if (access.roles.length > 0) {
      const teaches =
        (staff?._count.teachingAssignments ?? 0) > 0 ||
        (staff?._count.classesAsClassTeacher ?? 0) > 0 ||
        access.roles.some((key) => key === ROLE_KEYS.TEACHER || key === ROLE_KEYS.CLASS_TEACHER);
      const leads =
        access.roles.some((key) => LEADERSHIP_ROLE_KEYS.includes(key)) ||
        this.can(access, 'school-settings:view') ||
        this.can(access, 'user-management:view');
      const money = this.can(access, 'finance:create');
      if (leads) dashboards.push('leadership');
      if (money) dashboards.push('finance');
      if (teaches) dashboards.push('teacher');
      if (dashboards.length === 0) dashboards.push('general');
    }

    const value: PersonaInfo = {
      personas,
      dashboards,
      staffId: staff?.id ?? null,
      guardianId: guardian?.id ?? null,
      studentId: student?.id ?? null,
    };
    this.personaCache.set(cacheKey, { value, expiresAt: Date.now() + CACHE_TTL_MS });
    return value;
  }

  // ── Granting and removing roles ───────────────────────────────────────────

  /**
   * Resolve a role key for a tenant: a tenant-owned role shadows the
   * system role with the same key (clone-on-write, docs/RBAC.md §10).
   */
  async resolveRole(tenantId: string, key: string): Promise<Role> {
    const role = await this.prisma.role.findFirst({
      where: { key, OR: [{ tenantId }, { tenantId: null }] },
      orderBy: { tenantId: { sort: 'desc', nulls: 'last' } }, // tenant-owned first
    });
    if (!role) {
      throw new NotFoundException(`Role '${key}' does not exist`);
    }
    return role;
  }

  /** A role's permission keys. */
  async rolePermissions(roleId: string): Promise<string[]> {
    const rows = await this.prisma.rolePermission.findMany({
      where: { roleId },
      include: { permission: true },
    });
    return rows.map((rp) => `${rp.permission.module}:${rp.permission.action}`);
  }

  /**
   * Escalation rules for handing out a role, shared by role grants and
   * invitations:
   *  - the role must be assignable and not archived;
   *  - only an ORGANIZATION_ADMIN (or platform admin) hands out ORGANIZATION_ADMIN;
   *  - the actor must already hold every permission the role carries
   *    (no one can give more than they have);
   *  - a role that carries a sensitive permission asks for the actor's password.
   */
  async assertCanGrant(
    tenantId: string,
    actorId: string,
    roleKey: string,
    password: string | undefined,
    channel: 'grant' | 'invite',
  ): Promise<Role> {
    if (UNASSIGNABLE_ROLE_KEYS.includes(roleKey)) {
      throw new ForbiddenException({
        code: 'ROLE_NOT_ASSIGNABLE',
        message: PORTAL_ROLE_KEYS.includes(roleKey)
          ? 'Parents and students get access through their guardian or student link, not a role.'
          : `Role '${roleKey}' cannot be assigned`,
      });
    }
    const role = await this.resolveRole(tenantId, roleKey);
    if (role.archivedAt) {
      throw new BadRequestException(`'${role.name}' is archived. Restore it before giving it out.`);
    }
    await this.assertActorCanAdministerRole(tenantId, actorId, roleKey);
    const permissions = await this.rolePermissions(role.id);
    await this.assertWithinCeiling(tenantId, actorId, permissions, role.name);

    if (roleKey === TENANT_ROOT_ROLE || permissions.some(isSensitive)) {
      await this.stepUp.require(actorId, password, {
        tenantId,
        what: channel === 'invite' ? `invite someone as ${role.name}` : `give ${role.name}`,
      });
    }
    return role;
  }

  /**
   * The actor must hold every permission in `permissions`: a Director with
   * `user-management:manage` but only `finance:view` cannot make someone a
   * Bursar. Checked against fresh grants, not the cache.
   */
  async assertWithinCeiling(
    tenantId: string,
    actorId: string,
    permissions: string[],
    what: string,
  ): Promise<void> {
    this.invalidate(actorId);
    const actor = await this.getAccess(actorId, tenantId);
    const beyond = permissions.filter((p) => !holds(actor.granted, p));
    if (beyond.length > 0) {
      throw new ForbiddenException({
        code: 'BEYOND_YOUR_ACCESS',
        reason: 'role',
        missing: beyond,
        message: `${what} includes access you don't have yourself (${beyond
          .slice(0, 3)
          .map(describePermission)
          .join(', ')}${beyond.length > 3 ? ', …' : ''}). Only someone who has it can hand it out.`,
      });
    }
  }

  async assignRole(
    tenantId: string,
    actorId: string,
    userId: string,
    roleKey: string,
    password?: string,
  ): Promise<{ roles: string[] }> {
    assertNotSelf(actorId, userId);
    const role = await this.assertCanGrant(tenantId, actorId, roleKey, password, 'grant');
    const user = await this.findMember(tenantId, userId);

    const existing = await this.prisma.userRole.findFirst({
      where: { userId, roleId: role.id, tenantId },
      select: { id: true },
    });
    if (!existing) {
      await this.prisma.userRole.create({
        data: { userId, roleId: role.id, tenantId },
      });
    }

    void this.auditService.record({
      action: 'ROLE_ASSIGNED',
      tenantId,
      actorId,
      resourceType: 'user',
      resourceId: userId,
      metadata: { roleKey, roleVersion: role.version, targetEmail: user.email },
      summary: `${role.name} given to ${user.email}`,
      // The tenant root grants full control of a school — always alert.
      critical: roleKey === TENANT_ROOT_ROLE,
    });

    this.invalidate(userId);
    return { roles: (await this.getAccess(userId, tenantId)).roles };
  }

  /** Would removing/deactivating this user leave the school without a root? */
  async isLastOrgAdmin(tenantId: string, userId: string): Promise<boolean> {
    const holdsRoot = await this.prisma.userRole.count({
      where: { userId, tenantId, role: { key: TENANT_ROOT_ROLE } },
    });
    if (holdsRoot === 0) {
      return false;
    }
    // Roots who can still act: active account, active membership.
    const totalRoots = await this.prisma.userRole.count({
      where: {
        tenantId,
        role: { key: TENANT_ROOT_ROLE },
        user: {
          deletedAt: null,
          isActive: true,
          memberships: { some: { tenantId, isActive: true, removedAt: null } },
        },
      },
    });
    return totalRoots <= 1;
  }

  /** The user, if they are a current member of the school. */
  private async findMember(tenantId: string, userId: string) {
    const user = await this.prisma.user.findFirst({
      where: {
        id: userId,
        deletedAt: null,
        memberships: { some: { tenantId, removedAt: null } },
      },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return user;
  }

  async removeRole(
    tenantId: string,
    actorId: string,
    userId: string,
    roleKey: string,
  ): Promise<{ roles: string[] }> {
    assertNotSelf(actorId, userId);
    await this.assertActorCanAdministerRole(tenantId, actorId, roleKey);

    if (roleKey === TENANT_ROOT_ROLE && (await this.isLastOrgAdmin(tenantId, userId))) {
      throw new ForbiddenException({
        code: 'LAST_ADMIN',
        message: `A school must keep at least one ${TENANT_ROOT_ROLE}. Give the role to someone else first.`,
      });
    }

    const user = await this.findMember(tenantId, userId);
    const role = await this.resolveRole(tenantId, roleKey);
    // Taking a role away is held to the same ceiling as giving it: a Director
    // cannot strip the Bursar of finance they don't run themselves.
    await this.assertWithinCeiling(
      tenantId,
      actorId,
      await this.rolePermissions(role.id),
      role.name,
    );

    const deleted = await this.prisma.userRole.deleteMany({
      where: { userId, roleId: role.id, tenantId },
    });
    if (deleted.count === 0) {
      throw new BadRequestException(`User does not have the '${roleKey}' role`);
    }

    void this.auditService.record({
      action: 'ROLE_REMOVED',
      tenantId,
      actorId,
      resourceType: 'user',
      resourceId: userId,
      metadata: { roleKey, roleVersion: role.version, targetEmail: user.email },
      summary: `${role.name} removed from ${user.email}`,
      critical: roleKey === TENANT_ROOT_ROLE,
    });

    this.invalidate(userId);
    return { roles: (await this.getAccess(userId, tenantId)).roles };
  }

  /**
   * ORGANIZATION_ADMIN is the tenant root. Granting/revoking it requires the
   * actor to already hold it (or be platform SUPER_ADMIN) — checked uncached
   * so a just-revoked admin can't ride the permission cache.
   */
  private async assertActorCanAdministerRole(
    tenantId: string,
    actorId: string,
    roleKey: string,
  ): Promise<void> {
    if (roleKey !== ROLE_KEYS.ORGANIZATION_ADMIN) {
      return;
    }
    const [isOrgAdmin, isSuperAdmin] = await Promise.all([
      this.holdsRole(actorId, ROLE_KEYS.ORGANIZATION_ADMIN, tenantId),
      this.holdsRole(actorId, ROLE_KEYS.SUPER_ADMIN, null),
    ]);
    if (!isOrgAdmin && !isSuperAdmin) {
      throw new ForbiddenException({
        code: 'ROOT_ROLE',
        message: `Only an ${ROLE_KEYS.ORGANIZATION_ADMIN} or platform administrator can grant or revoke ${ROLE_KEYS.ORGANIZATION_ADMIN}`,
      });
    }
  }

  /**
   * Does the user hold the role key in this school (tenantId) or as a
   * platform grant (null)? Uncached, for critical checks.
   */
  async holdsRole(userId: string, roleKey: string, tenantId: string | null): Promise<boolean> {
    const count = await this.prisma.userRole.count({
      where: { userId, tenantId, role: { key: roleKey } },
    });
    return count > 0;
  }

  // ── Platform (SUPER_ADMIN) role administration ────────────────────────────

  /**
   * Platform (SUPER_ADMIN) view: every SYSTEM role with its permissions and
   * platform-wide assignment counts — includes SUPER_ADMIN itself.
   */
  async listSystemRoles() {
    const roles = await this.prisma.role.findMany({
      where: { tenantId: null },
      include: {
        permissions: { include: { permission: true } },
        _count: { select: { users: true } },
      },
      orderBy: { key: 'asc' },
    });

    return roles.map((role) => ({
      key: role.key,
      name: role.name,
      assignedUsers: role._count.users,
      permissions: role.permissions
        .map((rp) => `${rp.permission.module}:${rp.permission.action}`)
        .sort(),
    }));
  }

  /**
   * Platform (SUPER_ADMIN) edit: replace a SYSTEM role's permission set.
   * Affects every school that has not shadowed the role with its own clone.
   */
  async updateSystemRolePermissions(
    roleKey: string,
    permissionKeys: string[],
    actorId: string,
    ip?: string,
  ) {
    if (PERMISSION_LOCKED_ROLE_KEYS.includes(roleKey)) {
      throw new ForbiddenException(`Permissions for '${roleKey}' are locked and cannot be edited`);
    }

    const role = await this.prisma.role.findFirst({
      where: { key: roleKey, tenantId: null },
      include: {
        permissions: { include: { permission: true } },
        _count: { select: { users: true } },
      },
    });
    if (!role) {
      throw new NotFoundException(`System role '${roleKey}' does not exist`);
    }

    const requested = [...new Set(permissionKeys)];
    const catalog = await this.prisma.permission.findMany();
    const idByKey = new Map(catalog.map((p) => [`${p.module}:${p.action}`, p.id]));
    const unknown = requested.filter((key) => !idByKey.has(key));
    if (unknown.length > 0) {
      throw new BadRequestException(`Unknown permissions: ${unknown.join(', ')}`);
    }

    const current = new Set(
      role.permissions.map((rp) => `${rp.permission.module}:${rp.permission.action}`),
    );
    const added = requested.filter((key) => !current.has(key));
    const removed = [...current].filter((key) => !requested.includes(key));

    await this.prisma.$transaction([
      this.prisma.rolePermission.deleteMany({ where: { roleId: role.id } }),
      this.prisma.rolePermission.createMany({
        data: requested.map((key) => ({
          roleId: role.id,
          // Validated above — every requested key resolves to an id.
          permissionId: idByKey.get(key) as string,
        })),
      }),
      this.prisma.role.update({ where: { id: role.id }, data: { version: { increment: 1 } } }),
    ]);

    // A system role edit touches every holder across all schools.
    this.invalidateAll();

    void this.auditService.record({
      action: 'SYSTEM_ROLE_PERMISSIONS_UPDATED',
      actorId,
      resourceType: 'role',
      resourceId: role.id,
      metadata: { roleKey, added, removed, total: requested.length, version: role.version + 1 },
      ip,
      summary: `${roleKey} permissions updated platform-wide (+${added.length} / -${removed.length}, now ${requested.length})`,
      critical: true,
    });

    return {
      key: role.key,
      name: role.name,
      assignedUsers: role._count.users,
      permissions: [...requested].sort(),
    };
  }

  /** The platform permission catalog, grouped by module. */
  async listPermissionCatalog() {
    const permissions = await this.prisma.permission.findMany({
      orderBy: [{ module: 'asc' }, { action: 'asc' }],
    });
    const grouped: Record<string, string[]> = {};
    for (const permission of permissions) {
      (grouped[permission.module] ??= []).push(permission.action);
    }
    return grouped;
  }
}

/** `module:manage` satisfies any action on that module. */
export function holds(set: Set<string>, required: string): boolean {
  if (set.has(required)) return true;
  return set.has(`${required.split(':')[0]}:manage`);
}

/** Nobody changes their own roles: a second person always makes that change. */
function assertNotSelf(actorId: string, userId: string): void {
  if (actorId === userId) {
    throw new ForbiddenException({
      code: 'SELF_ROLE_CHANGE',
      message: "You can't change your own roles. Ask another school administrator.",
    });
  }
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
