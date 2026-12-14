import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role, RoleScope } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateRoleDto, UpdateRoleDto } from './dto/roles.dto';
import {
  describePermission,
  isKnownPermission,
  isSensitive,
  permissionCatalogue,
  withNeeds,
} from './permission-catalogue';
import { holds, RbacService } from './rbac.service';
import {
  PERMISSION_LOCKED_ROLE_KEYS,
  PORTAL_ROLE_KEYS,
  UNASSIGNABLE_ROLE_KEYS,
} from './rbac.constants';
import { StepUpService } from './step-up.service';

/** How often a school should look over who has access. */
const REVIEW_EVERY_DAYS = 90;

/** Roles that never form a ceiling for what a school may grant. */
const NOT_A_CEILING = [...PERMISSION_LOCKED_ROLE_KEYS, ...PORTAL_ROLE_KEYS];

export interface AccessReviewRow {
  userId: string;
  name: string;
  email: string;
  active: boolean;
  lastLoginAt: Date | null;
  joinedAt: Date;
  roles: { key: string; name: string }[];
  sensitive: string[];
}

/**
 * A school's roles: the seeded system roles, the school's edited copies of
 * them, and roles the school made itself. Every change is held to the
 * actor's own access (no one hands out more than they have), sensitive
 * additions ask for their password, and each change is audited with the
 * permissions added and removed.
 */
