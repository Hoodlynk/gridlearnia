import 'reflect-metadata';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import * as bcrypt from 'bcrypt';
import { AnyMember, ForPersona, SignedIn } from './decorators/access.decorator';
import { RequirePermissions } from './decorators/require-permissions.decorator';
import { PermissionsGuard } from './guards/permissions.guard';
import { isSensitive, needs, withNeeds } from './permission-catalogue';
import { RbacService } from './rbac.service';
import { StepUpService } from './step-up.service';
import { TeachingScopeService } from './teaching-scope.service';

type Grant = { key: string; scope?: 'SCHOOL' | 'TEACHING'; archived?: boolean; perms: string[] };

/** A Prisma stand-in holding one user's grants in one school. */
function fakePrisma(opts: {
  grants?: Record<string, Grant[]>;
  off?: string[];
  roles?: Record<string, { id: string; key: string; name: string; perms: string[] }>;
  passwordHash?: string;
}) {
  const roles = opts.roles ?? {};
  const created: unknown[] = [];
  const prisma = {
    created,
    userRole: {
      findMany: jest.fn(({ where }: { where: { userId: string } }) =>
        Promise.resolve(
          (opts.grants?.[where.userId] ?? []).map((g) => ({
            role: {
              key: g.key,
              scope: g.scope ?? 'SCHOOL',
              archivedAt: g.archived ? new Date() : null,
              permissions: g.perms.map((p) => {
                const [module, action] = p.split(':');
                return { permission: { module, action } };
              }),
            },
          })),
        ),
      ),
      findFirst: jest.fn(() => Promise.resolve(null)),
      create: jest.fn((args: unknown) => {
        created.push(args);
        return Promise.resolve({});
      }),
      count: jest.fn(() => Promise.resolve(0)),
    },
    tenantModule: {
      findMany: jest.fn(() =>
        Promise.resolve((opts.off ?? []).map((moduleKey) => ({ moduleKey, enabled: false }))),
      ),
    },
    role: {
      findFirst: jest.fn(({ where }: { where: { key: string } }) => {
        const r = roles[where.key];
        return Promise.resolve(
          r ? { ...r, tenantId: null, archivedAt: null, version: 1, scope: 'SCHOOL' } : null,
        );
      }),
    },
    rolePermission: {
      findMany: jest.fn(({ where }: { where: { roleId: string } }) => {
        const r = Object.values(roles).find((x) => x.id === where.roleId);
        return Promise.resolve(
          (r?.perms ?? []).map((p) => {
            const [module, action] = p.split(':');
            return { permission: { module, action } };
          }),
        );
      }),
    },
    user: {
      findFirst: jest.fn(() => Promise.resolve({ id: 'target', email: 't@school.test' })),
      findUnique: jest.fn(() =>
        Promise.resolve({ passwordHash: opts.passwordHash ?? '', email: 'a@school.test' }),
      ),
    },
  };
  return prisma;
}

const audit = { record: jest.fn(() => Promise.resolve()) };

function services(prisma: ReturnType<typeof fakePrisma>) {
  const stepUp = new StepUpService(prisma as never, audit as never);
  const rbac = new RbacService(prisma as never, audit as never, stepUp);
  return { rbac, stepUp };
}

async function rejection(p: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ForbiddenException);
    return (e as ForbiddenException).getResponse() as Record<string, unknown>;
  }
  throw new Error('expected a refusal');
}

describe('permission catalogue', () => {
  it('every action needs view of its module, except view and manage', () => {
    expect(needs('exams:update')).toEqual(['exams:view']);
    expect(needs('exams:view')).toEqual([]);
    expect(needs('exams:manage')).toEqual([]);
    expect(withNeeds(['finance:approve'])).toEqual(['finance:approve', 'finance:view']);
  });

  it('marks money, access and parent-facing actions as sensitive', () => {
    expect(isSensitive('finance:approve')).toBe(true);
    expect(isSensitive('user-management:manage')).toBe(true);
    expect(isSensitive('report-cards:approve')).toBe(true);
    expect(isSensitive('exams:update')).toBe(false);
  });
});

