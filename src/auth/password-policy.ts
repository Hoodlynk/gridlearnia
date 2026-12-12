import { BadRequestException } from '@nestjs/common';
import { ValidateBy, ValidationOptions } from 'class-validator';

/**
 * Password rules, after NIST SP 800-63B-4 and the OWASP password storage
 * cheat sheet: length over composition rules, refuse known-common passwords
 * and ones built from the account's own email, and respect bcrypt's real
 * input limit (72 BYTES, not characters: anything past it is silently ignored).
 */
export const BCRYPT_ROUNDS = 12;
export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_BYTES = 72;

/** class-validator: the UTF-8 byte length is at most `max`. */
export function MaxBytes(max: number, options?: ValidationOptions) {
  return ValidateBy(
    {
      name: 'maxBytes',
      constraints: [max],
      validator: {
        validate: (value: unknown) =>
          typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= max,
        defaultMessage: () =>
          `$property must be at most ${max} bytes (fewer characters if it uses accents or emoji)`,
      },
    },
    options,
  );
}

/** The most common passwords of 8+ characters, plus ones aimed at this platform. Compared lowercased. */
const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'password!',
  'passw0rd', 'p@ssw0rd', 'p@ssword', 'pa$$word', 'passpass',
  '12345678', '123456789', '1234567890', '0123456789', '87654321', '11111111',
  '00000000', '12341234', '123123123', '12121212', '11223344', '123456781',
  'qwertyui', 'qwertyuiop', 'qwerty12', 'qwerty123', 'qwerty1234', '1q2w3e4r',
  '1q2w3e4r5t', '1qaz2wsx', 'zaq12wsx', 'q1w2e3r4', 'asdfghjk', 'asdfghjkl',
  'asdf1234', 'zxcvbnm1', 'aa123456', 'abc12345', 'abcd1234', 'abcdefgh',
  'iloveyou', 'iloveyou1', 'sunshine', 'princess', 'football', 'baseball',
  'basketball', 'superman', 'batman12', 'starwars', 'whatever', 'trustno1',
  'letmein1', 'letmein123', 'welcome1', 'welcome12', 'welcome123', 'admin123',
  'administrator', 'changeme', 'changeme1', 'computer', 'internet', 'dragon12',
  'monkey12', 'master12', 'shadow12', 'michelle', 'jennifer', 'charlie1',
  'school123', 'school2026', 'teacher1', 'teacher123', 'student1', 'student123',
  'gridlearnia', 'gridlearnia1', 'gridlearnia123', 'kenya123', 'kenya2026',
  'nairobi1', 'nairobi123', 'jesus123', 'blessed1', 'godisgood',
]);

const SEQUENCES = ['0123456789', 'abcdefghijklmnopqrstuvwxyz', 'qwertyuiop', 'asdfghjkl'];

function isTrivial(lower: string): boolean {
  if (/^(.)\1+$/.test(lower)) return true; // aaaaaaaa
  return SEQUENCES.some((seq) => seq.includes(lower) || seq.split('').reverse().join('').includes(lower));
}

/**
 * Throws a 400 when the password is guessable. Applied wherever a password
 * is set (register, reset); the DTO already enforced length and bytes.
 */
export function assertAcceptablePassword(password: string, email: string): void {
  const lower = password.toLowerCase();
  const local = email.split('@')[0]?.toLowerCase() ?? '';

  if (COMMON_PASSWORDS.has(lower) || isTrivial(lower)) {
    throw new BadRequestException(
      'This password is too common and easy to guess. Please choose a different one.',
    );
  }
  if (local.length >= 4 && lower.includes(local)) {
    throw new BadRequestException('Your password must not contain your email address.');
  }
}
