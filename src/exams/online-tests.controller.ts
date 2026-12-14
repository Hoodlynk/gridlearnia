import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import { TeachingScopeService } from '../rbac/teaching-scope.service';
import {
  CreateOnlineTestDto,
  ExtendAttemptDto,
  MarkAttemptDto,
  UpdateOnlineTestDto,
} from './dto/online-tests.dto';
import { OnlineTestsService } from './online-tests.service';

/** Online tests for staff: set a paper for classes to sit on screen, follow it, mark it. */
@ApiTags('exams')
@ApiBearerAuth()
@RequireTenant()
@Controller('exams/online-tests')
export class OnlineTestsController {
  constructor(
    private readonly tests: OnlineTestsService,
    private readonly scope: TeachingScopeService,
  ) {}

  /** Teachers with a teaching scope only change tests for classes they teach the subject in. */
  private async assertTeaches(tenantId: string, userId: string, id: string) {
    const { paperId, classIds } = await this.tests.classIdsOf(tenantId, id);
    await this.scope.assertPaperClasses(tenantId, userId, paperId, classIds);
  }

  @Get()
  @RequirePermissions('exams:view')
  @ApiOperation({ summary: 'Online tests, newest first' })
  list(@CurrentTenant() tenant: Tenant) {
    return this.tests.list(tenant.id);
  }

  @Post()
  @RequirePermissions('exams:create')
  @ApiOperation({ summary: 'Set a paper as an online test for one or more classes' })
  async create(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Body() dto: CreateOnlineTestDto,
  ) {
    await this.scope.assertPaperClasses(tenant.id, user.id, dto.examPaperId, dto.classIds);
    return this.tests.create(tenant.id, user.id, dto);
  }

  @Get(':id')
  @RequirePermissions('exams:view')
  @ApiOperation({ summary: 'The test and how far each student has got' })
  get(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.tests.get(tenant.id, id);
  }

  @Patch(':id')
  @RequirePermissions('exams:update')
  @ApiOperation({ summary: 'Change the window, time allowed, or when results are shown' })
  async update(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateOnlineTestDto,
  ) {
    await this.assertTeaches(tenant.id, user.id, id);
    return this.tests.update(tenant.id, id, dto);
  }

  @Delete(':id')
  @RequirePermissions('exams:delete')
  @ApiOperation({ summary: 'Remove the test; marks already given stay' })
  async remove(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.assertTeaches(tenant.id, user.id, id);
    return this.tests.remove(tenant.id, id);
  }

  @Post(':id/release')
  @HttpCode(200)
  @RequirePermissions('exams:update')
  @ApiOperation({ summary: 'Show students their marks now' })
  async release(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.assertTeaches(tenant.id, user.id, id);
    return this.tests.release(tenant.id, id);
  }

  @Delete(':id/release')
  @RequirePermissions('exams:update')
  @ApiOperation({ summary: 'Hide the marks again' })
  async withhold(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.assertTeaches(tenant.id, user.id, id);
    return this.tests.withhold(tenant.id, id);
  }

  @Get(':id/attempts/:attemptId')
  @RequirePermissions('exams:view')
  @ApiOperation({ summary: "A student's answers with the marking scheme, for marking" })
  attempt(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
  ) {
    return this.tests.attemptForMarking(tenant.id, id, attemptId);
  }

  @Put(':id/attempts/:attemptId/marks')
  @RequirePermissions('exams:update')
  @ApiOperation({ summary: 'Mark written answers (or change an automatic mark)' })
  async mark(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() dto: MarkAttemptDto,
  ) {
    await this.assertTeaches(tenant.id, user.id, id);
    return this.tests.markAttempt(tenant.id, id, attemptId, dto);
  }

  @Post(':id/attempts/:attemptId/extend')
  @HttpCode(200)
  @RequirePermissions('exams:update')
  @ApiOperation({ summary: 'Give one student more time (reopens a handed-in test)' })
  async extend(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() dto: ExtendAttemptDto,
  ) {
    await this.assertTeaches(tenant.id, user.id, id);
    return this.tests.extendAttempt(tenant.id, id, attemptId, dto.minutes);
  }
}