describe('RbacService access and decisions', () => {
  it('ignores portal and archived roles, and gives wide reach only through school-scope roles', async () => {
    const prisma = fakePrisma({
      grants: {
        u: [
          { key: 'TEACHER', scope: 'TEACHING', perms: ['exams:manage'] },
          { key: 'PARENT', perms: ['finance:view', 'student-records:view'] },
          { key: 'SCHOOL_OLD', archived: true, perms: ['finance:manage'] },
          { key: 'LIBRARIAN', perms: ['library:manage'] },
        ],
      },
    });
    const { rbac } = services(prisma);
    const access = await rbac.getAccess('u', 't1');
    expect(access.roles).toEqual(['TEACHER', 'LIBRARIAN']);
    expect(rbac.can(access, 'exams:update')).toBe(true);
    expect(rbac.can(access, 'finance:view')).toBe(false);
    expect([...access.wide]).toEqual(['library']);
  });

  it('refuses a switched-off module with module-off, and a missing grant with role', async () => {
    const prisma = fakePrisma({
      grants: { u: [{ key: 'TEACHER', perms: ['exams:manage'] }] },
      off: ['exams'],
    });
    const { rbac } = services(prisma);
    const access = await rbac.getAccess('u', 't1');
    expect(rbac.decide(access, ['exams:view'])).toMatchObject({
      allowed: false,
      reason: 'module-off',
    });
    expect(rbac.decide(access, ['finance:view'])).toMatchObject({
      allowed: false,
      reason: 'role',
    });
    const body = rbac.denial(rbac.decide(access, ['exams:view'])).getResponse();
    expect(body).toMatchObject({ code: 'MODULE_OFF', permission: 'exams:view' });
  });

  it('core modules cannot be switched off', async () => {
    const prisma = fakePrisma({
      grants: { u: [{ key: 'DIRECTOR', perms: ['user-management:manage'] }] },
      off: ['user-management'],
    });
    const { rbac } = services(prisma);
    expect(rbac.can(await rbac.getAccess('u', 't1'), 'user-management:view')).toBe(true);
  });
});

describe('RbacService escalation rules', () => {
  const roles = {
    BURSAR: { id: 'r-bursar', key: 'BURSAR', name: 'Bursar', perms: ['finance:manage'] },
    LIBRARIAN: { id: 'r-lib', key: 'LIBRARIAN', name: 'Librarian', perms: ['library:manage'] },
    PARENT: { id: 'r-parent', key: 'PARENT', name: 'Parent', perms: ['finance:view'] },
  };

  it('nobody changes their own roles', async () => {
    const { rbac } = services(fakePrisma({ roles }));
    const body = await rejection(rbac.assignRole('t1', 'me', 'me', 'LIBRARIAN'));
    expect(body.code).toBe('SELF_ROLE_CHANGE');
  });

  it('cannot hand out more than you have', async () => {
    const prisma = fakePrisma({
      roles,
      grants: {
        director: [
          { key: 'DIRECTOR', perms: ['user-management:manage', 'finance:view', 'library:view'] },
        ],
      },
    });
    const { rbac } = services(prisma);
    const body = await rejection(rbac.assignRole('t1', 'director', 'target', 'BURSAR'));
    expect(body.code).toBe('BEYOND_YOUR_ACCESS');
    expect(body.missing).toEqual(['finance:manage']);
  });

  it('PARENT and STUDENT are not roles any more', async () => {
    const { rbac } = services(fakePrisma({ roles }));
    const body = await rejection(rbac.assignRole('t1', 'admin', 'target', 'PARENT'));
    expect(body.code).toBe('ROLE_NOT_ASSIGNABLE');
  });

  it('a sensitive role asks for the password, then grants', async () => {
    const passwordHash = await bcrypt.hash('right-password', 4);
    const prisma = fakePrisma({
      roles,
      passwordHash,
      grants: {
        admin: [{ key: 'ORGANIZATION_ADMIN', perms: ['finance:manage', 'user-management:manage'] }],
      },
    });
    const { rbac } = services(prisma);
    expect((await rejection(rbac.assignRole('t1', 'admin', 'target', 'BURSAR'))).code).toBe(
      'STEP_UP_REQUIRED',
    );
    expect(
      (await rejection(rbac.assignRole('t1', 'admin', 'target', 'BURSAR', 'wrong'))).code,
    ).toBe('STEP_UP_FAILED');
    await rbac.assignRole('t1', 'admin', 'target', 'BURSAR', 'right-password');
    expect(prisma.created).toHaveLength(1);
  });

  it('an ordinary role needs no password', async () => {
    const prisma = fakePrisma({
      roles,
      grants: { admin: [{ key: 'DIRECTOR', perms: ['library:manage', 'user-management:manage'] }] },
    });
    const { rbac } = services(prisma);
    await rbac.assignRole('t1', 'admin', 'target', 'LIBRARIAN');
    expect(prisma.created).toHaveLength(1);
  });
});

