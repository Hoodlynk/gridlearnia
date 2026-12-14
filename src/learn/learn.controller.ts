import {
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { SaveAnswersDto } from '../exams/dto/online-tests.dto';
import { OnlineTestsService } from '../exams/online-tests.service';
import { PrismaService } from '../prisma/prisma.service';
import { ForPersona } from '../rbac/decorators/access.decorator';
import { RbacService } from '../rbac/rbac.service';

/** The student's own space: their tests, nothing else. */
@ApiTags('learn')
@ApiBearerAuth()
@RequireTenant()
@ForPersona('student')
@Controller('learn')
export class LearnController {
  constructor(
    private readonly tests: OnlineTestsService,
    private readonly rbac: RbacService,
    private readonly prisma: PrismaService,
  ) {}

  /** The student linked to this login; the guard has already checked the persona. */
  private async studentId(tenantId: string, userId: string): Promise<string> {
    const { studentId } = await this.rbac.getPersonas(userId, tenantId);
    if (!studentId) throw new NotFoundException('No student is linked to this login');
    return studentId;
  }

  @Get('me')
  @ApiOperation({ summary: 'The student: name, admission number and class' })
  async me(@CurrentTenant() tenant: Tenant, @CurrentUser() user: SafeUser) {
    const student = await this.prisma.student.findFirst({
      where: { id: await this.studentId(tenant.id, user.id), tenantId: tenant.id },
      select: {
        firstName: true,
        lastName: true,
        admissionNumber: true,
        enrollments: {
          where: { status: 'ENROLLED' },
          orderBy: { enrolledOn: 'desc' },
          take: 1,
          select: { class: { select: { name: true, grade: { select: { name: true } } } } },
        },
      },
    });
    if (!student) throw new NotFoundException('Student not found');
    const c = student.enrollments[0]?.class;
    return {
      firstName: student.firstName,
      lastName: student.lastName,
      admissionNumber: student.admissionNumber,
      class: c ? [c.grade?.name, c.name].filter(Boolean).join(' ') : null,
      school: tenant.name,
    };
  }

  @Get('tests')
  @ApiOperation({ summary: "Tests set for the student's class: coming up, open and done" })
  async list(@CurrentTenant() tenant: Tenant, @CurrentUser() user: SafeUser) {
    return this.tests.myTests(tenant.id, await this.studentId(tenant.id, user.id));
  }

  @Post('tests/:id/start')
  @HttpCode(200)
  @ApiOperation({ summary: 'Start the test (or pick it up again) and get the questions' })
  async start(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tests.start(tenant.id, await this.studentId(tenant.id, user.id), id);
  }

  @Get('tests/:id/paper')
  @ApiOperation({ summary: 'The questions in this student’s order, with answers saved so far' })
  async paper(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tests.paperFor(tenant.id, await this.studentId(tenant.id, user.id), id);
  }

  @Put('tests/:id/answers')
  @ApiOperation({ summary: 'Save answers as the student goes' })
  async save(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveAnswersDto,
  ) {
    return this.tests.saveAnswers(tenant.id, await this.studentId(tenant.id, user.id), id, dto);
  }

  @Post('tests/:id/submit')
  @HttpCode(200)
  @ApiOperation({ summary: 'Hand the test in' })
  async submit(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tests.submit(tenant.id, await this.studentId(tenant.id, user.id), id);
  }

  @Get('tests/:id/result')
  @ApiOperation({ summary: 'Marks, once the school releases them' })
  async result(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.tests.result(tenant.id, await this.studentId(tenant.id, user.id), id);
  }
}
