import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { ForPersona } from '../rbac/decorators/access.decorator';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import { DashboardsService } from './dashboards.service';

/** Home pages for staff personas (the leadership overview reads the modules directly). */
@ApiTags('dashboards')
@ApiBearerAuth()
@RequireTenant()
@Controller('dashboards')
export class DashboardsController {
  constructor(private readonly dashboards: DashboardsService) {}

  @Get('teacher')
  @ForPersona('staff')
  @ApiOperation({ summary: "A teacher's day: lessons, classes, registers and marks to enter" })
  teacher(@CurrentTenant() tenant: Tenant, @CurrentUser() user: SafeUser) {
    return this.dashboards.teacher(tenant.id, user.id);
  }

  @Get('finance')
  @RequirePermissions('finance:view')
  @ApiOperation({ summary: 'Collections, what is owed, and recent payments' })
  finance(@CurrentTenant() tenant: Tenant) {
    return this.dashboards.finance(tenant.id);
  }
}
