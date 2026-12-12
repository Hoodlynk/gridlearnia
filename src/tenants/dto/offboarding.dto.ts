import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';

export class PurgeTenantDto {
  @ApiProperty({ description: "The school's subdomain, typed to confirm" })
  @IsString()
  @MaxLength(100)
  confirmSubdomain: string;
}

export class RestoreTenantDto {
  @ApiProperty({ description: 'Storage key returned by POST /platform/tenants/:id/export' })
  @IsString()
  @MaxLength(300)
  @Matches(/\/offboarding-exports\/[0-9a-f-]{36}\/[\w-]+\.ndjson\.gz$/)
  exportKey: string;
}
