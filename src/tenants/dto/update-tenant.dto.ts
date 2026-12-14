import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsObject, IsOptional, IsString, Length, Matches } from 'class-validator';

export class UpdateTenantDto {
  @ApiPropertyOptional({ example: 'Acme Inc' })
  @IsOptional()
  @IsString()
  @Length(2, 255)
  name?: string;

  @ApiPropertyOptional({ example: 'UG', description: 'ISO 3166-1 alpha-2' })
  @IsOptional()
  @Matches(/^[A-Z]{2}$/, { message: 'country must be a two-letter code, e.g. UG' })
  country?: string;

  @ApiPropertyOptional({ example: 'UGX', description: 'ISO 4217: what fees are billed in' })
  @IsOptional()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be a three-letter code, e.g. UGX' })
  currency?: string;

  @ApiPropertyOptional({ example: 'Africa/Kampala', description: 'IANA time zone' })
  @IsOptional()
  @IsString()
  @Length(3, 60)
  timezone?: string;

  @ApiPropertyOptional({ example: { theme: 'dark' } })
  @IsOptional()
  @IsObject()
  settings?: Record<string, unknown>;
}
