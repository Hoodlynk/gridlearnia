import {
  Body,
  Controller,
  Delete,
  Get,
  Ip,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { SafeUser } from '../common/types';
import { RequireSuperAdmin } from '../rbac/decorators/require-super-admin.decorator';
import { PurgeTenantDto, RestoreTenantDto } from './dto/offboarding.dto';
import { PlatformUpdateTenantDto } from './dto/platform-update-tenant.dto';
import { OffboardingService } from './offboarding/offboarding.service';
import { QuotaService } from '../quotas/quota.service';
import { TenantsService } from './tenants.service';

/** Platform staff only. */
@ApiTags('platform')
@ApiBearerAuth()
@RequireSuperAdmin()
@Controller('platform/tenants')
export class PlatformTenantsController {
  constructor(
    private readonly tenantsService: TenantsService,
    private readonly offboarding: OffboardingService,
    private readonly quotas: QuotaService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List every school with its user count (SUPER_ADMIN)' })
  findAll() {
    return this.tenantsService.listForPlatform();
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Update a school: tier, status, user cap (SUPER_ADMIN)' })
  update(
    @CurrentUser() actor: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PlatformUpdateTenantDto,
    @Ip() ip: string,
  ) {
    return this.tenantsService.updateForPlatform(id, dto, actor.id, ip);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Soft-delete a school (SUPER_ADMIN)' })
  remove(
    @CurrentUser() actor: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Ip() ip: string,
  ) {
    return this.tenantsService.deleteForPlatform(id, actor.id, ip);
  }

  @Get(':id/usage')
  @ApiOperation({ summary: "A school's usage against its plan limits (SUPER_ADMIN)" })
  usage(@Param('id', ParseUUIDPipe) id: string) {
    return this.quotas.usage(id);
  }

  @Post(':id/export')
  @ApiOperation({
    summary: "Export everything a school owns (gzipped NDJSON) and return a short-lived download link (SUPER_ADMIN)",
  })
  export(@CurrentUser() actor: SafeUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.offboarding.exportToStorage(id, actor.id);
  }

  @Post(':id/undelete')
  @ApiOperation({ summary: 'Undo a soft delete; the school comes back suspended (SUPER_ADMIN)' })
  undelete(@CurrentUser() actor: SafeUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.offboarding.undelete(id, actor.id);
  }

  @Post(':id/purge')
  @ApiOperation({
    summary: 'Permanently delete a soft-deleted school after the retention period and an export (SUPER_ADMIN)',
  })
  purge(
    @CurrentUser() actor: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PurgeTenantDto,
  ) {
    return this.offboarding.purge(id, dto.confirmSubdomain, actor.id);
  }

  @Post('restore')
  @ApiOperation({ summary: 'Rebuild a purged school from one of its exports (SUPER_ADMIN)' })
  restore(@CurrentUser() actor: SafeUser, @Body() dto: RestoreTenantDto) {
    return this.offboarding.restoreFromStorage(dto.exportKey, actor.id);
  }
}
