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
    fromName: process.env.EMAIL_FROM_NAME ?? 'GridLearnia',
    fromAddress: process.env.EMAIL_FROM_ADDRESS ?? '',
    sendingDomain: (process.env.EMAIL_FROM_ADDRESS ?? '').split('@')[1] ?? '',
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
