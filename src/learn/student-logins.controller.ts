import { Body, Controller, Delete, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import { ClassLoginsDto } from './dto/student-logins.dto';
import { StudentLoginsService } from './student-logins.service';

/** Staff hand out student logins: one student, or a whole class at once. */
@ApiTags('students')
@ApiBearerAuth()
@RequireTenant()
@Controller('sis')
export class StudentLoginsController {
  constructor(private readonly logins: StudentLoginsService) {}

  @Post('students/:id/login')
  @HttpCode(200)
  @RequirePermissions('student-records:update')
  @ApiOperation({ summary: "Create the student's login, or give them a new password (shown once)" })
  issue(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.logins.issue(tenant.id, user.id, id);
  }

  @Delete('students/:id/login')
  @RequirePermissions('student-records:update')
  @ApiOperation({ summary: "Turn the student's login off and sign them out" })
  disable(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.logins.disable(tenant.id, user.id, id);
  }

  @Post('classes/:classId/student-logins')
  @HttpCode(200)
  @RequirePermissions('student-records:update')
  @ApiOperation({ summary: 'Logins for every student in a class, for printing slips' })
  issueForClass(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('classId', ParseUUIDPipe) classId: string,
    @Body() dto: ClassLoginsDto,
  ) {
    return this.logins.issueForClass(tenant.id, user.id, classId, dto.reset ?? false);
  }
}
