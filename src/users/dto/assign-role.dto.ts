import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';

export class AssignRoleDto {
  @ApiProperty({ example: 'TEACHER', description: 'Role key (see GET /roles)' })
  @IsString()
  @Matches(/^[A-Z][A-Z0-9_]{1,49}$/, {
    message: 'roleKey must be an UPPER_SNAKE_CASE role key',
  })
  roleKey: string;

  @ApiPropertyOptional({ description: 'Your password, when the role is sensitive (step-up)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  password?: string;
}
