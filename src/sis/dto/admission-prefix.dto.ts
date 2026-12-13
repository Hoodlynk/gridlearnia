import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';

export class UpdateAdmissionPrefixDto {
  @ApiProperty({
    example: 'KHS',
    description: "1 to 5 letters; empty to use the school's initials",
  })
  @IsString()
  @Matches(/^\s*[A-Za-z]{0,5}\s*$/, { message: 'Use 1 to 5 letters, A to Z' })
  prefix: string;
}