describe('PermissionsGuard: deny by default', () => {
  class Routes {
    @RequirePermissions('exams:view') permitted() {}
    @SignedIn() signedIn() {}
    @AnyMember() member() {}
    @ForPersona('guardian') guardianOnly() {}
    undeclared() {}
  }

  function context(handler: keyof Routes, tenant: object | null = { id: 't1' }): ExecutionContext {
    const request = { user: { id: 'u' }, tenant, method: 'GET', url: `/${handler}` };
    return {
      getHandler: () => Routes.prototype[handler],
      getClass: () => Routes,
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
  }

  const prisma = fakePrisma({ grants: { u: [{ key: 'TEACHER', perms: ['exams:view'] }] } });
  const { rbac } = services(prisma);
  jest.spyOn(rbac, 'getPersonas').mockResolvedValue({
    personas: ['staff'],
    dashboards: ['teacher'],
    staffId: 's',
    guardianId: null,
    studentId: null,
  });
  const guard = new PermissionsGuard(new Reflector(), rbac);

  it('lets declared routes through', async () => {
    await expect(guard.canActivate(context('permitted'))).resolves.toBe(true);
    await expect(guard.canActivate(context('signedIn', null))).resolves.toBe(true);
    await expect(guard.canActivate(context('member'))).resolves.toBe(true);
  });

  it('refuses an undeclared route', async () => {
    expect((await rejection(guard.canActivate(context('undeclared')))).code).toBe(
      'ROUTE_UNDECLARED',
    );
  });

  it('refuses a member route without a school, and the wrong persona', async () => {
    expect((await rejection(guard.canActivate(context('member', null)))).code).toBe(
      'SCHOOL_REQUIRED',
    );
    expect((await rejection(guard.canActivate(context('guardianOnly')))).code).toBe(
      'PERSONA_REQUIRED',
    );
  });
});

describe('TeachingScopeService', () => {
  const scope = new TeachingScopeService({} as never, {} as never);
  const reach = {
    all: false as const,
    pairs: new Set(['c1:math']),
    taughtClasses: new Set(['c1']),
    classTeacherOf: new Set(['c2']),
    departmentSubjects: new Set(['bio']),
  };

  it('a teacher writes only for the subjects and classes they teach', () => {
    expect(scope.teachesSubject(reach, 'c1', 'math')).toBe(true);
    expect(scope.teachesSubject(reach, 'c1', 'eng')).toBe(false);
    expect(scope.teachesSubject(reach, 'c9', 'bio')).toBe(true); // HOD's department
    expect(scope.teachesClass(reach, 'c2')).toBe(true);
    expect(scope.teachesClass(reach, 'c3')).toBe(false);
    expect(scope.isClassTeacher(reach, 'c1')).toBe(false);
    expect(scope.isClassTeacher({ all: true }, 'c1')).toBe(true);
  });
});
