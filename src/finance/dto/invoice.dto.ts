import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { FeeCategory, InvoiceStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsDateString,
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

export class InvoiceLineDto {
  @ApiProperty({ example: 'Tuition — Term 1' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  description: string;

  @ApiPropertyOptional({ enum: FeeCategory })
  @IsOptional()
  @IsEnum(FeeCategory)
  category?: FeeCategory;

  @ApiPropertyOptional({ default: 1 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  quantity?: number;

  @ApiProperty({ example: 15000 })
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  unitAmount: number;

  @ApiPropertyOptional({ default: 0 })
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  discount?: number;

  @ApiPropertyOptional({ description: 'Provenance pointer to the fee item' })
  @IsOptional()
  @IsUUID()
  feeItemId?: string;
}

export class CreateInvoiceDto {
  @ApiProperty()
  @IsUUID()
  studentId: string;

  @ApiProperty()
  @IsUUID()
  academicYearId: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  termId?: string;

  @ApiPropertyOptional({ description: 'Auto-generated per tenant when omitted' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  invoiceNumber?: string;

  @ApiProperty({ example: '2026-01-10' })
  @IsDateString()
  issueDate: string;

  @ApiPropertyOptional({ example: '2026-02-10' })
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiProperty({ type: [InvoiceLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => InvoiceLineDto)
  lines: InvoiceLineDto[];
}

export class UpdateInvoiceDto {
  @ApiPropertyOptional({ example: '2026-02-10' })
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({
    type: [InvoiceLineDto],
    description: 'When present, replaces the full line list. DRAFT only.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => InvoiceLineDto)
  lines?: InvoiceLineDto[];
}

/** Raise invoices for a whole class from the grade's fee structure. */
export class GenerateInvoicesDto {
  @ApiProperty()
  @IsUUID()
  classId: string;

  @ApiProperty()
  @IsUUID()
  academicYearId: string;

  @ApiPropertyOptional({ description: 'Bill only items for this term' })
  @IsOptional()
  @IsUUID()
  termId?: string;

  @ApiProperty({ example: '2026-01-10' })
  @IsDateString()
  issueDate: string;

  @ApiPropertyOptional({ example: '2026-02-10' })
  @IsOptional()
  @IsDateString()
  dueDate?: string;
}

export class InvoiceStatusDto {
  @ApiProperty({ enum: [InvoiceStatus.ISSUED, InvoiceStatus.VOID] })
  @IsEnum(InvoiceStatus)
  status: InvoiceStatus;
}
