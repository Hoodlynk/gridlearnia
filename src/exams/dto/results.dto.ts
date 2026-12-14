import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDateString,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class CreateSeriesDto {
  @ApiProperty({ example: 'End of Term 2 Examinations 2026' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name: string;

  @ApiProperty()
  @IsUUID()
  academicYearId: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  termId?: string;

  @ApiPropertyOptional({ example: '2026-07-20' })
  @IsOptional()
  @IsDateString()
  startDate?: string;

  @ApiPropertyOptional({ type: [String], description: 'Assessments to put in the series' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  assessmentIds?: string[];
}

export class UpdateSeriesDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ description: 'null clears it' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  termId?: string | null;

  @ApiPropertyOptional({ description: 'null clears it' })
  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsDateString()
  startDate?: string | null;
}

export class SeriesAssessmentsDto {
  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  add?: string[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsUUID('all', { each: true })
  remove?: string[];
}

export class ResultsQueryDto {
  @ApiProperty({ description: 'The level (grade or form) to analyse' })
  @IsUUID()
  gradeId: string;

  @ApiPropertyOptional({ description: 'One class (stream) only' })
  @IsOptional()
  @IsUUID()
  classId?: string;

  @ApiPropertyOptional({
    description: "A series to compare with, or 'none'. Default: the one before",
  })
  @IsOptional()
  @IsString()
  compareTo?: string;
}

export class ResultsExportQueryDto extends ResultsQueryDto {
  @ApiPropertyOptional({ enum: ['csv', 'pdf'] })
  @IsOptional()
  @IsIn(['csv', 'pdf'])
  format?: string;
}

export class QuestionScoreEntryDto {
  @ApiProperty()
  @IsUUID()
  enrollmentId: string;

  @ApiProperty()
  @IsUUID()
  questionId: string;

  @ApiProperty({ nullable: true, description: 'null removes the mark' })
  @ValidateIf((_, v) => v !== null)
  @IsNumber()
  @Min(0)
  score: number | null;
}

export class SaveQuestionScoresDto {
  @ApiProperty({ type: [QuestionScoreEntryDto] })
  @IsArray()
  @ArrayMaxSize(10000)
  @ValidateNested({ each: true })
  @Type(() => QuestionScoreEntryDto)
  entries: QuestionScoreEntryDto[];
}

export class PaperAnalysisQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  seriesId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  classId?: string;
}
