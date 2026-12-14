import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Tenant } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { schoolNameKey } from '../common/utils/school-name-key';
import { PrismaService } from '../prisma/prisma.service';
import { QuotaService } from '../quotas/quota.service';
import { PlatformUpdateTenantDto } from './dto/platform-update-tenant.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';
import { isCurrency, isTimeZone } from '../common/locale';
import { MANAGED_SETTINGS_KEYS, mergeTenantSettings } from './tenant-settings';

const platformTenantSelect = {
  id: true,
  name: true,
  subdomain: true,
  tier: true,
  status: true,
  maxUsers: true,
  createdAt: true,
  _count: {
    select: { memberships: { where: { removedAt: null } } },
  },
} satisfies Prisma.TenantSelect;

type PlatformTenantRow = Prisma.TenantGetPayload<{
  select: typeof platformTenantSelect;
}>;

function toPlatformTenant({ _count, ...tenant }: PlatformTenantRow) {
  return { ...tenant, usersCount: _count.memberships };
}

@Injectable()
export class TenantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly quotas: QuotaService,
  ) {}

  async getOverview(tenant: Tenant) {
    const [userCount, projectCount, quota] = await Promise.all([
      this.prisma.membership.count({
        where: { tenantId: tenant.id, removedAt: null },
      }),
      this.prisma.project.count({
        where: { tenantId: tenant.id, deletedAt: null },
      }),
      this.quotas.usage(tenant.id),
    ]);

    return {
      id: tenant.id,
      name: tenant.name,
      subdomain: tenant.subdomain,
      tier: tenant.tier,
      status: tenant.status,
      settings: tenant.settings,
      region: { country: tenant.country, currency: tenant.currency, timezone: tenant.timezone },
      limits: {
        maxUsers: tenant.maxUsers,
        maxStorageGb: tenant.maxStorageGb,
        maxApiCallsPerDay: tenant.maxApiCallsPerDay,
      },
      usage: {
        users: userCount,
        projects: projectCount,
        storageBytes: quota.storage.usedBytes,
        apiCallsToday: quota.apiCalls.today,
        pendingInvitations: quota.users.pendingInvitations,
      },
      // monitor: limits are reported but not enforced yet; enforce: they are.
      quotaMode: quota.mode,
      createdAt: tenant.createdAt,
    };
  }

  /** Platform (SUPER_ADMIN) listing: every school with its user count. */
  async listForPlatform() {
    const tenants = await this.prisma.tenant.findMany({
      where: { deletedAt: null },
      select: platformTenantSelect,
      orderBy: { createdAt: 'desc' },
    });

    return tenants.map(toPlatformTenant);
  }

  /** Platform (SUPER_ADMIN) update: tier, status, or user cap. */
  async updateForPlatform(
    tenantId: string,
    dto: PlatformUpdateTenantDto,
    actorId: string,
    ip?: string,
  ) {
    const existing = await this.prisma.tenant.findFirst({
      where: { id: tenantId, deletedAt: null },
    });
    if (!existing) {
      throw new NotFoundException('School not found');
    }

    const changes: string[] = [];
    if (dto.tier !== undefined && dto.tier !== existing.tier) {
      changes.push(`tier ${existing.tier}→${dto.tier}`);
    }
    if (dto.status !== undefined && dto.status !== existing.status) {
      changes.push(`status ${existing.status}→${dto.status}`);
    }
    if (dto.maxUsers !== undefined && dto.maxUsers !== existing.maxUsers) {
      changes.push(`maxUsers ${existing.maxUsers}→${dto.maxUsers}`);
    }
    if (changes.length === 0) {
      throw new BadRequestException('Nothing to update');
    }

    const updated = await this.prisma.tenant.update({
      where: { id: tenantId },
      data: {
        ...(dto.tier !== undefined ? { tier: dto.tier } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.maxUsers !== undefined ? { maxUsers: dto.maxUsers } : {}),
      },
      select: platformTenantSelect,
    });

    void this.auditService.record({
      action: 'TENANT_UPDATED',
      tenantId,
      actorId,
      resourceType: 'tenant',
      resourceId: tenantId,
      metadata: { changes },
      ip,
      summary: `School ${existing.name} updated: ${changes.join(', ')}`,
      // Losing access to a whole school is always worth an alert.
      critical:
        dto.status === 'SUSPENDED' || dto.status === 'CANCELLED',
    });

    return toPlatformTenant(updated);
  }

  /** Platform (SUPER_ADMIN) delete: soft-deletes the school. */
  async deleteForPlatform(tenantId: string, actorId: string, ip?: string) {
    const existing = await this.prisma.tenant.findFirst({
      where: { id: tenantId, deletedAt: null },
    });
    if (!existing) {
      throw new NotFoundException('School not found');
    }

    const deleted = await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { deletedAt: new Date(), status: 'CANCELLED' },
      select: { id: true, name: true, subdomain: true, deletedAt: true },
    });

    void this.auditService.record({
      action: 'TENANT_DELETED',
      tenantId,
      actorId,
      resourceType: 'tenant',
      resourceId: tenantId,
      metadata: { name: existing.name, subdomain: existing.subdomain },
      ip,
      summary: `School ${existing.name} (${existing.subdomain}) deleted`,
      critical: true,
    });

    return deleted;
  }

  async update(tenantId: string, dto: UpdateTenantDto) {
    // Renames keep the normalized-name uniqueness that creation enforces.
    let nameKey: string | undefined;
    if (dto.name !== undefined) {
      nameKey = schoolNameKey(dto.name);
      if (!nameKey) {
        throw new BadRequestException(
          'School name must contain letters or numbers',
        );
      }
      const taken = await this.prisma.tenant.findFirst({
        where: { nameKey, id: { not: tenantId } },
      });
      if (taken) {
        throw new ConflictException(
          'A school with this name already exists',
        );
      }
    }

    if (dto.currency !== undefined && !isCurrency(dto.currency)) {
      throw new BadRequestException(`"${dto.currency}" is not a currency code`);
    }
    if (dto.timezone !== undefined && !isTimeZone(dto.timezone)) {
      throw new BadRequestException(`"${dto.timezone}" is not a time zone`);
    }

    if (dto.settings !== undefined) {
      const managed = MANAGED_SETTINGS_KEYS.filter((key) => key in dto.settings!);
      if (managed.length > 0) {
        throw new BadRequestException(
          `${managed.join(', ')} ${managed.length === 1 ? 'has' : 'have'} its own settings page and cannot be changed here`,
        );
      }
    }

    const select = {
      id: true,
      name: true,
      subdomain: true,
      tier: true,
      status: true,
      country: true,
      currency: true,
      timezone: true,
      settings: true,
      updatedAt: true,
    } satisfies Prisma.TenantSelect;

    const columns = {
      ...(dto.name !== undefined ? { name: dto.name, nameKey } : {}),
      ...(dto.country !== undefined ? { country: dto.country } : {}),
      ...(dto.currency !== undefined ? { currency: dto.currency } : {}),
      ...(dto.timezone !== undefined ? { timezone: dto.timezone } : {}),
    };
    if (Object.keys(columns).length > 0) {
      await this.prisma.tenant.update({ where: { id: tenantId }, data: columns });
    }
    // Settings are merged key by key: sending one key never wipes the others.
    if (dto.settings !== undefined) {
      await mergeTenantSettings(this.prisma, tenantId, dto.settings);
    }
    return this.prisma.tenant.findUniqueOrThrow({ where: { id: tenantId }, select });
  }
}
