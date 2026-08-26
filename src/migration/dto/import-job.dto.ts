import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ImportEntity, ImportMode } from '@prisma/client';
import {
  IsEnum,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class CreateImportJobDto {
  @ApiProperty({ enum: ImportEntity })
  @IsEnum(ImportEntity)
  entity: ImportEntity;

  @ApiProperty({ description: 'Campus the imported records belong to' })
  @IsUUID()
  campusId: string;

  @ApiPropertyOptional({
    enum: ImportMode,
    default: ImportMode.CREATE_ONLY,
    description:
      'CREATE_ONLY leaves existing records untouched; UPSERT overwrites them',
  })
  @IsOptional()
  @IsEnum(ImportMode)
  mode?: ImportMode;

  @ApiPropertyOptional({
    example: 'Zeraki',
    description: 'The system this data came from — stamped on every record',
  })
  @IsOptional()
  @IsString()
  @MaxLength(60)
  sourceSystem?: string;

  @ApiPropertyOptional({ description: 'Required for enrollments, results and finance' })
  @IsOptional()
  @IsUUID()
  academicYearId?: string;

  @ApiPropertyOptional({ description: 'Narrows term-scoped rows' })
  @IsOptional()
  @IsUUID()
  termId?: string;
}
