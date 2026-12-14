import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

// Platform-level login: emails are globally unique.
export class LoginDto {
  @ApiProperty({ example: 'jane@example.com' })
  @IsEmail()
  @MaxLength(255)
  email: string;

  @ApiProperty({ example: 'S3cure-password' })
  @IsString()
  @MinLength(1)
  @MaxLength(72)
  password: string;
}

/** Student sign-in: no email; the school code, admission number and the password the school gave out. */
export class StudentLoginDto {
  @ApiProperty({ example: 'riverside', description: "The school's code (its web address name)" })
  @IsString()
  @MinLength(1)
  @MaxLength(63)
  school: string;

  @ApiProperty({ example: 'RHS-0012' })
  @IsString()
  @MinLength(1)
  @MaxLength(40)
  admissionNumber: string;

  @ApiProperty({ example: 'mango-river-cloud-47' })
  @IsString()
  @MinLength(1)
  @MaxLength(72)
  password: string;
}
