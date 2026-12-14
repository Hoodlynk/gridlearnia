import { mergeTenantSettings } from './tenant-settings';

/** A tenant row whose updatedAt moves on every write, like Prisma's @updatedAt. */
function fakeDb(initial: Record<string, unknown>, interleave?: () => void) {
  const row = { settings: initial as unknown, updatedAt: new Date(1) };
  let reads = 0;
  const db = {
    tenant: {
      findUnique: jest.fn(async () => {
        reads += 1;
        const snapshot = { settings: structuredClone(row.settings), updatedAt: row.updatedAt };
        if (reads === 1) interleave?.();
        return snapshot;
      }),
      updateMany: jest.fn(
        async ({ where, data }: { where: { updatedAt: Date }; data: { settings: unknown } }) => {
          if (where.updatedAt.getTime() !== row.updatedAt.getTime()) return { count: 0 };
          row.settings = data.settings;
          row.updatedAt = new Date(row.updatedAt.getTime() + 1);
          return { count: 1 };
        },
      ),
    },
  };
  return { db, row };
}

describe('mergeTenantSettings', () => {
  it('changes only the keys it is given and keeps the rest', async () => {
    const { db, row } = fakeDb({
      reportCards: { note: 'keep' },
      accessReview: { by: 'u1' },
      theme: 'light',
    });
    await mergeTenantSettings(db as never, 't1', { theme: 'dark' });
    expect(row.settings).toEqual({
      reportCards: { note: 'keep' },
      accessReview: { by: 'u1' },
      theme: 'dark',
    });
  });

  it('removes a key set to null', async () => {
    const { db, row } = fakeDb({ theme: 'dark', other: 1 });
    await mergeTenantSettings(db as never, 't1', { theme: null });
    expect(row.settings).toEqual({ other: 1 });
  });

  it('does not lose a write that lands between its read and its update', async () => {
    const { db, row } = fakeDb({ a: 1 }, () => {
      // Someone else saves the access review while we are merging.
      row.settings = { a: 1, accessReview: { by: 'u2' } };
      row.updatedAt = new Date(99);
    });
    await mergeTenantSettings(db as never, 't1', { theme: 'dark' });
    expect(row.settings).toEqual({ a: 1, accessReview: { by: 'u2' }, theme: 'dark' });
    expect(db.tenant.updateMany).toHaveBeenCalledTimes(2);
  });

  it('treats missing or non-object settings as empty', async () => {
    const { db, row } = fakeDb(null as never);
    await mergeTenantSettings(db as never, 't1', { theme: 'dark' });
    expect(row.settings).toEqual({ theme: 'dark' });
  });
});
