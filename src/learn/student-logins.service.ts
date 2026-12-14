import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { randomInt } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { BCRYPT_ROUNDS } from '../auth/password-policy';
import { studentEmail } from '../common/student-account';
import { DbScopes } from '../prisma/db-scope';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';

/** Short, common words a young student can type and a teacher can read out. */
const WORDS = [
  'apple',
  'baker',
  'beach',
  'bird',
  'boat',
  'bread',
  'brick',
  'cloud',
  'coast',
  'corn',
  'crane',
  'drum',
  'eagle',
  'earth',
  'field',
  'flame',
  'fish',
  'flute',
  'frog',
  'fruit',
  'garden',
  'goat',
  'grass',
  'hill',
  'honey',
  'horse',
  'island',
  'jungle',
  'kite',
  'lake',
  'lamp',
  'leaf',
  'lemon',
  'lion',
  'mango',
  'maize',
  'market',
  'moon',
  'mount',
  'music',
  'nest',
  'ocean',
  'olive',
  'orange',
  'panda',
  'paper',
  'peach',
  'pencil',
  'piano',
  'plain',
  'planet',
  'pond',
  'rain',
  'river',
  'robin',
  'rocket',
  'rose',
  'sand',
  'seed',
  'shell',
  'ship',
  'sky',
  'snail',
  'spoon',
  'star',
  'stone',
  'storm',
  'sugar',
  'sun',
  'table',
  'tiger',
  'tower',
  'train',
  'tree',
  'tulip',
  'valley',
  'violin',
  'wagon',
  'water',
  'wave',
  'whale',
  'wheat',
  'wind',
  'wood',
  'zebra',
  'bean',
  'camel',
  'chalk',
  'clock',
  'cocoa',
  'daisy',
  'dove',
  'falcon',
  'forest',
  'gecko',
  'giraffe',
  'harbor',
  'hippo',
  'jasmine',
  'koala',
];

/** Three words and two digits: about 27 bits, plus per-account lockout on the server. */
export function studentPassword(rand: (n: number) => number = randomInt): string {
  const words = Array.from({ length: 3 }, () => WORDS[rand(WORDS.length)]);
  return `${words.join('-')}-${String(rand(100)).padStart(2, '0')}`;
}

export interface IssuedLogin {
  studentId: string;
  name: string;
  admissionNumber: string;
  class: string | null;
  password: string;
  created: boolean;
}

/**
 * Logins for students: the school creates them (or a new password) and hands
 * the slip to the student. The password is shown once and stored only as a
 * hash. Student accounts hold no role, so they take no staff seat and reach
 * nothing but their own tests.
 */
