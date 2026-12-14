import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, TenantStatus } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { randomBytes, randomUUID } from 'crypto';
import { gunzipSync, gzipSync } from 'zlib';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import {
  bigIntFields,
  deferredKeys,
  jsonFields,
  modelNamed,
  SCHOOL_DATA,
  userKeys,
  USER_EXPORT_FIELDS,
} from './school-data';

export const EXPORT_FORMAT = 'gridlearnia-school-export';
export const EXPORT_VERSION = 1;
const PAGE = 2_000;
const MAX_EXPORT_BYTES = 512 * 1024 * 1024;
/** Export/restore can be large: give the snapshot transaction room. */
const LONG_TX = { timeout: 10 * 60_000, maxWait: 30_000 };

type Delegate = {
  findMany(args: Record<string, unknown>): Promise<Record<string, unknown>[]>;
  createMany(args: { data: Record<string, unknown>[]; skipDuplicates?: boolean }): Promise<{ count: number }>;
  update(args: { where: Record<string, unknown>; data: Record<string, unknown> }): Promise<unknown>;
  deleteMany(args: { where: Record<string, unknown> }): Promise<{ count: number }>;
};
const delegate = (db: unknown, name: string) => (db as Record<string, Delegate>)[name];
/** JSON has no 64-bit integers: BigInt values travel as strings. */
const bigIntAsString = (_key: string, value: unknown) =>
  typeof value === 'bigint' ? value.toString() : value;

export interface ExportHeader {
  format: typeof EXPORT_FORMAT;
  version: number;
  tenantId: string;
  subdomain: string;
  name: string;
  exportedAt: string;
  counts: Record<string, number>;
}

/**
 * Offboarding a school: export everything it owns, keep it restorable for a
 * retention period after deletion, then purge it (rows and files) for good.
 *
 *   DELETE /platform/tenants/:id           soft delete (existing)
 *   POST   /platform/tenants/:id/export    snapshot → storage, signed URL
 *   POST   /platform/tenants/:id/undelete  undo a soft delete (as SUSPENDED)
 *   POST   /platform/tenants/:id/purge     hard delete after retention + export
 *   POST   /platform/tenants/restore       rebuild a purged school from an export
 */
