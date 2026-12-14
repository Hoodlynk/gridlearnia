import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';

export class ClassLoginsDto {
  @ApiPropertyOptional({
    default: false,
    description: 'Give students who already have a login a new password too',
  })
  @IsOptional()
  @IsBoolean()
  reset?: boolean;
}
