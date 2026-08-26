import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { FastifyRequest } from 'fastify';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import { SchoolBrandingService } from './branding.service';
import { UpdateTenantDto } from './dto/update-tenant.dto';
import { TenantsService } from './tenants.service';

@ApiTags('tenants')
@ApiBearerAuth()
@RequireTenant()
@Controller('tenants')
export class TenantsController {
  constructor(
    private readonly tenantsService: TenantsService,
    private readonly branding: SchoolBrandingService,
  ) {}

  @Get('me')
  @RequirePermissions('school-settings:view')
  @ApiOperation({ summary: 'Get the current school with usage overview' })
  getCurrent(@CurrentTenant() tenant: Tenant) {
    return this.tenantsService.getOverview(tenant);
  }

  @Patch('me')
  @RequirePermissions('school-settings:update')
  @ApiOperation({ summary: 'Update school name/settings (Director)' })
  update(@CurrentTenant() tenant: Tenant, @Body() dto: UpdateTenantDto) {
    return this.tenantsService.update(tenant.id, dto);
  }

  @Get('me/logo')
  @RequirePermissions('school-settings:view')
  @ApiOperation({
    summary: 'Signed URL for the school logo used on exports and on screen',
  })
  getLogo(@CurrentTenant() tenant: Tenant) {
    return this.branding.getLogo(tenant.id);
  }

  @Post('me/logo')
  @RequirePermissions('school-settings:update')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload the school logo — multipart "file", PNG or JPEG up to 2MB',
  })
  async setLogo(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Req() req: FastifyRequest,
  ) {
    const file = await req.file();
    if (!file) throw new BadRequestException('No file uploaded');

    let buffer: Buffer;
    try {
      buffer = await file.toBuffer();
    } catch {
      // toBuffer() throws when the multipart size limit truncated the stream.
      throw new BadRequestException('The file is too large');
    }

    return this.branding.setLogo(tenant.id, user.id, {
      buffer,
      mimeType: file.mimetype,
    });
  }

  @Delete('me/logo')
  @RequirePermissions('school-settings:update')
  @ApiOperation({ summary: 'Remove the school logo' })
  removeLogo(@CurrentTenant() tenant: Tenant, @CurrentUser() user: SafeUser) {
    return this.branding.removeLogo(tenant.id, user.id);
  }
}
