import { Module } from '@nestjs/common';
import { SchoolBrandingService } from './branding.service';
import { CampusesController } from './campuses.controller';
import { CampusesService } from './campuses.service';
import { PlatformCampusesController } from './platform-campuses.controller';
import { PlatformTenantModulesController } from './platform-tenant-modules.controller';
import { PlatformTenantsController } from './platform-tenants.controller';
import { OffboardingService } from './offboarding/offboarding.service';
import { SchoolSiteService } from './school-site.service';
import { SiteEnquiriesService } from './site-enquiries.service';
import { SiteImagesService } from './site-images.service';
import { TenantModulesService } from './tenant-modules.service';
import { TenantsController } from './tenants.controller';
import { TenantsService } from './tenants.service';

@Module({
  controllers: [
    TenantsController,
    CampusesController,
    PlatformTenantsController,
    PlatformCampusesController,
    PlatformTenantModulesController,
  ],
  providers: [
    TenantsService,
    CampusesService,
    TenantModulesService,
    SchoolBrandingService,
    SchoolSiteService,
    SiteImagesService,
    SiteEnquiriesService,
    OffboardingService,
  ],
})
export class TenantsModule {}
