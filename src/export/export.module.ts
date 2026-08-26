import { Global, Module } from '@nestjs/common';
import { BrandingService } from './branding.service';
import { ExportService } from './export.service';

/**
 * Branded downloads. Global because every domain module (SIS, staff, finance)
 * exports something, and none of them should have to import a formatting
 * module to do it.
 */
@Global()
@Module({
  providers: [BrandingService, ExportService],
  exports: [BrandingService, ExportService],
})
export class ExportModule {}
