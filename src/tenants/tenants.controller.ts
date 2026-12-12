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
import { firstFile } from '../common/utils/multipart';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import { SchoolBrandingService } from './branding.service';
import { UpdateSchoolSiteDto } from './dto/update-school-site.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';
import { SchoolSiteService } from './school-site.service';
import { TenantsService } from './tenants.service';

@ApiTags('tenants')
@ApiBearerAuth()
@RequireTenant()
@Controller('tenants')
export class TenantsController {
  constructor(
    private readonly tenantsService: TenantsService,
    private readonly branding: SchoolBrandingService,
    private readonly site: SchoolSiteService,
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
    const upload = await readUpload(req);
    return this.branding.setLogo(tenant.id, user.id, upload);
  }

  @Delete('me/logo')
  @RequirePermissions('school-settings:update')
  @ApiOperation({ summary: 'Remove the school logo' })
  removeLogo(@CurrentTenant() tenant: Tenant, @CurrentUser() user: SafeUser) {
    return this.branding.removeLogo(tenant.id, user.id);
  }

  // ── Public landing page (<subdomain>.<root domain>) ──────────────────────

  @Get('me/site')
  @RequirePermissions('school-settings:view')
  @ApiOperation({ summary: "Get this school's public landing page content" })
  getSite(@CurrentTenant() tenant: Tenant) {
    return this.site.get(tenant.id);
  }

  @Patch('me/site')
  @RequirePermissions('school-settings:update')
  @ApiOperation({
    summary: 'Update the landing page: copy, colours, contact, sections, publish',
  })
  updateSite(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Body() dto: UpdateSchoolSiteDto,
  ) {
    return this.site.update(tenant.id, user.id, dto);
  }

  @Post('me/site/hero')
  @RequirePermissions('school-settings:update')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload the landing page banner: multipart "file", PNG/JPEG/WebP up to 5MB',
  })
  async setSiteHero(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Req() req: FastifyRequest,
  ) {
    const upload = await readUpload(req);
    return this.site.setHero(tenant.id, user.id, upload);
  }

  @Delete('me/site/hero')
  @RequirePermissions('school-settings:update')
  @ApiOperation({ summary: 'Remove the landing page banner' })
  removeSiteHero(@CurrentTenant() tenant: Tenant, @CurrentUser() user: SafeUser) {
    return this.site.removeHero(tenant.id, user.id);
  }
}

async function readUpload(
  req: FastifyRequest,
): Promise<{ buffer: Buffer; mimeType: string }> {
  const file = await firstFile(req);
  if (!file) throw new BadRequestException('No file uploaded');
  try {
    return { buffer: await file.toBuffer(), mimeType: file.mimetype };
  } catch {
    // toBuffer() throws when the multipart size limit truncated the stream.
    throw new BadRequestException('The file is too large');
  }
}