@Injectable()
export class RolesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbac: RbacService,
    private readonly stepUp: StepUpService,
    private readonly audit: AuditService,
  ) {}

  catalogue() {
    return permissionCatalogue();
  }

  /** Roles a school sees: its own, then system roles it hasn't replaced. */
  async list(tenantId: string) {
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
      orderBy: [{ isSystem: 'desc' }, { name: 'asc' }],
    });

    const own = new Set(roles.filter((r) => r.tenantId).map((r) => r.key));
    return roles
      .filter((role) => role.tenantId !== null || !own.has(role.key))
      .map((role) => {
        const permissions = role.permissions
          .map((rp) => `${rp.permission.module}:${rp.permission.action}`)
          .sort();
        return {
          key: role.key,
          name: role.name,
          description: role.description,
          // system: seeded, unchanged; edited: the school's copy of a system role;
          // custom: made by the school.
          kind: role.tenantId === null ? 'system' : role.basedOn === role.key ? 'edited' : 'custom',
          basedOn: role.basedOn,
          scope: role.scope,
          locked: PERMISSION_LOCKED_ROLE_KEYS.includes(role.key),
          archived: role.archivedAt !== null,
          version: role.version,
          assignedUsers: role._count.users,
          permissions,
          sensitive: permissions.filter(isSensitive),
        };
      });
  }

  async create(tenantId: string, actorId: string, dto: CreateRoleDto) {
    let base: Role | null = null;
    if (dto.basedOn) {
      base = await this.rbac.resolveRole(tenantId, dto.basedOn);
      if (UNASSIGNABLE_ROLE_KEYS.includes(base.key)) {
        throw new BadRequestException(`A role can't be based on ${base.name}`);
      }
    }
    const requested = dto.permissions ?? (base ? await this.rbac.rolePermissions(base.id) : []);
    const permissions = await this.validate(tenantId, actorId, requested, dto.name);
    if (permissions.length === 0) {
      throw new BadRequestException('Choose at least one thing this role can do');
    }
    if (permissions.some(isSensitive)) {
      await this.stepUp.require(actorId, dto.password, { tenantId, what: `create ${dto.name}` });
    }

    const key = await this.freeKey(tenantId, dto.name);
    const ids = await this.permissionIds(permissions);
    const role = await this.prisma.role.create({
      data: {
        tenantId,
        key,
        name: dto.name.trim(),
        description: dto.description?.trim() || null,
        basedOn: base?.key ?? null,
        scope: dto.scope ?? base?.scope ?? RoleScope.SCHOOL,
        isSystem: false,
        createdById: actorId,
        permissions: { create: ids.map((permissionId) => ({ permissionId })) },
      },
    });

    void this.audit.record({
      action: 'ROLE_CREATED',
      tenantId,
      actorId,
      resourceType: 'role',
      resourceId: role.id,
      metadata: { key, basedOn: role.basedOn, permissions, scope: role.scope, version: 1 },
      summary: `Role "${role.name}" created with ${permissions.length} permissions`,
      critical: permissions.some(isSensitive),
    });
    return this.one(tenantId, key);
  }

  /**
   * Edit a role. A system role is copied for this school on its first edit
   * (other schools keep the default) and this school's holders move to the
   * copy, in one transaction.
   */
  async update(tenantId: string, actorId: string, key: string, dto: UpdateRoleDto) {
    if (PERMISSION_LOCKED_ROLE_KEYS.includes(key) || UNASSIGNABLE_ROLE_KEYS.includes(key)) {
      throw new ForbiddenException({
        code: 'ROLE_LOCKED',
        message: 'This role is fixed and cannot be edited.',
      });
    }
    let role = await this.rbac.resolveRole(tenantId, key);
    await this.assertNotHolder(tenantId, actorId, role);

    const current = await this.rbac.rolePermissions(role.id);
    const next =
      dto.permissions !== undefined
        ? await this.validate(tenantId, actorId, dto.permissions, role.name)
        : current;
    if (next.length === 0) {
      throw new BadRequestException('A role must be able to do at least one thing');
    }
    const added = next.filter((p) => !current.includes(p));
    const removed = current.filter((p) => !next.includes(p));
    // Removals are held to the same ceiling as additions.
    await this.rbac.assertWithinCeiling(tenantId, actorId, removed, role.name);
    if (added.some(isSensitive)) {
      await this.stepUp.require(actorId, dto.password, { tenantId, what: `change ${role.name}` });
    }

    const ids = await this.permissionIds(next);
    role = await this.prisma.$transaction(async (tx) => {
      let target = role;
      if (role.tenantId === null) {
        target = await tx.role.create({
          data: {
            tenantId,
            key: role.key,
            name: role.name,
            description: role.description,
            basedOn: role.key,
            scope: role.scope,
            isSystem: false,
            version: role.version,
            createdById: actorId,
          },
        });
        await tx.userRole.updateMany({
          where: { tenantId, roleId: role.id },
          data: { roleId: target.id },
        });
      }
      await tx.rolePermission.deleteMany({ where: { roleId: target.id } });
      await tx.rolePermission.createMany({
        data: ids.map((permissionId) => ({ roleId: target.id, permissionId })),
      });
      return tx.role.update({
        where: { id: target.id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.description !== undefined ? { description: dto.description.trim() || null } : {}),
          ...(dto.scope !== undefined ? { scope: dto.scope } : {}),
          ...(added.length || removed.length ? { version: { increment: 1 } } : {}),
        },
      });
    });
    this.rbac.invalidateAll();

    void this.audit.record({
      action: 'ROLE_UPDATED',
      tenantId,
      actorId,
      resourceType: 'role',
      resourceId: role.id,
      metadata: { key, added, removed, scope: role.scope, version: role.version },
      summary: `Role "${role.name}" changed (+${added.length} / -${removed.length}), now version ${role.version}`,
      critical: added.some(isSensitive),
    });
    return this.one(tenantId, key);
  }

  /** Put an edited system role back to the default for everyone holding it here. */
  async reset(tenantId: string, actorId: string, key: string) {
    const own = await this.prisma.role.findFirst({ where: { tenantId, key } });
    const system = await this.prisma.role.findFirst({ where: { tenantId: null, key } });
    if (!own || !system) {
      throw new BadRequestException('Only an edited system role can be reset');
    }
    await this.assertNotHolder(tenantId, actorId, own);
    const ownPermissions = await this.rbac.rolePermissions(own.id);
    const systemPermissions = await this.rbac.rolePermissions(system.id);
    const changed = [
      ...ownPermissions.filter((p) => !systemPermissions.includes(p)),
      ...systemPermissions.filter((p) => !ownPermissions.includes(p)),
    ];
    await this.rbac.assertWithinCeiling(tenantId, actorId, changed, own.name);

    await this.prisma.$transaction([
      this.prisma.userRole.updateMany({
        where: { tenantId, roleId: own.id },
        data: { roleId: system.id },
      }),
      this.prisma.role.delete({ where: { id: own.id } }),
    ]);
    this.rbac.invalidateAll();

    void this.audit.record({
      action: 'ROLE_RESET',
      tenantId,
      actorId,
      resourceType: 'role',
      resourceId: system.id,
      metadata: { key, changed },
      summary: `Role "${system.name}" put back to the default`,
    });
    return this.one(tenantId, key);
  }

  /** Archive a school's own role: holders keep it on record but it grants nothing. */
  async setArchived(tenantId: string, actorId: string, key: string, archived: boolean) {
    const role = await this.prisma.role.findFirst({ where: { tenantId, key } });
    if (!role || role.basedOn === role.key) {
      throw new BadRequestException(
        'Only roles your school created can be archived. Reset an edited system role instead.',
      );
    }
    await this.assertNotHolder(tenantId, actorId, role);
    await this.rbac.assertWithinCeiling(
      tenantId,
      actorId,
      await this.rbac.rolePermissions(role.id),
      role.name,
    );
    await this.prisma.role.update({
      where: { id: role.id },
      data: { archivedAt: archived ? new Date() : null },
    });
    this.rbac.invalidateAll();

    void this.audit.record({
      action: archived ? 'ROLE_ARCHIVED' : 'ROLE_RESTORED',
      tenantId,
      actorId,
      resourceType: 'role',
      resourceId: role.id,
      metadata: { key },
      summary: `Role "${role.name}" ${archived ? 'archived' : 'restored'}`,
    });
    return this.one(tenantId, key);
  }

  /** Why someone can or can't do something: their roles, the module switch, their scope. */
  async explain(tenantId: string, userId: string, permission: string) {
    if (!isKnownPermission(permission)) {
      throw new BadRequestException(`Unknown permission '${permission}'`);
    }
    const member = await this.prisma.membership.findFirst({
      where: { tenantId, userId, removedAt: null },
      select: { isActive: true },
    });
    if (!member) throw new NotFoundException('User not found');

    this.rbac.invalidate(userId);
    const access = await this.rbac.getAccess(userId, tenantId);
    const decision = this.rbac.decide(access, [permission]);
    const assignments = await this.prisma.userRole.findMany({
      where: { userId, tenantId },
      include: { role: { include: { permissions: { include: { permission: true } } } } },
    });
    const via = assignments
      .filter(({ role }) => !role.archivedAt && !PORTAL_ROLE_KEYS.includes(role.key))
      .filter(({ role }) =>
        holds(
          new Set(role.permissions.map((rp) => `${rp.permission.module}:${rp.permission.action}`)),
          permission,
        ),
      )
      .map(({ role }) => ({ key: role.key, name: role.name, scope: role.scope }));
    const module = permission.split(':')[0];

    return {
      permission,
      description: describePermission(permission),
      allowed: decision.allowed && member.isActive,
      reason: !member.isActive ? 'suspended' : (decision.reason ?? null),
      moduleOn: !access.offModules.has(module),
      via,
      // 'teaching': only their own classes and subjects for writes in exams,
      // report cards and attendance.
      reach: via.length === 0 ? null : access.wide.has(module) ? 'school' : 'teaching',
      roles: access.roles,
    };
  }

  /** Everyone in the school with their roles and the sensitive access they hold. */
  async review(tenantId: string) {
    const [members, tenant] = await Promise.all([
      this.prisma.membership.findMany({
        where: { tenantId, removedAt: null, user: { deletedAt: null } },
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              isActive: true,
              lastLoginAt: true,
              userRoles: {
                where: { tenantId },
                include: {
                  role: { include: { permissions: { include: { permission: true } } } },
                },
              },
            },
          },
        },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.tenant.findUnique({ where: { id: tenantId }, select: { settings: true } }),
    ]);

    const rows: AccessReviewRow[] = members
      .map(({ user, isActive, createdAt }) => {
        const roles = user.userRoles
          .map(({ role }) => role)
          .filter((role) => !role.archivedAt && !PORTAL_ROLE_KEYS.includes(role.key));
        const sensitive = new Set<string>();
        for (const role of roles) {
          for (const rp of role.permissions) {
            const key = `${rp.permission.module}:${rp.permission.action}`;
            if (isSensitive(key)) sensitive.add(key);
          }
        }
        return {
          userId: user.id,
          name: [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email,
          email: user.email,
          active: isActive && user.isActive,
          lastLoginAt: user.lastLoginAt,
          joinedAt: createdAt,
          roles: roles.map((role) => ({ key: role.key, name: role.name })),
          sensitive: [...sensitive].sort(),
        };
      })
      // Portal accounts (guardians, students) hold no roles: not part of a staff review.
      .filter((row) => row.roles.length > 0);

    const last = reviewState(tenant?.settings);
    const dueAt = last.completedAt
      ? new Date(new Date(last.completedAt).getTime() + REVIEW_EVERY_DAYS * 86_400_000)
      : null;
    return {
      rows,
      lastReviewedAt: last.completedAt,
      lastReviewedBy: last.by,
      dueAt,
      due: !dueAt || dueAt.getTime() < Date.now(),
      everyDays: REVIEW_EVERY_DAYS,
    };
  }

  /** The review as a CSV for the school's records. */
  async reviewCsv(tenantId: string): Promise<string> {
    const { rows } = await this.review(tenantId);
    const lines = [
      ['Name', 'Email', 'Active', 'Roles', 'Sensitive access', 'Last sign-in', 'Joined'],
      ...rows.map((row) => [
        row.name,
        row.email,
        row.active ? 'Yes' : 'No',
        row.roles.map((role) => role.name).join('; '),
        row.sensitive.map(describePermission).join('; '),
        row.lastLoginAt ? row.lastLoginAt.toISOString().slice(0, 10) : 'Never',
        row.joinedAt.toISOString().slice(0, 10),
      ]),
    ];
    return lines.map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
  }

  /** Record that someone looked over everyone's access today. */
  async completeReview(tenantId: string, actorId: string) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { settings: true },
    });
    const all = (tenant?.settings as Record<string, unknown> | null) ?? {};
    const completedAt = new Date().toISOString();
    await this.prisma.tenant.update({
      where: { id: tenantId },
      data: {
        settings: {
          ...all,
          accessReview: { completedAt, by: actorId },
        } as unknown as Prisma.InputJsonValue,
      },
    });
    const { rows } = await this.review(tenantId);
    void this.audit.record({
      action: 'ACCESS_REVIEW_COMPLETED',
      tenantId,
      actorId,
      resourceType: 'tenant',
      resourceId: tenantId,
      metadata: {
        people: rows.length,
        withSensitive: rows.filter((r) => r.sensitive.length > 0).length,
      },
      summary: `Access review completed for ${rows.length} people`,
    });
    return this.review(tenantId);
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async one(tenantId: string, key: string) {
    const roles = await this.list(tenantId);
    const role = roles.find((r) => r.key === key);
    if (!role) throw new NotFoundException(`Role '${key}' does not exist`);
    return role;
  }

  /**
   * Known permissions, with their implied `view`s, within the platform's
   * ceiling (only what some staff role may hold) and the actor's own access.
   */
  private async validate(
    tenantId: string,
    actorId: string,
    requested: string[],
    what: string,
  ): Promise<string[]> {
    const unknown = requested.filter((key) => !isKnownPermission(key));
    if (unknown.length > 0) {
      throw new BadRequestException(`Unknown permissions: ${unknown.join(', ')}`);
    }
    const permissions = withNeeds(requested);

    const ceilingRows = await this.prisma.rolePermission.findMany({
      where: { role: { tenantId: null, key: { notIn: NOT_A_CEILING } } },
      include: { permission: true },
    });
    const ceiling = new Set(
      ceilingRows.map((rp) => `${rp.permission.module}:${rp.permission.action}`),
    );
    const outside = permissions.filter((p) => !holds(ceiling, p));
    if (outside.length > 0) {
      throw new BadRequestException(
        `Schools can't give ${outside.map(describePermission).join(', ')} to a role`,
      );
    }

    await this.rbac.assertWithinCeiling(tenantId, actorId, permissions, what);
    return permissions;
  }

  /** You don't edit a role you hold: someone else changes what you can do. */
  private async assertNotHolder(tenantId: string, actorId: string, role: Role): Promise<void> {
    const holds = await this.prisma.userRole.count({
      where: { tenantId, userId: actorId, role: { key: role.key } },
    });
    if (holds > 0) {
      throw new ForbiddenException({
        code: 'SELF_ROLE_CHANGE',
        message: `You hold ${role.name}, so another school administrator has to change it.`,
      });
    }
  }

  private async permissionIds(keys: string[]): Promise<string[]> {
    const rows = await this.prisma.permission.findMany({
      where: {
        OR: keys.map((key) => {
          const [module, action] = key.split(':');
          return { module, action };
        }),
      },
      select: { id: true },
    });
    if (rows.length !== keys.length) {
      throw new BadRequestException('Some permissions are not set up on this server');
    }
    return rows.map((row) => row.id);
  }

  /** SCHOOL_<NAME>, unique within the school and never a system role's key. */
  private async freeKey(tenantId: string, name: string): Promise<string> {
    const slug =
      name
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 36) || 'ROLE';
    const base = `SCHOOL_${slug}`;
    for (let n = 1; n < 50; n++) {
      const key = n === 1 ? base : `${base}_${n}`;
      const taken = await this.prisma.role.count({
        where: { key, OR: [{ tenantId }, { tenantId: null }] },
      });
      if (taken === 0) return key;
    }
    throw new ConflictException('Too many roles with this name');
  }
}

function reviewState(settings: unknown): { completedAt: string | null; by: string | null } {
  const raw = (settings as Record<string, unknown> | null)?.accessReview as
    { completedAt?: string; by?: string } | undefined;
  return { completedAt: raw?.completedAt ?? null, by: raw?.by ?? null };
}

function csvCell(value: string): string {
  // Leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
