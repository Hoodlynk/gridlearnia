import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  PERMISSION_LOCKED_ROLE_KEYS,
  ROLE_KEYS,
  TENANT_ROOT_ROLE,
  UNASSIGNABLE_ROLE_KEYS,
} from './rbac.constants';

export interface UserAccess {
  roles: string[]; // role keys
  permissions: Set<string>; // "module:action"
}

interface CacheEntry extends UserAccess {
  expiresAt: number;
}

const CACHE_TTL_MS = 60_000;

@Injectable()
export class RbacService {
  // Per-process cache. TODO: move to Redis when scaling past one instance
  // so role revocation propagates across dynos within the TTL.
  private readonly cache = new Map<string, CacheEntry>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  /**
   * Resolve a user's role keys + flattened permission set in one school
   * (cached ~60s). Grants are per school, so the same person can be a
   * TEACHER in one school and a PARENT in another; platform grants
   * (SUPER_ADMIN, tenantId null) apply everywhere. tenantId null = platform
   * grants only.
   */
  async getAccess(userId: string, tenantId: string | null): Promise<UserAccess> {
    const cacheKey = `${userId}|${tenantId ?? '-'}`;
    const hit = this.cache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return hit;
    }

    const assignments = await this.prisma.userRole.findMany({
      where: {
        userId,
        OR: [{ tenantId: null }, ...(tenantId ? [{ tenantId }] : [])],
      },
      include: {
        role: {
          include: { permissions: { include: { permission: true } } },
        },
      },
    });

    const roles: string[] = [];
    const permissions = new Set<string>();
    for (const assignment of assignments) {
      roles.push(assignment.role.key);
      for (const rp of assignment.role.permissions) {
        permissions.add(`${rp.permission.module}:${rp.permission.action}`);
      }
    }

    const entry: CacheEntry = {
      roles,
      permissions,
      expiresAt: Date.now() + CACHE_TTL_MS,
    };
    this.cache.set(cacheKey, entry);
    return entry;
  }

  /** `module:manage` satisfies any action on that module. */
  can(access: UserAccess, required: string): boolean {
    if (access.permissions.has(required)) {
      return true;
    }
    const module = required.split(':')[0];
    return access.permissions.has(`${module}:manage`);
  }

  /** Drop a user's cached access in every school. */
  invalidate(userId: string): void {
    const prefix = `${userId}|`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
  }

  /** Drop every cached access set — for changes that affect many users. */
  invalidateAll(): void {
    this.cache.clear();
  }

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

  async assignRole(
    tenantId: string,
    actorId: string,
    userId: string,
    roleKey: string,
  ): Promise<{ roles: string[] }> {
    if (UNASSIGNABLE_ROLE_KEYS.includes(roleKey)) {
      throw new ForbiddenException(`Role '${roleKey}' cannot be assigned`);
    }

    await this.assertActorCanAdministerRole(tenantId, actorId, roleKey);

    const user = await this.findMember(tenantId, userId);
    const role = await this.resolveRole(tenantId, roleKey);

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
      metadata: { roleKey, targetEmail: user.email },
      summary: `${roleKey} assigned to ${user.email}`,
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
    await this.assertActorCanAdministerRole(tenantId, actorId, roleKey);

    if (
      roleKey === TENANT_ROOT_ROLE &&
      (await this.isLastOrgAdmin(tenantId, userId))
    ) {
      throw new ForbiddenException(
        `Cannot remove the last ${TENANT_ROOT_ROLE} of the school`,
      );
    }

    const user = await this.findMember(tenantId, userId);

    const role = await this.resolveRole(tenantId, roleKey);
    const deleted = await this.prisma.userRole.deleteMany({
      where: { userId, roleId: role.id, tenantId },
    });
    if (deleted.count === 0) {
      throw new BadRequestException(
        `User does not have the '${roleKey}' role`,
      );
    }

    void this.auditService.record({
      action: 'ROLE_REMOVED',
      tenantId,
      actorId,
      resourceType: 'user',
      resourceId: userId,
      metadata: { roleKey, targetEmail: user.email },
      summary: `${roleKey} removed from ${user.email}`,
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
      throw new ForbiddenException(
        `Only an ${ROLE_KEYS.ORGANIZATION_ADMIN} or platform administrator can grant or revoke ${ROLE_KEYS.ORGANIZATION_ADMIN}`,
      );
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

  /** Roles visible to a tenant: system roles (minus platform ones) + its own. */
  async listRoles(tenantId: string) {
    const roles = await this.prisma.role.findMany({
      where: {
        key: { notIn: UNASSIGNABLE_ROLE_KEYS },
        OR: [{ tenantId: null }, { tenantId }],
      },
      include: {
        permissions: { include: { permission: true } },
        // Count this school's grants only: a system role is shared by every
        // school, and other schools' headcounts are none of this one's business.
        _count: { select: { users: { where: { tenantId } } } },
      },
      orderBy: [{ isSystem: 'desc' }, { key: 'asc' }],
    });

    return roles.map((role) => ({
      key: role.key,
      name: role.name,
      isSystem: role.isSystem,
      custom: role.tenantId !== null,
      assignedUsers: role._count.users,
      permissions: role.permissions.map(
        (rp) => `${rp.permission.module}:${rp.permission.action}`,
      ),
    }));
  }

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
      throw new ForbiddenException(
        `Permissions for '${roleKey}' are locked and cannot be edited`,
      );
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
    const idByKey = new Map(
      catalog.map((p) => [`${p.module}:${p.action}`, p.id]),
    );
    const unknown = requested.filter((key) => !idByKey.has(key));
    if (unknown.length > 0) {
      throw new BadRequestException(
        `Unknown permissions: ${unknown.join(', ')}`,
      );
    }

    const current = new Set(
      role.permissions.map(
        (rp) => `${rp.permission.module}:${rp.permission.action}`,
      ),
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
    ]);

    // A system role edit touches every holder across all schools.
    this.invalidateAll();

    void this.auditService.record({
      action: 'SYSTEM_ROLE_PERMISSIONS_UPDATED',
      actorId,
      resourceType: 'role',
      resourceId: role.id,
      metadata: { roleKey, added, removed, total: requested.length },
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
