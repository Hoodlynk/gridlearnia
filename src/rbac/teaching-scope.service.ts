import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from './rbac.service';

type ScopedModule = 'exams' | 'report-cards' | 'attendance';

/**
 * Which classes and subjects a person may write to. `all` when a school-wide
 * role of theirs grants the module; otherwise what they teach:
 *  - pairs: class + subject from their teaching assignments;
 *  - classTeacherOf: streams where they are the class teacher;
 *  - departmentSubjects: for an HOD, every subject of the departments they head.
 */
export type TeachingReach =
  | { all: true }
  | {
      all: false;
      pairs: Set<string>;
      taughtClasses: Set<string>;
      classTeacherOf: Set<string>;
      departmentSubjects: Set<string>;
    };

/**
 * Row-level scope for teaching roles (docs/RBAC.md §6). RBAC answers "can
 * they enter marks at all?"; this answers "for which classes?". Reads stay
 * school-wide (a teacher may look at results); writes are held to the
 * classes and subjects the person teaches.
 */
@Injectable()
export class TeachingScopeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbac: RbacService,
  ) {}

  async reach(tenantId: string, userId: string, module: ScopedModule): Promise<TeachingReach> {
    const access = await this.rbac.getAccess(userId, tenantId);
    if (access.wide.has(module)) return { all: true };

    const staff = await this.prisma.staff.findFirst({
      where: { tenantId, userId, deletedAt: null },
      select: {
        teachingAssignments: { select: { classId: true, subjectId: true } },
        classesAsClassTeacher: { where: { deletedAt: null }, select: { id: true } },
        headOfDepartments: { select: { subjects: { select: { subjectId: true } } } },
      },
    });
    return {
      all: false,
      pairs: new Set(staff?.teachingAssignments.map((a) => `${a.classId}:${a.subjectId}`) ?? []),
      taughtClasses: new Set(staff?.teachingAssignments.map((a) => a.classId) ?? []),
      classTeacherOf: new Set(staff?.classesAsClassTeacher.map((c) => c.id) ?? []),
      departmentSubjects: new Set(
        staff?.headOfDepartments.flatMap((d) => d.subjects.map((s) => s.subjectId)) ?? [],
      ),
    };
  }

  teachesSubject(reach: TeachingReach, classId: string, subjectId: string): boolean {
    return (
      reach.all ||
      reach.pairs.has(`${classId}:${subjectId}`) ||
      reach.departmentSubjects.has(subjectId)
    );
  }

  teachesClass(reach: TeachingReach, classId: string): boolean {
    return reach.all || reach.classTeacherOf.has(classId) || reach.taughtClasses.has(classId);
  }

  isClassTeacher(reach: TeachingReach, classId: string): boolean {
    return reach.all || reach.classTeacherOf.has(classId);
  }

  /** Marks and assessments for a subject in a class. */
  async assertSubject(
    tenantId: string,
    userId: string,
    classId: string,
    subjectId: string,
  ): Promise<void> {
    const reach = await this.reach(tenantId, userId, 'exams');
    if (!this.teachesSubject(reach, classId, subjectId)) {
      throw outside('You can only enter marks for the classes and subjects you teach.');
    }
  }

  /** An existing assessment: the class and subject it belongs to. */
  async assertAssessment(tenantId: string, userId: string, assessmentId: string): Promise<void> {
    const reach = await this.reach(tenantId, userId, 'exams');
    if (reach.all) return;
    const assessment = await this.prisma.assessment.findFirst({
      where: { id: assessmentId, tenantId },
      select: { classId: true, subjectId: true },
    });
    if (!assessment) throw new NotFoundException('Assessment not found');
    if (!this.teachesSubject(reach, assessment.classId, assessment.subjectId)) {
      throw outside('You can only enter marks for the classes and subjects you teach.');
    }
  }

  /** Assessments made from a paper for several classes. */
  async assertPaperClasses(
    tenantId: string,
    userId: string,
    paperId: string,
    classIds: string[],
  ): Promise<void> {
    const reach = await this.reach(tenantId, userId, 'exams');
    if (reach.all) return;
    const paper = await this.prisma.examPaper.findFirst({
      where: { id: paperId, tenantId },
      select: { subjectId: true },
    });
    if (!paper) throw new NotFoundException('Paper not found');
    const notTaught = classIds.filter((id) => !this.teachesSubject(reach, id, paper.subjectId));
    if (notTaught.length > 0) {
      throw outside('You can only set this paper for classes you teach the subject in.');
    }
  }

  /** A class register. */
  async assertRegister(tenantId: string, userId: string, classId: string): Promise<void> {
    const reach = await this.reach(tenantId, userId, 'attendance');
    if (!this.teachesClass(reach, classId)) {
      throw outside('You can only mark the register for classes you teach.');
    }
  }

  /** Work that covers the whole school, such as exam series or sending report cards. */
  async assertSchoolWide(
    tenantId: string,
    userId: string,
    module: ScopedModule,
    what: string,
  ): Promise<void> {
    const reach = await this.reach(tenantId, userId, module);
    if (!reach.all) {
      throw outside(`Only school leadership can ${what}.`);
    }
  }
}

function outside(message: string): ForbiddenException {
  return new ForbiddenException({ code: 'OUTSIDE_TEACHING_SCOPE', reason: 'scope', message });
}