@Injectable()
export class StudentLoginsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rbac: RbacService,
    private readonly audit: AuditService,
  ) {}

  /** A new login for the student, or a new password for the one they have. */
  async issue(
    tenantId: string,
    actorId: string,
    studentId: string,
  ): Promise<IssuedLogin & { school: string }> {
    const student = await this.prisma.student.findFirst({
      where: { id: studentId, tenantId, deletedAt: null },
      select: studentSelect,
    });
    if (!student) throw new NotFoundException('Student not found');
    if (student.status !== 'ACTIVE') {
      throw new BadRequestException('Only students who are at the school can have a login');
    }
    const issued = await this.issueFor(tenantId, student);
    const school = await this.schoolCode(tenantId);
    void this.audit.record({
      action: issued.created ? 'STUDENT_LOGIN_CREATED' : 'STUDENT_PASSWORD_RESET',
      tenantId,
      actorId,
      resourceType: 'student',
      resourceId: studentId,
      summary: `${issued.created ? 'Login created' : 'New password issued'} for ${issued.name} (${issued.admissionNumber})`,
    });
    return { ...issued, school };
  }

  /**
   * Logins for every student in a class. Students who already have one keep
   * their password unless `reset` is set.
   */
  async issueForClass(tenantId: string, actorId: string, classId: string, reset: boolean) {
    const klass = await this.prisma.class.findFirst({
      where: { id: classId, tenantId, deletedAt: null },
      select: { id: true, name: true, grade: { select: { name: true } } },
    });
    if (!klass) throw new NotFoundException('Class not found');
    const students = await this.prisma.student.findMany({
      where: {
        tenantId,
        deletedAt: null,
        status: 'ACTIVE',
        enrollments: { some: { classId, status: 'ENROLLED' } },
      },
      select: studentSelect,
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    });
    const issued: IssuedLogin[] = [];
    let kept = 0;
    for (const s of students) {
      if (s.userId && !reset) {
        kept += 1;
        continue;
      }
      issued.push(await this.issueFor(tenantId, s));
    }
    const className = [klass.grade?.name, klass.name].filter(Boolean).join(' ');
    void this.audit.record({
      action: 'STUDENT_LOGINS_ISSUED',
      tenantId,
      actorId,
      resourceType: 'class',
      resourceId: classId,
      metadata: { issued: issued.length, kept, reset },
      summary: `${issued.length} student login${issued.length === 1 ? '' : 's'} issued for ${className}`,
    });
    return { class: className, school: await this.schoolCode(tenantId), issued, kept };
  }

  /** Turns the login off: the student is signed out and cannot sign in. */
  async disable(tenantId: string, actorId: string, studentId: string) {
    const student = await this.prisma.student.findFirst({
      where: { id: studentId, tenantId, deletedAt: null },
      select: { userId: true, firstName: true, lastName: true },
    });
    if (!student) throw new NotFoundException('Student not found');
    if (!student.userId) return { disabled: false };
    await this.prisma.$transaction([
      this.prisma.membership.updateMany({
        where: { userId: student.userId, tenantId },
        data: { isActive: false },
      }),
      this.prisma.user.update({
        where: { id: student.userId },
        data: { tokenVersion: { increment: 1 } },
      }),
      this.prisma.refreshToken.updateMany({
        where: { userId: student.userId, revokedAt: null },
        data: { revokedAt: new Date(), revokedReason: 'student_login_disabled' },
      }),
    ]);
    this.rbac.invalidate(student.userId);
    void this.audit.record({
      action: 'STUDENT_LOGIN_DISABLED',
      tenantId,
      actorId,
      resourceType: 'student',
      resourceId: studentId,
      summary: `Login turned off for ${student.firstName} ${student.lastName}`,
    });
    return { disabled: true };
  }

  private async issueFor(
    tenantId: string,
    s: {
      id: string;
      userId: string | null;
      firstName: string;
      lastName: string;
      admissionNumber: string;
      enrollments: { class: { name: string; grade: { name: string } | null } }[];
    },
  ): Promise<IssuedLogin> {
    const password = studentPassword();
    const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
    const now = new Date();
    let created = false;

    // Creating an account is platform work (users are not one school's rows).
    await DbScopes.asPlatform('student login', () =>
      this.prisma.$transaction(async (tx) => {
        let userId = s.userId;
        if (userId) {
          await tx.user.update({
            where: { id: userId },
            data: {
              passwordHash,
              isActive: true,
              lockedUntil: null,
              failedLoginAttempts: 0,
              tokenVersion: { increment: 1 },
            },
          });
          await tx.refreshToken.updateMany({
            where: { userId, revokedAt: null },
            data: { revokedAt: now, revokedReason: 'student_password_reset' },
          });
        } else {
          const user = await tx.user.upsert({
            where: { email: studentEmail(s.id) },
            create: {
              email: studentEmail(s.id),
              passwordHash,
              firstName: s.firstName,
              lastName: s.lastName,
              tenantId,
              emailVerified: true,
              emailVerifiedAt: now,
            },
            update: {
              passwordHash,
              isActive: true,
              deletedAt: null,
              tokenVersion: { increment: 1 },
            },
          });
          userId = user.id;
          await tx.student.update({ where: { id: s.id }, data: { userId } });
          created = true;
        }
        await tx.membership.upsert({
          where: { userId_tenantId: { userId, tenantId } },
          create: { userId, tenantId },
          update: { isActive: true, removedAt: null },
        });
        return userId;
      }),
    ).then((userId) => this.rbac.invalidate(userId));

    const enrolment = s.enrollments[0]?.class;
    return {
      studentId: s.id,
      name: `${s.firstName} ${s.lastName}`,
      admissionNumber: s.admissionNumber,
      class: enrolment ? [enrolment.grade?.name, enrolment.name].filter(Boolean).join(' ') : null,
      password,
      created,
    };
  }

  private async schoolCode(tenantId: string) {
    const tenant = await this.prisma.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { subdomain: true },
    });
    return tenant.subdomain;
  }
}

const studentSelect = {
  id: true,
  userId: true,
  status: true,
  firstName: true,
  lastName: true,
  admissionNumber: true,
  enrollments: {
    where: { status: 'ENROLLED' as const },
    orderBy: { enrolledOn: 'desc' as const },
    take: 1,
    select: { class: { select: { name: true, grade: { select: { name: true } } } } },
  },
};
