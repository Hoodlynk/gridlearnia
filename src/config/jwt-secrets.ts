import { Logger } from '@nestjs/common';

/**
 * All tokens are HMAC-signed (HS256): anyone who knows or guesses a secret
 * can mint a valid session for any user. So the secrets are checked before
 * the API starts: in production a weak, placeholder or shared secret stops
 * the boot; elsewhere it is a loud warning.
 *
 * Generate each one with:  openssl rand -base64 48
 */
const MIN_SECRET_LENGTH = 32;
const PLACEHOLDER = /change-this|your-super-secret|secret-key|changeme|example|placeholder/i;

export interface JwtSecrets {
  secret: string;
  refreshSecret: string;
  twoFactorSecret: string;
}

export function resolveJwtSecrets(env: NodeJS.ProcessEnv = process.env): JwtSecrets {
  const isProd = env.NODE_ENV === 'production';
  const secrets = {
    JWT_SECRET: env.JWT_SECRET ?? '',
    JWT_REFRESH_SECRET: env.JWT_REFRESH_SECRET ?? '',
    // Older deployments don't have a separate 2FA secret yet. Outside
    // production it falls back to a derived value (with a warning); in
    // production it is required, so leaking one secret never leaks two.
    JWT_2FA_SECRET:
      env.JWT_2FA_SECRET ?? (isProd ? '' : env.JWT_SECRET ? `${env.JWT_SECRET}.2fa` : ''),
  };

  const problems: string[] = [];
  for (const [name, value] of Object.entries(secrets)) {
    if (!value) problems.push(`${name} is not set`);
    else if (value.length < MIN_SECRET_LENGTH)
      problems.push(`${name} is shorter than ${MIN_SECRET_LENGTH} characters`);
    else if (PLACEHOLDER.test(value)) problems.push(`${name} is still the example placeholder`);
  }
  const values = Object.values(secrets).filter(Boolean);
  if (new Set(values).size !== values.length) {
    problems.push('JWT_SECRET, JWT_REFRESH_SECRET and JWT_2FA_SECRET must all be different');
  }
  if (!env.JWT_2FA_SECRET && !isProd) {
    problems.push('JWT_2FA_SECRET is not set (using a value derived from JWT_SECRET; required in production)');
  }

  if (problems.length) {
    const message = `Insecure JWT configuration:\n  - ${problems.join('\n  - ')}\nGenerate secrets with: openssl rand -base64 48`;
    if (isProd) throw new Error(message);
    new Logger('Config').warn(message);
  }

  return {
    secret: secrets.JWT_SECRET,
    refreshSecret: secrets.JWT_REFRESH_SECRET,
    twoFactorSecret: secrets.JWT_2FA_SECRET,
  };
}
