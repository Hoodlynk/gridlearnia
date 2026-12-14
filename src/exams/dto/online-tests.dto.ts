import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TestResultRelease } from '@prisma/client';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateOnlineTestDto {
  @ApiProperty()
  @IsUUID()
  examPaperId!: string;

  @ApiProperty({ type: [String], description: 'Classes that sit the test' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @IsUUID('all', { each: true })
  classIds!: string[];

  @ApiPropertyOptional({ description: "The paper's title when left out" })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  title?: string;

  @ApiProperty({ example: '2026-12-15T07:00:00.000Z' })
  @IsDateString()
  opensAt!: string;

  @ApiProperty({ example: '2026-12-15T09:00:00.000Z' })
  @IsDateString()
  closesAt!: string;

  @ApiProperty({ minimum: 1, maximum: 600 })
  @IsInt()
  @Min(1)
  @Max(600)
  durationMinutes!: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  shuffleQuestions?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  shuffleOptions?: boolean;

  @ApiPropertyOptional({ enum: TestResultRelease, default: TestResultRelease.AFTER_CLOSE })
  @IsOptional()
  @IsEnum(TestResultRelease)
  release?: TestResultRelease;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  termId?: string;

  @ApiPropertyOptional({ description: 'Exam series the marks count towards' })
  @IsOptional()
  @IsUUID()
  seriesId?: string;
}

export class UpdateOnlineTestDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  title?: string;

  @IsOptional()
  @IsDateString()
  opensAt?: string;

  @IsOptional()
  @IsDateString()
  closesAt?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(600)
  durationMinutes?: number;

  @IsOptional()
  @IsBoolean()
  shuffleQuestions?: boolean;

  @IsOptional()
  @IsBoolean()
  shuffleOptions?: boolean;

  @IsOptional()
  @IsEnum(TestResultRelease)
  release?: TestResultRelease;
}

export class MarkAttemptDto {
  @ApiProperty({
    description: 'Marks by question id; null clears a mark',
    example: { '7b0c…': 3 },
  })
  @IsObject()
  marks!: Record<string, number | null>;
}

export class ExtendAttemptDto {
  @ApiProperty({ description: 'Minutes from now the student has to finish', minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(240)
  minutes!: number;
}

export class SaveAnswersDto {
  @ApiProperty({ description: 'Answers by question id; null clears one' })
  @IsObject()
  answers!: Record<string, unknown>;

  @ApiPropertyOptional({ description: 'Times the student has left the test page so far' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10000)
  focusLosses?: number;
}
