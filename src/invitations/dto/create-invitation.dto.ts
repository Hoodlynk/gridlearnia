import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class CreateInvitationDto {
  @ApiProperty({ example: 'teacher@example.com' })
  @IsEmail()
  @MaxLength(255)
  email: string;

  @ApiProperty({
    example: ['TEACHER', 'CLASS_TEACHER'],
    description:
      'Roles granted on acceptance. SUPER_ADMIN, ORGANIZATION_ADMIN, PARENT and STUDENT cannot be invited; every role must be within your own access.',
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @Matches(/^[A-Z][A-Z0-9_]{1,49}$/, { each: true })
  roleKeys: string[];

  @ApiPropertyOptional({ description: 'Your password, when a role is sensitive (step-up)' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  password?: string;
}

export class InviteGuardianDto {
  @ApiPropertyOptional({ description: "Defaults to the guardian's email on record" })
  @IsOptional()
  @IsEmail()
  @MaxLength(255)
  email?: string;
}
