import {
  BadRequestException,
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
  Query,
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
import {
  ListSiteEnquiriesQueryDto,
  SaveSiteDraftDto,
  UpdateSiteEnquiryDto,
} from './dto/site-builder.dto';
import { UpdateSchoolSiteDto } from './dto/update-school-site.dto';
import { UpdateTenantDto } from './dto/update-tenant.dto';
import { SchoolSiteService } from './school-site.service';
import { SiteEnquiriesService } from './site-enquiries.service';
import { SiteImagesService } from './site-images.service';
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
    private readonly siteImages: SiteImagesService,
    private readonly enquiries: SiteEnquiriesService,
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

  // ── Block-based website: draft, publish, photos, enquiries ───────────────

  @Put('me/site/draft')
  @RequirePermissions('school-settings:update')
  @ApiOperation({ summary: 'Autosave the website draft (body { content: SiteContent })' })
  saveSiteDraft(@CurrentTenant() tenant: Tenant, @Body() dto: SaveSiteDraftDto) {
    return this.site.saveDraft(tenant.id, dto.content);
  }

  @Post('me/site/publish')
  @HttpCode(200)
  @RequirePermissions('school-settings:update')
  @ApiOperation({ summary: 'Publish the website draft and put the site online' })
  publishSite(@CurrentTenant() tenant: Tenant, @CurrentUser() user: SafeUser) {
    return this.site.publish(tenant.id, user.id);
  }

  @Post('me/site/discard')
  @HttpCode(200)
  @RequirePermissions('school-settings:update')
  @ApiOperation({ summary: 'Discard the website draft and go back to the live version' })
  discardSiteDraft(@CurrentTenant() tenant: Tenant) {
    return this.site.discardDraft(tenant.id);
  }

  @Get('me/site/images')
  @RequirePermissions('school-settings:view')
  @ApiOperation({ summary: "The school's uploaded website photos, newest first (max 200)" })
  listSiteImages(@CurrentTenant() tenant: Tenant) {
    return this.siteImages.list(tenant.id);
  }

  @Post('me/site/images')
  @RequirePermissions('school-settings:update')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Upload a website photo: multipart "file", PNG/JPEG/WebP up to 5MB',
  })
  async uploadSiteImage(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Req() req: FastifyRequest,
  ) {
    const upload = await readUpload(req);
    return this.siteImages.upload(tenant.id, user.id, upload);
  }

  @Get('me/site/images/:id/url')
  @RequirePermissions('school-settings:view')
  @ApiOperation({ summary: 'A short-lived URL for one of the school’s website photos' })
  getSiteImageUrl(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.siteImages.url(tenant.id, id);
  }

  @Delete('me/site/images/:id')
  @RequirePermissions('school-settings:update')
  @ApiOperation({ summary: 'Delete a website photo' })
  deleteSiteImage(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.siteImages.remove(tenant.id, user.id, id);
  }

  @Get('me/site/enquiries')
  @RequirePermissions('school-settings:view')
  @ApiOperation({ summary: 'Messages sent through the website contact form, newest first' })
  listSiteEnquiries(@CurrentTenant() tenant: Tenant, @Query() query: ListSiteEnquiriesQueryDto) {
    return this.enquiries.list(tenant.id, query.status);
  }

  @Patch('me/site/enquiries/:id')
  @RequirePermissions('school-settings:update')
  @ApiOperation({ summary: 'Mark a website enquiry NEW or HANDLED' })
  updateSiteEnquiry(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSiteEnquiryDto,
  ) {
    return this.enquiries.setStatus(tenant.id, id, dto.status);
  }

  @Delete('me/site/enquiries/:id')
  @RequirePermissions('school-settings:update')
  @ApiOperation({ summary: 'Delete a website enquiry' })
  deleteSiteEnquiry(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.enquiries.remove(tenant.id, id);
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
