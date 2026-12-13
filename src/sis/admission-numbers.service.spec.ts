import {
  AdmissionNumbersService,
  defaultAdmissionPrefix,
  formatAdmissionNumber,
} from './admission-numbers.service';

describe('admission numbers', () => {
  it('uses the initials of the school name by default', () => {
    expect(defaultAdmissionPrefix('Kilimani High School')).toBe('KHS');
    expect(defaultAdmissionPrefix("St. Mary's Girls' Academy, Nyeri")).toBe('SMSGA');
    expect(defaultAdmissionPrefix('Starehe')).toBe('STA');
    expect(defaultAdmissionPrefix('123')).toBe('ADM');
  });

  it('pads the number to four digits and lets it grow past them', () => {
    expect(formatAdmissionNumber('KHS', 7)).toBe('KHS-0007');
    expect(formatAdmissionNumber('KHS', 12345)).toBe('KHS-12345');
  });

  function fakeDb(prefix: string | null, counter: number, existing: string[]) {
    const tenant = {
      name: 'Kilimani High School',
      admissionPrefix: prefix,
      admissionCounter: counter,
    };
    const db = {
      tenant: {
        findUnique: jest.fn(async () => ({ ...tenant })),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const c = data.admissionCounter as number | { increment: number } | undefined;
          if (typeof c === 'number') tenant.admissionCounter = c;
          else if (c) tenant.admissionCounter += c.increment;
          if ('admissionPrefix' in data)
            tenant.admissionPrefix = data.admissionPrefix as string | null;
          return { ...tenant };
        }),
      },
      student: {
        findFirst: jest.fn(async ({ where }: { where: { admissionNumber: string } }) =>
          existing.includes(where.admissionNumber) ? { id: 'x' } : null,
        ),
        findMany: jest.fn(
          async ({ where }: { where: { admissionNumber: { startsWith: string } } }) =>
            existing
              .filter((n) => n.startsWith(where.admissionNumber.startsWith))
              .map((admissionNumber) => ({ admissionNumber })),
        ),
      },
    };
    return { db, tenant };
  }

  it('assigns numbers in order from the counter', async () => {
    const { db, tenant } = fakeDb(null, 41, []);
    const service = new AdmissionNumbersService(db as never);
    expect(await service.assign(db as never, 't1')).toBe('KHS-0042');
    expect(await service.assign(db as never, 't1')).toBe('KHS-0043');
    expect(tenant.admissionCounter).toBe(43);
  });

  it('skips past numbers already taken, e.g. by imported students', async () => {
    const { db, tenant } = fakeDb('KHS', 0, ['KHS-0001', 'KHS-0002', 'KHS-0150', 'KHS-OLD']);
    const service = new AdmissionNumbersService(db as never);
    expect(await service.assign(db as never, 't1')).toBe('KHS-0151');
    expect(tenant.admissionCounter).toBe(151);
  });

  it('describes the next number without taking it', async () => {
    const { db, tenant } = fakeDb('MAA', 9, []);
    const service = new AdmissionNumbersService(db as never);
    expect(await service.describe('t1')).toEqual({
      prefix: 'MAA',
      isDefault: false,
      next: 'MAA-0010',
    });
    expect(tenant.admissionCounter).toBe(9);
  });

  it('uppercases the chosen letters and refuses anything else', async () => {
    const { db } = fakeDb(null, 0, []);
    const service = new AdmissionNumbersService(db as never);
    expect((await service.setPrefix('t1', ' khs ')).next).toBe('KHS-0001');
    expect((await service.setPrefix('t1', '')).isDefault).toBe(true);
    await expect(service.setPrefix('t1', 'K-HS')).rejects.toThrow('Use 1 to 5 letters');
    await expect(service.setPrefix('t1', 'ABCDEF')).rejects.toThrow('Use 1 to 5 letters');
  });
});
