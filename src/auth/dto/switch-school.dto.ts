import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsJWT, IsOptional, IsUUID } from 'class-validator';

export class SwitchSchoolDto {
  @ApiProperty({ description: 'A school the user is a member of' })
  @IsUUID()
  tenantId: string;

  @ApiPropertyOptional({
    description: "The current session's refresh token: that sign-in is ended so it can't keep acting in the old school",
  })
  @IsOptional()
  @IsJWT()
  refreshToken?: string;
}
