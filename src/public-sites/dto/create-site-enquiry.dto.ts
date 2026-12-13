import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsEmail, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { PHONE_PATTERN } from '../../tenants/school-site.constants';

// Control characters other than tab and newline never belong in a message.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** Trim, drop control characters, and treat a blank optional value as absent. */
const clean = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.replace(CONTROL, '').trim() : value;
const cleanOptional = (arg: { value: unknown }) => {
  const value = clean(arg);
  return value === '' ? undefined : value;
};

/** A visitor's message from a school website's contact form. */
export class CreateSiteEnquiryDto {
  @ApiProperty({ example: 'Jane Wanjiku' })
  @Transform(clean)
  @IsString()
  @Length(2, 120)
  name: string;

  @ApiProperty({ example: 'jane@example.com' })
  @Transform(clean)
  @IsEmail()
  @MaxLength(255)
  email: string;

  @ApiPropertyOptional({ example: '+254 700 000 000' })
  @Transform(cleanOptional)
  @IsOptional()
  @IsString()
  @Matches(PHONE_PATTERN, { message: 'phone may only contain digits, spaces, +, - and brackets' })
  phone?: string;

  @ApiProperty({ example: 'We would like to visit the school before applying.' })
  @Transform(clean)
  @IsString()
  @Length(10, 2000)
  message: string;

  /** Honeypot: hidden from people, filled in by bots. Never stored. */
  @ApiPropertyOptional({ description: 'Leave empty' })
  @IsOptional()
  @IsString()
  website?: string;
}
