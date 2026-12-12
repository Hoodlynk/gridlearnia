import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { HEX_COLOUR, MAX_HIGHLIGHTS } from '../school-site.constants';

const HTTPS_URL = { protocols: ['https'], require_protocol: true };

export class SiteHighlightDto {
  @ApiPropertyOptional({ example: 'Small classes' })
  @IsString()
  @Length(2, 60)
  title: string;

  @ApiPropertyOptional({ example: 'No more than 25 learners per class.' })
  @IsString()
  @Length(2, 280)
  text: string;
}

export class SiteSocialsDto {
  @IsOptional() @IsUrl(HTTPS_URL) @MaxLength(255) facebook?: string;
  @IsOptional() @IsUrl(HTTPS_URL) @MaxLength(255) instagram?: string;
  @IsOptional() @IsUrl(HTTPS_URL) @MaxLength(255) x?: string;
  @IsOptional() @IsUrl(HTTPS_URL) @MaxLength(255) youtube?: string;
  @IsOptional() @IsUrl(HTTPS_URL) @MaxLength(255) linkedin?: string;
  @IsOptional() @IsUrl(HTTPS_URL) @MaxLength(255) tiktok?: string;
}

export class SiteSectionsDto {
  @IsOptional() @IsBoolean() about?: boolean;
  @IsOptional() @IsBoolean() highlights?: boolean;
  @IsOptional() @IsBoolean() programmes?: boolean;
  @IsOptional() @IsBoolean() campuses?: boolean;
  @IsOptional() @IsBoolean() admissions?: boolean;
  @IsOptional() @IsBoolean() contact?: boolean;
}

/**
 * Everything a school admin can change on their landing page. Every field is
 * optional: omit it to leave it alone, send null to clear it. There is no
 * tenantId or subdomain here on purpose: the school is always the caller's
 * own (from the session), and the address is set by the platform.
 */
export class UpdateSchoolSiteDto {
  @ApiPropertyOptional({ description: 'Show the page publicly' })
  @IsOptional()
  @IsBoolean()
  published?: boolean;

  @ApiPropertyOptional({ example: 'Nurturing curious minds since 1998' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  tagline?: string | null;

  @ApiPropertyOptional({ example: 'Strive to excel' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  motto?: string | null;

  @ApiPropertyOptional({ description: 'About the school, plain text' })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  about?: string | null;

  @ApiPropertyOptional({ example: 1998 })
  @IsOptional()
  @IsInt()
  @Min(1800)
  @Max(2100)
  foundedYear?: number | null;

  @ApiPropertyOptional({ example: '#1f3a8a' })
  @IsOptional()
  @Matches(HEX_COLOUR, { message: 'brandPrimary must be a hex colour like #1f3a8a' })
  brandPrimary?: string | null;

  @ApiPropertyOptional({ example: '#a3e635' })
  @IsOptional()
  @Matches(HEX_COLOUR, { message: 'brandSecondary must be a hex colour like #a3e635' })
  brandSecondary?: string | null;

  @ApiPropertyOptional({ type: [SiteHighlightDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_HIGHLIGHTS)
  @ValidateNested({ each: true })
  @Type(() => SiteHighlightDto)
  highlights?: SiteHighlightDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  admissionsOpen?: boolean;

  @ApiPropertyOptional({ example: 'Applications for the 2027 intake close on 30 November.' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  admissionsNote?: string | null;

  @ApiPropertyOptional({ example: 'admissions@sunrise.ac.ke' })
  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  publicEmail?: string | null;

  @ApiPropertyOptional({ example: '+254 700 000 000' })
  @IsOptional()
  @IsString()
  @Matches(/^[+()0-9 -]{7,40}$/, { message: 'phone may only contain digits, spaces, +, - and brackets' })
  phone?: string | null;

  @ApiPropertyOptional({ example: 'Ngong Road, Nairobi' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  address?: string | null;

  @ApiPropertyOptional({ example: 'https://sunrise.ac.ke' })
  @IsOptional()
  @IsUrl(HTTPS_URL)
  @MaxLength(255)
  website?: string | null;

  @ApiPropertyOptional({ type: SiteSocialsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SiteSocialsDto)
  socials?: SiteSocialsDto;

  @ApiPropertyOptional({ type: SiteSectionsDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => SiteSectionsDto)
  sections?: SiteSectionsDto;
}
