/**
 * Runs before every integration test file, before anything imports Prisma or
 * the config. Prisma and Nest's ConfigModule both read .env, but only for
 * variables that are not already set: every variable the app reads is set
 * here, so real mail, storage or database settings in a developer's .env can
 * never be picked up by a test.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

const url = process.env.INTEGRATION_DATABASE_URL;
if (!url || !/@127\.0\.0\.1:\d+\//.test(url)) {
  throw new Error('Integration tests only run against the PGlite database started by global-setup');
}

// Blank every variable the app documents, then set what the tests need.
const documented = readFileSync(join(__dirname, '..', '..', '..', '.env.example'), 'utf8')
  .split('\n')
  .map((line) => /^#?\s*([A-Z][A-Z0-9_]*)=/.exec(line)?.[1])
  .filter((key): key is string => !!key);
for (const key of documented) process.env[key] = '';

Object.assign(process.env, {
  NODE_ENV: 'test',
  DATABASE_URL: url,
  DIRECT_URL: url,
  JWT_SECRET: 'integration-access-secret-0123456789abcdefghij',
  JWT_REFRESH_SECRET: 'integration-refresh-secret-0123456789abcdefghij',
  JWT_2FA_SECRET: 'integration-2fa-secret-0123456789abcdefghijklmn',
  EMAIL_FROM_ADDRESS: 'noreply@example.invalid',
  ALLOWED_ORIGINS: 'http://localhost:3000',
  APP_URL: 'http://localhost:3000',
  PORT: '0',
  JWT_EXPIRES_IN: '15m',
  JWT_REFRESH_EXPIRES_IN: '7d',
  SESSION_MAX_DAYS: '30',
  RATE_LIMIT_WINDOW_MS: '900000',
  DO_SPACES_REGION: 'nyc3',
  DO_SPACES_ROOT_PREFIX: 'Gridlearnia',
  EMAIL_FROM_NAME: 'GridLearnia',
  MAILGUN_API_BASE_URL: 'https://api.mailgun.invalid',
  EMAIL_PRIMARY_PROVIDER: 'mailgun',
  EMAIL_BACKUP_PROVIDER: 'resend',
  EMAIL_FAILOVER_ENABLED: 'false',
  TENANT_RETENTION_DAYS: '30',
  LOG_LEVEL: 'error',
  DB_RLS: 'off',
  TENANT_QUOTAS: 'monitor',
  RATE_LIMIT_MAX_REQUESTS: '1000000',
  RATE_LIMIT_USER_MAX_REQUESTS: '1000000',
  RATE_LIMIT_SCHOOL_MAX_REQUESTS: '1000000',
  RATE_LIMIT_AUTHENTICATED_IP_MAX_REQUESTS: '1000000',
});
