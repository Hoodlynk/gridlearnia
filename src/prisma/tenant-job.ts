import { Logger } from '@nestjs/common';
import { TenantStatus } from '@prisma/client';
import { DbScopes } from './db-scope';
import { PrismaService } from './prisma.service';

const logger = new Logger('TenantJob');

/**
 * The one way to run work for a school outside the request that asked for
 * it: fire-and-forget runs today (timetable generation), and any queue or
 * scheduler added later. The job's message must carry the tenantId, and the
 * worker passes it here, which:
 *
 *  1. re-checks the school still exists and is active (it may have been
 *     suspended or deleted between enqueue and run), and skips the job if not;
 *  2. pins the database scope to that school for everything the job does, so
 *     with DB_RLS=enforce Postgres refuses any row of another school, even
 *     when a job loads records by id.
 *
 * Returns undefined when the job was skipped.
 */
export async function runTenantJob<T>(
  prisma: PrismaService,
  tenantId: string,
  label: string,
  work: () => Promise<T>,
): Promise<T | undefined> {
  const school = await DbScopes.asPlatform(`job check: ${label}`, () =>
    prisma.tenant.findFirst({
      where: {
        id: tenantId,
        deletedAt: null,
        status: { notIn: [TenantStatus.SUSPENDED, TenantStatus.CANCELLED] },
      },
      select: { id: true },
    }),
  );
  if (!school) {
    logger.warn(`Skipped ${label}: tenant=${tenantId} is no longer active`);
    return undefined;
  }
  return DbScopes.forSchool(tenantId, work);
}
