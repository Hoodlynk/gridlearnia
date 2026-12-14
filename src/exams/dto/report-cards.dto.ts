import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CommentKind } from '@prisma/client';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class ReportCardsQueryDto {
  @ApiProperty()
  @IsUUID()
  gradeId: string;

  @ApiPropertyOptional({ description: 'One stream; positions stay level-wide' })
  @IsOptional()
  @IsUUID()
  classId?: string;
}

export class ReportCardsPdfQueryDto extends ReportCardsQueryDto {
  @ApiPropertyOptional({ description: 'Only these students (comma-separated enrollment ids)' })
  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.split(',').filter(Boolean) : value,
  )
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  enrollmentIds?: string[];
}

export class RemarkEntryDto {
  @ApiProperty()
  @IsUUID()
  enrollmentId: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(600)
  classTeacherComment?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(600)
  principalComment?: string | null;

  @ApiPropertyOptional({ description: 'Remarks by subject id; replaces the ones given' })
  @IsOptional()
  @IsObject()
  subjectComments?: Record<string, string>;

  @ApiPropertyOptional({ description: 'CBC competency and value ratings by name' })
  @IsOptional()
  @IsObject()
  competencies?: Record<string, string>;
}

export class SaveRemarksDto {
  @ApiProperty({ type: [RemarkEntryDto] })
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => RemarkEntryDto)
  entries: RemarkEntryDto[];
}

export class FillRemarksDto extends ReportCardsQueryDto {}

export class SendReportCardsDto extends ReportCardsQueryDto {
  @ApiPropertyOptional({ description: 'Only these students; default every card in scope' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  enrollmentIds?: string[];

  @ApiPropertyOptional({ description: 'Skip students whose card was already sent' })
  @IsOptional()
  @IsBoolean()
  skipSent?: boolean;
}

export class CommentBankEntryDto {
  @ApiProperty({ enum: CommentKind })
  @IsEnum(CommentKind)
  kind: CommentKind;

  @ApiPropertyOptional({ nullable: true, example: 'B+' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(30)
  band?: string | null;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(400)
  text: string;
}

export class UpdateCommentBankEntryDto {
  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(30)
  band?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(400)
  text?: string;
}

export class ReportCardSettingsDto {
  @ApiPropertyOptional({ nullable: true, example: 'Mrs. J. Wanjiku' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(120)
  principalName?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  showFeeBalance?: boolean;

  @ApiPropertyOptional({ nullable: true, example: 'School reopens with full fees.' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(300)
  note?: string | null;
}

