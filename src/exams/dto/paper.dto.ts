import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ExamPaperStatus, QuestionDifficulty, QuestionType } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class PaperSectionDto {
  @ApiProperty({ example: 'A', description: 'Stable id that items refer to' })
  @IsString()
  @Matches(/^[A-Za-z0-9_-]{1,40}$/)
  id: string;

  @ApiProperty({ example: 'Section A' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  title: string;

  @ApiPropertyOptional({ example: 'Answer all the questions in this section.' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  instructions?: string;
}

export class CreatePaperDto {
  @ApiProperty()
  @IsUUID()
  subjectId: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  gradeId?: string;

  @ApiProperty({ example: 'End of Term 1 Examination' })
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  title: string;

  @ApiPropertyOptional({ example: '121/1' })
  @IsOptional()
  @IsString()
  @MaxLength(30)
  paperCode?: string;

  @ApiPropertyOptional({ example: 120 })
  @IsOptional()
  @IsInt()
  @Min(5)
  @Max(600)
  durationMinutes?: number;

  @ApiPropertyOptional({ description: 'Instructions to candidates, one per line' })
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  instructions?: string;

  @ApiPropertyOptional({ type: [PaperSectionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => PaperSectionDto)
  sections?: PaperSectionDto[];
}

export class UpdatePaperDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  gradeId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(150)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(30)
  paperCode?: string;

  @ApiPropertyOptional({ description: '0 clears it' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(600)
  durationMinutes?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(3000)
  instructions?: string;

  @ApiPropertyOptional({ type: [PaperSectionDto] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => PaperSectionDto)
  sections?: PaperSectionDto[];

  @ApiPropertyOptional({ enum: ExamPaperStatus })
  @IsOptional()
  @IsEnum(ExamPaperStatus)
  status?: ExamPaperStatus;
}

export class PaperItemDto {
  @ApiProperty()
  @IsUUID()
  questionId: string;

  @ApiProperty()
  @IsString()
  @MaxLength(40)
  sectionId: string;

  @ApiPropertyOptional({ description: "Marks on this paper, when not the question's own" })
  @IsOptional()
  @IsNumber()
  @Min(0.5)
  @Max(1000)
  marks?: number;
}

export class SetPaperItemsDto {
  @ApiProperty({ type: [PaperItemDto], description: 'Every question on the paper, in order' })
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PaperItemDto)
  items: PaperItemDto[];
}

export class DifficultyMixDto {
  @ApiProperty({ example: 30 })
  @IsNumber()
  @Min(0)
  @Max(100)
  EASY: number;

  @ApiProperty({ example: 50 })
  @IsNumber()
  @Min(0)
  @Max(100)
  MEDIUM: number;

  @ApiProperty({ example: 20 })
  @IsNumber()
  @Min(0)
  @Max(100)
  HARD: number;
}

export class BlueprintSectionDto {
  @ApiProperty()
  @IsString()
  @MaxLength(40)
  sectionId: string;

  @ApiProperty({ example: 40 })
  @IsNumber()
  @Min(1)
  @Max(1000)
  marks: number;

  @ApiPropertyOptional({ enum: QuestionType, isArray: true })
  @IsOptional()
  @IsArray()
  @IsEnum(QuestionType, { each: true })
  types?: QuestionType[];

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(50)
  topics?: string[];

  @ApiPropertyOptional({ type: DifficultyMixDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => DifficultyMixDto)
  difficulty?: DifficultyMixDto;
}

export class GeneratePaperDto {
  @ApiProperty({ type: [BlueprintSectionDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => BlueprintSectionDto)
  sections: BlueprintSectionDto[];

  @ApiPropertyOptional({
    description: 'Leave out questions used on other papers in the last 12 months',
    default: true,
  })
  @IsOptional()
  @IsBoolean()
  avoidRecent?: boolean;
}

export class CreateAssessmentsFromPaperDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @IsUUID('all', { each: true })
  classIds: string[];

  @ApiPropertyOptional({ description: "Assessment name; the paper's title when left out" })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  termId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  date?: string;

  @ApiPropertyOptional({ description: 'Exam series the assessments belong to' })
  @IsOptional()
  @IsUUID()
  seriesId?: string;
}

export const DIFFICULTIES: QuestionDifficulty[] = ['EASY', 'MEDIUM', 'HARD'];
