import { BadRequestException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PORTAL_ROLE_KEYS } from '../rbac/rbac.constants';
import { Elector, mergeElectors, VoterRule } from './electorate';

export interface ElectorateSummary {
  total: number;
  students: number;
  guardians: number;
  staff: number;
  members: number;
  /** In the rules but unable to vote online: no login yet. */
  studentsWithoutLogin: number;
  guardiansWithoutLogin: number;
}

/** Turns voter rules into the people they mean today. */
@Injectable()
export class ElectorateService {
  constructor(private readonly prisma: PrismaService) {}

  async resolve(tenantId: string, rules: VoterRule[]): Promise<Elector[]> {
    const found = await this.find(tenantId, rules);
    return found.electors;
  }

  async summary(tenantId: string, rules: VoterRule[]): Promise<ElectorateSummary> {
    const { electors, studentsWithoutLogin, guardiansWithoutLogin } = await this.find(
      tenantId,
      rules,
    );
    const count = (kind: Elector['kind']) => electors.filter((e) => e.kind === kind).length;
    return {
      total: electors.length,
      students: count('student'),
      guardians: count('guardian'),
      staff: count('staff'),
      members: count('member'),
      studentsWithoutLogin,
      guardiansWithoutLogin,
    };
  }

  private async find(tenantId: string, rules: VoterRule[]) {
    let studentsWithoutLogin = 0;
    let guardiansWithoutLogin = 0;
    const lists: Elector[][] = [];
    await this.assertKnown(tenantId, rules);

    for (const rule of rules) {
      if (rule.type === 'students' || rule.type === 'guardians') {
        const enrollments = await this.prisma.enrollment.findMany({
          where: {
            tenantId,
            status: 'ENROLLED',
            student: { deletedAt: null },
            class: { deletedAt: null },
            ...(rule.classIds || rule.gradeIds
              ? {
                  OR: [
                    ...(rule.classIds ? [{ classId: { in: rule.classIds } }] : []),
                    ...(rule.gradeIds ? [{ class: { gradeId: { in: rule.gradeIds } } }] : []),
                  ],
                }
              : {}),
          },
          select: {
            class: { select: { name: true, grade: { select: { name: true } } } },
            student: {
              select: {
                userId: true,
                guardians: {
                  where: { guardian: { deletedAt: null } },
                  select: { guardian: { select: { id: true, userId: true } } },
                },
              },
            },
          },
        });
        if (rule.type === 'students') {
          const list: Elector[] = [];
          for (const e of enrollments) {
            if (!e.student.userId) {
              studentsWithoutLogin++;
              continue;
            }
            list.push({
              userId: e.student.userId,
              kind: 'student',
              groupLabel: [e.class.grade?.name, e.class.name].filter(Boolean).join(' '),
            });
          }
          lists.push(list);
        } else {
          const guardians = new Map<string, string | null>();
          for (const e of enrollments) {
            for (const g of e.student.guardians) guardians.set(g.guardian.id, g.guardian.userId);
          }
          const list: Elector[] = [];
          for (const userId of guardians.values()) {
            if (!userId) guardiansWithoutLogin++;
            else list.push({ userId, kind: 'guardian', groupLabel: 'Parents' });
          }
          lists.push(list);
        }
      } else if (rule.type === 'staff') {
        const grants = await this.prisma.userRole.findMany({
          where: {
            tenantId,
            role: { archivedAt: null, key: { notIn: PORTAL_ROLE_KEYS } },
            ...(rule.departmentIds
              ? {
                  user: {
                    staffProfiles: {
                      some: { tenantId, deletedAt: null, departmentId: { in: rule.departmentIds } },
                    },
                  },
                }
              : {}),
          },
          select: { userId: true },
        });
        lists.push(
          [...new Set(grants.map((g) => g.userId))].map((userId) => ({
            userId,
            kind: 'staff' as const,
            groupLabel: 'Staff',
          })),
        );
      } else {
        const group = await this.prisma.votingGroup.findFirst({
          where: { id: rule.groupId, tenantId, deletedAt: null },
          select: { name: true, members: { select: { userId: true } } },
        });
        lists.push(
          (group?.members ?? []).map((m) => ({
            userId: m.userId,
            kind: 'member' as const,
            groupLabel: group!.name,
          })),
        );
      }
    }

    // Only people who can sign in to this school today.
    const merged = mergeElectors(lists);
    const active = new Set(
      (
        await this.prisma.membership.findMany({
          where: {
            tenantId,
            isActive: true,
            removedAt: null,
            userId: { in: merged.map((e) => e.userId) },
            user: { isActive: true },
          },
          select: { userId: true },
        })
      ).map((m) => m.userId),
    );
    return {
      electors: merged.filter((e) => active.has(e.userId)),
      studentsWithoutLogin,
      guardiansWithoutLogin,
    };
  }

  /** Every class, grade, department and group named must be this school's. */
  private async assertKnown(tenantId: string, rules: VoterRule[]) {
    const classIds = rules.flatMap((r) => ('classIds' in r && r.classIds) || []);
    const gradeIds = rules.flatMap((r) => ('gradeIds' in r && r.gradeIds) || []);
    const departmentIds = rules.flatMap((r) => ('departmentIds' in r && r.departmentIds) || []);
    const groupIds = rules.flatMap((r) => (r.type === 'group' ? [r.groupId] : []));
    const [classes, grades, departments, groups] = await Promise.all([
      classIds.length
        ? this.prisma.class.count({ where: { tenantId, id: { in: classIds }, deletedAt: null } })
        : 0,
      gradeIds.length
        ? this.prisma.grade.count({ where: { tenantId, id: { in: gradeIds }, deletedAt: null } })
        : 0,
      departmentIds.length
        ? this.prisma.department.count({
            where: { tenantId, id: { in: departmentIds }, deletedAt: null },
          })
        : 0,
      groupIds.length
        ? this.prisma.votingGroup.count({
            where: { tenantId, id: { in: groupIds }, deletedAt: null },
          })
        : 0,
    ]);
    const unique = (list: string[]) => new Set(list).size;
    if (
      classes !== unique(classIds) ||
      grades !== unique(gradeIds) ||
      departments !== unique(departmentIds) ||
      groups !== unique(groupIds)
    ) {
      throw new BadRequestException(
        'A class, grade, department or group in the voter list was not found',
      );
    }
  }
}
