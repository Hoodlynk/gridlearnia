import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FeeCategory, FeeFrequency } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class FeeItemDto {
  @ApiProperty({ example: 'Tuition' })
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  name: string;

  @ApiPropertyOptional({ enum: FeeCategory, default: FeeCategory.OTHER })
  @IsOptional()
  @IsEnum(FeeCategory)
  category?: FeeCategory;

  @ApiProperty({ example: 15000 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount: number;

  @ApiPropertyOptional({ enum: FeeFrequency, default: FeeFrequency.PER_TERM })
  @IsOptional()
  @IsEnum(FeeFrequency)
  frequency?: FeeFrequency;

  @ApiPropertyOptional({ description: 'Pin a PER_TERM item to one term' })
  @IsOptional()
  @IsUUID()
  termId?: string;

  @ApiPropertyOptional({
    default: true,
    description: 'Optional items are only billed to students opted in',
  })
  @IsOptional()
  @IsBoolean()
  isMandatory?: boolean;
}

export class CreateFeeStructureDto {
  @ApiProperty()
  @IsUUID()
  campusId: string;

  @ApiProperty()
  @IsUUID()
  academicYearId: string;

  @ApiPropertyOptional({ description: 'Omit to apply to every grade on the campus' })
  @IsOptional()
  @IsUUID()
  gradeId?: string;

  @ApiProperty({ example: 'Grade 4 — 2026' })
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  name: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({ type: [FeeItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => FeeItemDto)
  items: FeeItemDto[];
}

export class UpdateFeeStructureDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  description?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional({
    type: [FeeItemDto],
    description: 'When present, replaces the full item list',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => FeeItemDto)
  items?: FeeItemDto[];
}
