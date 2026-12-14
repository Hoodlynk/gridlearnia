import { ConflictException } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

/**
 * Keys in `tenant.settings` that their own features write (report card
 * settings, the access review record). The general settings update may not
 * touch them, so a client sending its copy of `settings` can't wipe them.
 */
export const MANAGED_SETTINGS_KEYS = ['reportCards', 'accessReview'] as const;

type Db = Pick<PrismaClient, 'tenant'> | Pick<Prisma.TransactionClient, 'tenant'>;
type Settings = Record<string, unknown>;

export function readSettings(value: Prisma.JsonValue | null | undefined): Settings {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...(value as Settings) }
    : {};
}

/**
 * Merge `patch` into the school's settings, one top-level key at a time; a
 * `null` value removes the key. Never replaces the whole object, and never
 * loses a concurrent write: the update only lands if the row is unchanged
 * since it was read (updatedAt), otherwise it reads again and retries.
 */
export async function mergeTenantSettings(
  db: Db,
  tenantId: string,
  patch: Settings,
): Promise<Settings> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const tenant = await db.tenant.findUnique({
      where: { id: tenantId },
      select: { settings: true, updatedAt: true },
    });
    if (!tenant) throw new ConflictException('School not found');

    const next = readSettings(tenant.settings);
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete next[key];
      else if (value !== undefined) next[key] = value;
    }

    const { count } = await db.tenant.updateMany({
      where: { id: tenantId, updatedAt: tenant.updatedAt },
      data: { settings: next as Prisma.InputJsonValue },
    });
    if (count === 1) return next;
  }
  throw new ConflictException('The school settings were changed at the same time. Try again.');
}
