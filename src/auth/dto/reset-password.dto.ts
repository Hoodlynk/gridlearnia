import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, MaxLength, MinLength } from 'class-validator';
import { MaxBytes, MAX_PASSWORD_BYTES } from '../password-policy';

export class ResetPasswordDto {
  @ApiProperty({ description: 'The token from the reset link' })
  @IsString()
  @Length(16, 255)
  token: string;

  @ApiProperty({ example: 'S3cure-password' })
  @IsString()
  @MinLength(8)
  @MaxLength(72)
  @MaxBytes(MAX_PASSWORD_BYTES) // bcrypt ignores input past 72 bytes
  password: string;
}
