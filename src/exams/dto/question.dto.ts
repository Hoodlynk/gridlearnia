import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { QuestionDifficulty, QuestionType } from '@prisma/client';
import {
  IsEnum,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

export class CreateQuestionDto {
  @ApiProperty()
  @IsUUID()
  subjectId: string;

  @ApiPropertyOptional({ description: 'The level (grade/form) it is written for' })
  @IsOptional()
  @IsUUID()
  gradeId?: string;

  @ApiPropertyOptional({ example: 'Fractions' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  topic?: string;

  @ApiPropertyOptional({ example: 'Adding fractions' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  subTopic?: string;

  @ApiProperty({ enum: QuestionType })
  @IsEnum(QuestionType)
  type: QuestionType;

  @ApiPropertyOptional({ enum: QuestionDifficulty, default: 'MEDIUM' })
  @IsOptional()
  @IsEnum(QuestionDifficulty)
  difficulty?: QuestionDifficulty;

  @ApiPropertyOptional({ description: 'Ignored for STRUCTURED questions (the parts add up)' })
  @IsOptional()
  @IsNumber()
  marks?: number;

  @ApiProperty({
    description: 'The question, shaped by type: stem, options, parts, pairs, answers',
    example: {
      stem: 'What is 1/2 + 1/4?',
      options: [
        { text: '3/4', correct: true },
        { text: '2/6', correct: false },
      ],
    },
  })
  @IsObject()
  content: Record<string, unknown>;
}

export class UpdateQuestionDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  subjectId?: string;

  @ApiPropertyOptional({ description: 'Empty string clears it' })
  @IsOptional()
  @IsString()
  gradeId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  topic?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(150)
  subTopic?: string;

  @ApiPropertyOptional({ enum: QuestionType })
  @IsOptional()
  @IsEnum(QuestionType)
  type?: QuestionType;

  @ApiPropertyOptional({ enum: QuestionDifficulty })
  @IsOptional()
  @IsEnum(QuestionDifficulty)
  difficulty?: QuestionDifficulty;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  marks?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsObject()
  content?: Record<string, unknown>;
}

export interface QuestionFilters {
  subjectId?: string;
  gradeId?: string;
  topic?: string;
  type?: QuestionType;
  difficulty?: QuestionDifficulty;
  search?: string;
  page?: number;
}
