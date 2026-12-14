import { ApiPropertyOptional } from '@nestjs/swagger';
import { RoleScope } from '@prisma/client';
import {
  ArrayMaxSize,
  IsArray,
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
} from 'class-validator';

/** A password, sent again to confirm a sensitive change (step-up). */
export class StepUpDto {
  @ApiPropertyOptional({ description: 'Your password, when the change asks for it' })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  password?: string;
}

export class CreateRoleDto extends StepUpDto {
  @Length(2, 60)
  name!: string;

  @IsOptional()
  @MaxLength(200)
  description?: string;

  @ApiPropertyOptional({ description: 'Start from this system role (key), e.g. TEACHER' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  basedOn?: string;

  @ApiPropertyOptional({ type: [String], description: '`module:action` keys' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  permissions?: string[];

  @IsOptional()
  @IsEnum(RoleScope)
  scope?: RoleScope;
}

export class UpdateRoleDto extends StepUpDto {
  @IsOptional()
  @Length(2, 60)
  name?: string;

  @IsOptional()
  @MaxLength(200)
  description?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  permissions?: string[];

  @IsOptional()
  @IsEnum(RoleScope)
  scope?: RoleScope;
}

export class ExplainQueryDto {
  @IsUUID()
  userId!: string;

  @IsString()
  @MaxLength(80)
  permission!: string;
}
