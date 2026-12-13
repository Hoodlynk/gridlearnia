import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { SiteEnquiryStatus } from '@prisma/client';
import { IsEnum, IsObject, IsOptional } from 'class-validator';

/**
 * The editor's autosave. `content` is checked by normaliseSiteContent (a
 * strict allow-list with its own readable errors), not by class-validator.
 */
export class SaveSiteDraftDto {
  @ApiProperty({ description: 'SiteContent (see src/tenants/site-content.ts)', type: Object })
  @IsObject()
  content: Record<string, unknown>;
}

export class ListSiteEnquiriesQueryDto {
  @ApiPropertyOptional({ enum: SiteEnquiryStatus })
  @IsOptional()
  @IsEnum(SiteEnquiryStatus)
  status?: SiteEnquiryStatus;
}

export class UpdateSiteEnquiryDto {
  @ApiProperty({ enum: SiteEnquiryStatus })
  @IsEnum(SiteEnquiryStatus)
  status: SiteEnquiryStatus;
}
