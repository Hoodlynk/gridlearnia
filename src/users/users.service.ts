import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { DbScopes } from '../prisma/db-scope';
import { PrismaService } from '../prisma/prisma.service';
import { TENANT_ROOT_ROLE } from '../rbac/rbac.constants';
import { RbacService } from '../rbac/rbac.service';
import { ListUsersQueryDto } from './dto/list-users-query.dto';
import { UpdateUserDto } from './dto/update-user.dto';

// Never expose passwordHash — select the safe columns explicitly. Roles and
// the active flag are this school's (a person may belong to several).
const userSelect = (tenantId: string) =>
  ({
    id: true,
    email: true,
    firstName: true,
    lastName: true,
    phone: true,
    avatarUrl: true,
    isActive: true,
    emailVerified: true,
    lastLoginAt: true,
    createdAt: true,
    updatedAt: true,
    userRoles: {
      where: { tenantId },
      select: { role: { select: { key: true, name: true } } },
    },
    memberships: {
      where: { tenantId },
      select: { isActive: true },
    },
  }) satisfies Prisma.UserSelect;

type UserRow = Prisma.UserGetPayload<{ select: ReturnType<typeof userSelect> }>;

const toUserDto =
  (tenantId: string) =>
  ({ userRoles, memberships, isActive, ...user }: UserRow) => ({
    ...user,
    tenantId,
    // Active here = the account is active AND this school has not switched
    // the member off.
    isActive: isActive && (memberships[0]?.isActive ?? false),
    roles: userRoles.map((ur) => ur.role.key),
  });

const currentMember = (tenantId: string) => ({
  memberships: { some: { tenantId, removedAt: null } },
});

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbacService: RbacService,
  ) {}

  async findAll(tenantId: string, query: ListUsersQueryDto) {
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      ...currentMember(tenantId),
      ...(query.role
        ? { userRoles: { some: { tenantId, role: { key: query.role } } } }
        : {}),
    };

    // Promise.all, not $transaction: two independent reads don't need
    // BEGIN/COMMIT round-trips (expensive against a remote DB).
    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: userSelect(tenantId),
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      users: users.map(toUserDto(tenantId)),
      pagination: {
        page: query.page,
        pageSize: query.pageSize,
        total,
        totalPages: Math.ceil(total / query.pageSize),
      },
    };
  }

  async findOne(tenantId: string, id: string) {
    const user = await this.prisma.user.findFirst({
      where: { id, deletedAt: null, ...currentMember(tenantId) },
      select: userSelect(tenantId),
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    return toUserDto(tenantId)(user);
  }

  async update(tenantId: string, id: string, dto: UpdateUserDto) {
    await this.findOne(tenantId, id);
    const { isActive, ...profile } = dto;

    if (
      isActive === false &&
      (await this.rbacService.isLastOrgAdmin(tenantId, id))
    ) {
      throw new ForbiddenException(
        `The last ${TENANT_ROOT_ROLE} of the school cannot be deactivated`,
      );
    }

    if (Object.keys(profile).length > 0) {
      // A person's name and phone are theirs, not one school's: a school may
      // edit them only for someone who belongs to no other school.
      const elsewhere = await DbScopes.asPlatform('other-school membership check', () =>
        this.prisma.membership.count({
          where: { userId: id, removedAt: null, tenantId: { not: tenantId } },
        }),
      );
      if (elsewhere > 0) {
        throw new ForbiddenException(
          'This person also belongs to another school, so only they can change their profile',
        );
      }
      await this.prisma.user.update({ where: { id }, data: profile });
    }

    if (isActive !== undefined) {
      // The school's own switch: it never disables the person's account.
      await this.prisma.membership.update({
        where: { userId_tenantId: { userId: id, tenantId } },
        data: { isActive },
      });
      this.rbacService.invalidate(id);
    }

    return this.findOne(tenantId, id);
  }

  /**
   * Remove someone from this school. Their account lives on (they may belong
   * to other schools, or be invited back); this school's roles and their
   * sessions in it end now. The membership row is kept, marked removed, so
   * the school still sees who created its past records.
   */
  async remove(tenantId: string, id: string) {
    await this.findOne(tenantId, id);

    if (await this.rbacService.isLastOrgAdmin(tenantId, id)) {
      throw new ForbiddenException(
        `The last ${TENANT_ROOT_ROLE} of the school cannot be removed`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.membership.update({
        where: { userId_tenantId: { userId: id, tenantId } },
        data: { removedAt: new Date(), isActive: false },
      });
      await tx.userRole.deleteMany({ where: { userId: id, tenantId } });
      await tx.refreshToken.updateMany({
        where: { userId: id, tenantId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'removed_from_school' },
      });
    });

    // If this was their default school, point them at another (or none).
    await DbScopes.asPlatform('default school after removal', async () => {
      const user = await this.prisma.user.findUnique({ where: { id }, select: { tenantId: true } });
      if (user?.tenantId === tenantId) {
        const next = await this.prisma.membership.findFirst({
          where: { userId: id, removedAt: null, isActive: true },
          orderBy: { createdAt: 'asc' },
          select: { tenantId: true },
        });
        await this.prisma.user.update({
          where: { id },
          data: { tenantId: next?.tenantId ?? null },
        });
      }
    });
    this.rbacService.invalidate(id);

    return { deleted: true };
  }
}
