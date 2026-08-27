export default () => ({
  env: process.env.NODE_ENV ?? 'development',
  port: parseInt(process.env.PORT ?? '8080', 10),

  jwt: {
    secret: process.env.JWT_SECRET,
    refreshSecret: process.env.JWT_REFRESH_SECRET,
    expiresIn: process.env.JWT_EXPIRES_IN ?? '15m',
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN ?? '7d',
  },

  cors: {
    allowedOrigins: (process.env.ALLOWED_ORIGINS ?? 'http://localhost:3000')
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
  },

  // Frontend origin — used to build links in outbound emails
  appUrl: process.env.APP_URL ?? 'http://localhost:3000',

  // Email sender identity — SINGLE SOURCE OF TRUTH.
  // The sending domain is derived from EMAIL_FROM_ADDRESS (the part after "@")
  // and is what Mailgun sends through, so it can never drift from the From
  // header — that mismatch is the usual cause of provider 403s. The domain
  // must be verified in Mailgun.
  mail: {
    apiKey: process.env.MAILGUN_API_KEY,
    // Mailgun is region-partitioned: an EU account rejects US-endpoint calls
    // with a 401 that is indistinguishable from a bad key. Default to US.
    apiBaseUrl: process.env.MAILGUN_API_BASE_URL ?? 'https://api.mailgun.net',
    fromName: process.env.EMAIL_FROM_NAME ?? 'GridLearnia',
    fromAddress: process.env.EMAIL_FROM_ADDRESS ?? '',
    sendingDomain: (process.env.EMAIL_FROM_ADDRESS ?? '').split('@')[1] ?? '',

    // Failover backup. Resend sends under the same From header, so
    // EMAIL_FROM_ADDRESS's domain must be verified in Resend too.
    resendApiKey: process.env.RESEND_API_KEY,
    primaryProvider: process.env.EMAIL_PRIMARY_PROVIDER ?? 'mailgun',
    backupProvider: process.env.EMAIL_BACKUP_PROVIDER ?? 'resend',
    failoverEnabled: process.env.EMAIL_FAILOVER_ENABLED !== 'false',
  },

  storage: {
    region: process.env.DO_SPACES_REGION ?? 'nyc3',
    endpoint: process.env.DO_SPACES_ENDPOINT,
    key: process.env.DO_SPACES_KEY,
    secret: process.env.DO_SPACES_SECRET,
    bucket: process.env.DO_SPACES_BUCKET,
    // The bucket is shared with other apps — everything this API stores
    // lives under this top-level folder.
    rootPrefix: process.env.DO_SPACES_ROOT_PREFIX ?? 'Gridlearnia',
  },

  throttle: {
    ttlMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS ?? '900000', 10),
    limit: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS ?? '100', 10),
  },
});
