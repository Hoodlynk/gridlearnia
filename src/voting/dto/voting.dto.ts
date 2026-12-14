import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { VoteKind, VoteMethod, VotePassRule, VoteResultsRelease } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class ChoiceInputDto {
  @ApiProperty({ example: 'Amina Wekesa' })
  @IsString()
  @MaxLength(150)
  label!: string;

  @ApiPropertyOptional({ description: 'A candidate’s statement, or what the choice means' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}

export class QuestionInputDto {
  @ApiProperty({ example: 'Head girl' })
  @IsString()
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ enum: VoteMethod, description: 'Motions are always YES_NO' })
  @IsOptional()
  @IsEnum(VoteMethod)
  method?: VoteMethod;

  @ApiPropertyOptional({ description: 'For MULTIPLE: how many each voter may pick (the seats)' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  maxChoices?: number;

  @ApiPropertyOptional({ enum: VotePassRule })
  @IsOptional()
  @IsEnum(VotePassRule)
  passRule?: VotePassRule;

  @ApiPropertyOptional({
    description: 'Narrows who answers this question, within the vote’s voters',
    example: [{ type: 'students', classIds: ['…'] }],
  })
  @IsOptional()
  @IsArray()
  electorate?: unknown[];

  @ApiPropertyOptional({ type: [ChoiceInputDto], description: 'Left out for motions' })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => ChoiceInputDto)
  choices?: ChoiceInputDto[];
}

export class CreateVoteDto {
  @ApiProperty({ enum: VoteKind })
  @IsEnum(VoteKind)
  kind!: VoteKind;

  @ApiProperty({ example: 'Student council 2027' })
  @IsString()
  @MaxLength(150)
  title!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiPropertyOptional({ default: true, description: 'False records who voted for what' })
  @IsOptional()
  @IsBoolean()
  secret?: boolean;

  @ApiPropertyOptional({ enum: VoteResultsRelease, default: VoteResultsRelease.AFTER_CLOSE })
  @IsOptional()
  @IsEnum(VoteResultsRelease)
  release?: VoteResultsRelease;

  @ApiPropertyOptional({ description: 'Share of voters (%) who must vote for the result to stand' })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  quorumPercent?: number | null;

  @ApiProperty({
    description: 'Who may vote',
    example: [
      { type: 'students', gradeIds: ['…'] },
      { type: 'group', groupId: '…' },
    ],
  })
  @IsArray()
  electorate!: unknown[];

  @ApiProperty({ example: '2026-12-15T05:00:00.000Z' })
  @IsDateString()
  opensAt!: string;

  @ApiProperty({ example: '2026-12-18T13:00:00.000Z' })
  @IsDateString()
  closesAt!: string;

  @ApiPropertyOptional({ default: true, description: 'Email staff and parents on the list' })
  @IsOptional()
  @IsBoolean()
  notify?: boolean;

  @ApiProperty({ type: [QuestionInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => QuestionInputDto)
  questions!: QuestionInputDto[];
}

/**
 * A draft may change in full. Once published, only the wording, a later
 * closing time and the email setting may change: the voters and the questions
 * are fixed.
 */
export class UpdateVoteDto {
  @IsOptional()
  @IsString()
  @MaxLength(150)
  title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsOptional()
  @IsBoolean()
  secret?: boolean;

  @IsOptional()
  @IsEnum(VoteResultsRelease)
  release?: VoteResultsRelease;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100)
  quorumPercent?: number | null;

  @IsOptional()
  @IsArray()
  electorate?: unknown[];

  @IsOptional()
  @IsDateString()
  opensAt?: string;

  @IsOptional()
  @IsDateString()
  closesAt?: string;

  @IsOptional()
  @IsBoolean()
  notify?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => QuestionInputDto)
  questions?: QuestionInputDto[];
}

export class ElectoratePreviewDto {
  @ApiProperty({ example: [{ type: 'staff' }] })
  @IsArray()
  electorate!: unknown[];
}

export class AnswerDto {
  @ApiProperty()
  @IsUUID()
  questionId!: string;

  @ApiProperty({ type: [String], description: 'Empty to leave the question blank' })
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  choiceIds!: string[];
}

export class CastBallotDto {
  @ApiProperty({ type: [AnswerDto] })
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => AnswerDto)
  answers!: AnswerDto[];
}

export class VerifyReceiptDto {
  @ApiProperty({ example: 'K7QX-M3PA' })
  @IsString()
  @MaxLength(20)
  receipt!: string;
}

export class VotingGroupDto {
  @ApiProperty({ example: 'Board of directors' })
  @IsString()
  @MaxLength(100)
  name!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  description?: string;
}

export class GroupMemberDto {
  @ApiProperty()
  @IsUUID()
  userId!: string;

  @ApiPropertyOptional({ example: 'Chair' })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  title?: string;
}

export class GroupMembersDto {
  @ApiProperty({ type: [GroupMemberDto], description: 'The whole membership' })
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => GroupMemberDto)
  members!: GroupMemberDto[];
}
