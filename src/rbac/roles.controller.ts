import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { FastifyReply } from 'fastify';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { RequirePermissions } from './decorators/require-permissions.decorator';
import { CreateRoleDto, ExplainQueryDto, UpdateRoleDto } from './dto/roles.dto';
import { RolesService } from './roles.service';

@ApiTags('rbac')
@ApiBearerAuth()
@RequireTenant()
@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @RequirePermissions('user-management:view')
  @ApiOperation({ summary: 'Roles in this school: system, edited and the school’s own' })
  list(@CurrentTenant() tenant: Tenant) {
    return this.roles.list(tenant.id);
  }

  @Get('permissions')
  @RequirePermissions('user-management:view')
  @ApiOperation({ summary: 'The permission catalogue: modules, actions, labels, sensitivity' })
  catalogue() {
    return this.roles.catalogue();
  }

  @Get('explain')
  @RequirePermissions('user-management:view')
  @ApiOperation({ summary: 'Why a member can or cannot do something' })
  explain(@CurrentTenant() tenant: Tenant, @Query() q: ExplainQueryDto) {
    return this.roles.explain(tenant.id, q.userId, q.permission);
  }

  @Get('access-review')
  @RequirePermissions('user-management:view')
  @ApiOperation({ summary: 'Everyone with a role, their roles and sensitive access' })
  review(@CurrentTenant() tenant: Tenant) {
    return this.roles.review(tenant.id);
  }

  @Get('access-review/export')
  @RequirePermissions('user-management:export')
  @ApiOperation({ summary: 'The access review as CSV' })
  async reviewCsv(@CurrentTenant() tenant: Tenant, @Res() reply: FastifyReply) {
    const csv = await this.roles.reviewCsv(tenant.id);
    const day = new Date().toISOString().slice(0, 10);
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="access-review-${day}.csv"`)
      .send(csv);
  }

  @Post('access-review/complete')
  @HttpCode(200)
  @RequirePermissions('user-management:manage')
  @ApiOperation({ summary: 'Record that everyone’s access was reviewed today' })
  completeReview(@CurrentTenant() tenant: Tenant, @CurrentUser() actor: SafeUser) {
    return this.roles.completeReview(tenant.id, actor.id);
  }

  @Post()
  @RequirePermissions('user-management:manage')
  @ApiOperation({ summary: 'Create a role for this school' })
  create(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() actor: SafeUser,
    @Body() dto: CreateRoleDto,
  ) {
    return this.roles.create(tenant.id, actor.id, dto);
  }

  @Patch(':key')
  @RequirePermissions('user-management:manage')
  @ApiOperation({ summary: 'Edit a role (a system role is copied for this school first)' })
  update(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() actor: SafeUser,
    @Param('key') key: string,
    @Body() dto: UpdateRoleDto,
  ) {
    return this.roles.update(tenant.id, actor.id, key, dto);
  }

  @Post(':key/reset')
  @HttpCode(200)
  @RequirePermissions('user-management:manage')
  @ApiOperation({ summary: 'Put an edited system role back to the default' })
  reset(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() actor: SafeUser,
    @Param('key') key: string,
  ) {
    return this.roles.reset(tenant.id, actor.id, key);
  }

  @Post(':key/archive')
  @HttpCode(200)
  @RequirePermissions('user-management:manage')
  @ApiOperation({ summary: 'Archive a school role: it stops granting anything' })
  archive(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() actor: SafeUser,
    @Param('key') key: string,
  ) {
    return this.roles.setArchived(tenant.id, actor.id, key, true);
  }

  @Delete(':key/archive')
  @RequirePermissions('user-management:manage')
  @ApiOperation({ summary: 'Restore an archived school role' })
  restore(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() actor: SafeUser,
    @Param('key') key: string,
  ) {
    return this.roles.setArchived(tenant.id, actor.id, key, false);
  }
}
