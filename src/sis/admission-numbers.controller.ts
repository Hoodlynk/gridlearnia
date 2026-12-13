import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import { AdmissionNumbersService } from './admission-numbers.service';
import { UpdateAdmissionPrefixDto } from './dto/admission-prefix.dto';

@ApiTags('sis')
@ApiBearerAuth()
@RequireTenant()
@Controller('sis/admission-numbers')
export class AdmissionNumbersController {
  constructor(private readonly service: AdmissionNumbersService) {}

  @Get()
  @RequirePermissions('student-records:view')
  @ApiOperation({ summary: 'The letters in use and the next admission number' })
  get(@CurrentTenant() tenant: Tenant) {
    return this.service.describe(tenant.id);
  }

  @Get('settings')
  @RequirePermissions('school-settings:view')
  @ApiOperation({
    summary: 'Admission number settings, for the school settings page',
  })
  settings(@CurrentTenant() tenant: Tenant) {
    return this.service.describe(tenant.id);
  }

  @Patch('settings')
  @RequirePermissions('school-settings:update')
  @ApiOperation({
    summary:
      "Set the letters new admission numbers start with (empty: the school's initials)",
  })
  update(
    @CurrentTenant() tenant: Tenant,
    @Body() dto: UpdateAdmissionPrefixDto,
  ) {
    return this.service.setPrefix(tenant.id, dto.prefix);
  }
}