@Injectable()
export class OffboardingService {
  private readonly logger = new Logger(OffboardingService.name);
  private readonly retentionDays: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    config: ConfigService,
  ) {
    this.retentionDays = config.get<number>('offboarding.retentionDays') ?? 30;
  }

  // ── Export ───────────────────────────────────────────────────────────────

  /**
   * Every row the school owns, as gzipped NDJSON: a header line, then one
   * `{"model":…,"row":…}` line per row, in an order that can be re-inserted.
   * Read in one REPEATABLE READ transaction, so it is a consistent snapshot.
   */
  async buildExport(tenantId: string): Promise<{ header: ExportHeader; archive: Buffer }> {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new NotFoundException('School not found');

    const lines: string[] = [];
    const counts: Record<string, number> = {};
    await this.prisma.$transaction(
      async (tx) => {
        for (const entry of SCHOOL_DATA) {
          let cursor: string | undefined;
          counts[entry.model.name] = 0;
          const idField = entry.model.fields.find((f) => f.isId)?.name;
          for (;;) {
            const rows = await delegate(tx, entry.delegate).findMany({
              where: entry.where(tenantId),
              ...(entry.select ? { select: entry.select } : {}),
              // Stable paging where there is a single id column.
              ...(idField
                ? { orderBy: { [idField]: 'asc' }, take: PAGE, ...(cursor ? { cursor: { [idField]: cursor }, skip: 1 } : {}) }
                : {}),
            });
            for (const row of rows) lines.push(JSON.stringify({ model: entry.model.name, row }, bigIntAsString));
            counts[entry.model.name] += rows.length;
            if (!idField || rows.length < PAGE) break;
            cursor = rows[rows.length - 1][idField] as string;
          }
        }
      },
      { ...LONG_TX, isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );

    const header: ExportHeader = {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      tenantId: tenant.id,
      subdomain: tenant.subdomain,
      name: tenant.name,
      exportedAt: new Date().toISOString(),
      counts,
    };
    const archive = gzipSync(Buffer.from([JSON.stringify(header), ...lines].join('\n'), 'utf8'));
    return { header, archive };
  }

  /** Export and keep the archive (outside the school's folders, so a purge keeps it). */
  async exportToStorage(tenantId: string, actorId: string) {
    const { header, archive } = await this.buildExport(tenantId);
    const key = `${this.exportFolder(tenantId)}${header.exportedAt.replace(/[:.]/g, '-')}.ndjson.gz`;
    await this.storage.putObject(key, archive, 'application/gzip');
    void this.audit.record({
      action: 'TENANT_EXPORTED',
      tenantId,
      actorId,
      resourceType: 'tenant',
      resourceId: tenantId,
      metadata: { key, bytes: archive.length, counts: header.counts },
      summary: `School data exported (${archive.length} bytes)`,
      critical: true,
    });
    const download = await this.storage.presignDownload(key, `${header.subdomain}-export.ndjson.gz`);
    return { key, bytes: archive.length, counts: header.counts, ...download };
  }

  // ── Undo a soft delete ───────────────────────────────────────────────────

  async undelete(tenantId: string, actorId: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant?.deletedAt) throw new NotFoundException('No deleted school with that id');
    // Back as SUSPENDED: reactivating is a separate, deliberate step.
    const restored = await this.prisma.tenant.update({
      where: { id: tenantId },
      data: { deletedAt: null, status: TenantStatus.SUSPENDED },
      select: { id: true, name: true, subdomain: true, status: true },
    });
    void this.audit.record({
      action: 'TENANT_UNDELETED',
      tenantId,
      actorId,
      resourceType: 'tenant',
      resourceId: tenantId,
      summary: `School "${tenant.name}" undeleted (suspended until reactivated)`,
      critical: true,
    });
    return restored;
  }

  // ── Purge ────────────────────────────────────────────────────────────────

  /**
   * Permanently delete a school: every row it owns (FK cascades from the
   * tenant row), its files, and the accounts of people who belonged to no
   * other school. Refused unless the school was soft-deleted at least
   * TENANT_RETENTION_DAYS ago, an export was taken since, and the caller
   * typed the subdomain.
   */
  async purge(tenantId: string, confirmSubdomain: string, actorId: string) {
    const tenant = await this.prisma.tenant.findUnique({ where: { id: tenantId } });
    if (!tenant) throw new NotFoundException('School not found');
    if (confirmSubdomain !== tenant.subdomain) {
      throw new BadRequestException('Type the school’s subdomain to confirm');
    }
    if (!tenant.deletedAt) {
      throw new ConflictException('Delete the school first; purging is only for deleted schools');
    }
    const purgeAfter = new Date(tenant.deletedAt.getTime() + this.retentionDays * 86_400_000);
    if (purgeAfter > new Date()) {
      throw new ConflictException(
        `This school can be purged from ${purgeAfter.toISOString().slice(0, 10)} (${this.retentionDays}-day retention)`,
      );
    }
    const exported = await this.prisma.auditLog.count({
      where: { tenantId, action: 'TENANT_EXPORTED', createdAt: { gte: tenant.deletedAt } },
    });
    if (exported === 0) {
      throw new ConflictException('Export the school first: a purge is irreversible without an export');
    }

    // Files first: if storage fails the rows are still there to retry with.
    let files = 0;
    if (this.storage.isConfigured) {
      for (const prefix of this.storage.tenantPrefixes(tenantId)) {
        files += await this.storage.deletePrefix(prefix);
      }
    }

    const { people } = await this.prisma.$transaction(async (tx) => {
      // People whose only school this is: their account goes with it.
      const onlyHere = await tx.user.findMany({
        where: {
          memberships: { some: { tenantId }, every: { tenantId } },
          userRoles: { none: { tenantId: null } }, // never platform admins
        },
        select: { id: true },
      });
      // A question can't be deleted while a paper uses it (RESTRICT, so the
      // bank never loses a question out from under a paper). Both go with the
      // school, but the cascade may reach questions first: clear the links.
      await tx.examPaperItem.deleteMany({ where: { paper: { tenantId } } });
      await tx.tenant.delete({ where: { id: tenantId } });
      // Rows whose tenantId has no foreign key (custom roles, and anything
      // hanging off them) don't cascade: sweep them, children first. Audit
      // rows stay on purpose: they are the record that the purge happened.
      for (const entry of [...SCHOOL_DATA].reverse()) {
        if (['Tenant', 'User', 'AuditLog'].includes(entry.model.name)) continue;
        await delegate(tx, entry.delegate).deleteMany({ where: entry.where(tenantId) });
      }
      await tx.user.deleteMany({ where: { id: { in: onlyHere.map((u) => u.id) } } });
      return { people: onlyHere.length };
    }, LONG_TX);

    this.logger.warn(`School purged: tenant=${tenantId} (${tenant.subdomain}) files=${files} accounts=${people}`);
    void this.audit.record({
      action: 'TENANT_PURGED',
      tenantId,
      actorId,
      resourceType: 'tenant',
      resourceId: tenantId,
      metadata: { subdomain: tenant.subdomain, files, accountsDeleted: people },
      summary: `School "${tenant.name}" permanently deleted`,
      critical: true,
    });
    return { purged: true, files, accountsDeleted: people };
  }

  // ── Restore ──────────────────────────────────────────────────────────────

  /** Restore from an export this API stored (see exportToStorage). */
  async restoreFromStorage(key: string, actorId: string) {
    const prefix = `${this.storage.rootPrefix}/offboarding-exports/`;
    if (!key.startsWith(prefix) || !/^[0-9a-f-]{36}\/[\w-]+\.ndjson\.gz$/.test(key.slice(prefix.length))) {
      throw new BadRequestException('Not an export key');
    }
    const archive = await this.storage.getObject(key, MAX_EXPORT_BYTES);
    if (!archive) throw new NotFoundException('Export not found');
    return this.restore(archive, actorId);
  }

  /**
   * Re-create a school from an export, keeping every id, in one transaction
   * (all or nothing). Only into an environment that does not have the school
   * (same id, subdomain or name) and that has the same system data (roles,
   * curricula) the school referenced: the export holds the school's own rows.
   * People who already have an account keep it; others get an account with
   * no usable password (they sign in through "forgot password").
   */
  async restore(archive: Buffer, actorId: string) {
    const [headerLine, ...lines] = gunzipSync(archive).toString('utf8').split('\n');
    const header = JSON.parse(headerLine) as ExportHeader;
    if (header.format !== EXPORT_FORMAT || header.version !== EXPORT_VERSION) {
      throw new BadRequestException('Unsupported export file');
    }

    const rows = new Map<string, Record<string, unknown>[]>();
    for (const line of lines) {
      if (!line) continue;
      const { model, row } = JSON.parse(line) as { model: string; row: Record<string, unknown> };
      if (!modelNamed(model)) throw new BadRequestException(`Unknown model ${model} in export`);
      (rows.get(model) ?? rows.set(model, []).get(model)!).push(row);
    }
    const tenantRow = rows.get('Tenant')?.[0];
    if (!tenantRow || tenantRow.id !== header.tenantId) {
      throw new BadRequestException('Export has no school row');
    }

    const clash = await this.prisma.tenant.findFirst({
      where: {
        OR: [
          { id: header.tenantId },
          { subdomain: tenantRow.subdomain as string },
          { nameKey: tenantRow.nameKey as string },
        ],
      },
      select: { id: true },
    });
    if (clash) {
      throw new ConflictException('A school with this id, subdomain or name already exists');
    }

    // Nobody knows this password: restored people reset theirs.
    const unusablePassword = await bcrypt.hash(randomBytes(32).toString('hex'), 10);

    const counts: Record<string, number> = {};
    await this.prisma.$transaction(async (tx) => {
      // People: reuse existing accounts (by email), create the rest.
      const userIdMap = new Map<string, string>();
      const exportedUsers = rows.get('User') ?? [];
      const existing = await tx.user.findMany({
        where: { email: { in: exportedUsers.map((u) => u.email as string) } },
        select: { id: true, email: true },
      });
      const existingByEmail = new Map(existing.map((u) => [u.email, u.id]));
      const toCreate: Prisma.UserCreateManyInput[] = [];
      for (const user of exportedUsers) {
        const found = existingByEmail.get(user.email as string);
        if (found) {
          userIdMap.set(user.id as string, found);
          continue;
        }
        const taken = await tx.user.count({ where: { id: user.id as string } });
        const id = taken ? randomUUID() : (user.id as string);
        userIdMap.set(user.id as string, id);
        const profile = Object.fromEntries(
          USER_EXPORT_FIELDS.filter((f) => f !== 'id').map((f) => [f, user[f]]),
        );
        toCreate.push({ ...profile, id, email: user.email as string, passwordHash: unusablePassword, tenantId: null });
      }
      if (toCreate.length) await tx.user.createMany({ data: toCreate });
      counts.User = exportedUsers.length;

      const deferred: { delegate: string; id: unknown; data: Record<string, unknown> }[] = [];
      for (const entry of SCHOOL_DATA) {
        if (entry.model.name === 'User') continue;
        const data = rows.get(entry.model.name) ?? [];
        if (data.length === 0) continue;
        const later = deferredKeys(entry.model);
        const remap = userKeys(entry.model);
        const json = jsonFields(entry.model);
        const bigInts = bigIntFields(entry.model);
        const prepared = data.map((original) => {
          const row = { ...original };
          for (const key of remap) {
            if (typeof row[key] === 'string') row[key] = userIdMap.get(row[key] as string) ?? row[key];
          }
          for (const key of json) {
            if (row[key] === null) row[key] = Prisma.DbNull;
          }
          for (const key of bigInts) {
            if (typeof row[key] === 'string') row[key] = BigInt(row[key] as string);
          }
          if (entry.model.name === 'Tenant') {
            // Comes back suspended, whatever it was when exported.
            row.deletedAt = null;
            row.status = TenantStatus.SUSPENDED;
          }
          const patch: Record<string, unknown> = {};
          for (const key of later) {
            if (row[key] != null) {
              patch[key] = row[key];
              row[key] = null;
            }
          }
          if (Object.keys(patch).length > 0) {
            deferred.push({ delegate: entry.delegate, id: row.id, data: patch });
          }
          return row;
        });
        // Audit rows outlive a purge (no FK), so they may still be there.
        const skipDuplicates = entry.model.name === 'AuditLog';
        for (let i = 0; i < prepared.length; i += PAGE) {
          await delegate(tx, entry.delegate).createMany({
            data: prepared.slice(i, i + PAGE),
            ...(skipDuplicates ? { skipDuplicates } : {}),
          });
        }
        counts[entry.model.name] = prepared.length;
      }
      // Forward references (e.g. a department's head) once both rows exist.
      for (const item of deferred) {
        await delegate(tx, item.delegate).update({ where: { id: item.id }, data: item.data });
      }
      // People who had no school before take this one as their default.
      await tx.user.updateMany({
        where: { id: { in: [...userIdMap.values()] }, tenantId: null },
        data: { tenantId: header.tenantId },
      });
    }, LONG_TX);

    this.logger.warn(`School restored from export: tenant=${header.tenantId} (${header.subdomain})`);
    void this.audit.record({
      action: 'TENANT_RESTORED',
      tenantId: header.tenantId,
      actorId,
      resourceType: 'tenant',
      resourceId: header.tenantId,
      metadata: { exportedAt: header.exportedAt, counts },
      summary: `School "${header.name}" restored from the export of ${header.exportedAt}`,
      critical: true,
    });
    return { restored: true, tenantId: header.tenantId, counts };
  }

  private exportFolder(tenantId: string): string {
    return `${this.storage.rootPrefix}/offboarding-exports/${tenantId}/`;
  }
}
