import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsObject,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import { PaperVersion, VERSIONS } from '../paper-layout';

export class ScanSheetDto {
  @ApiProperty({ description: 'The student the sheet belongs to (from its QR code)' })
  @IsUUID()
  enrollmentId!: string;

  @ApiProperty({ enum: VERSIONS })
  @IsIn(VERSIONS as unknown as string[])
  version!: PaperVersion;

  @ApiProperty({
    description: 'Filled bubbles by row id: the index of each filled bubble in the row',
    example: { 'q-id': [1] },
  })
  @IsObject()
  filled!: Record<string, number[]>;
}

export class ScanSheetsDto {
  @ApiProperty({ type: [ScanSheetDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => ScanSheetDto)
  sheets!: ScanSheetDto[];
}
