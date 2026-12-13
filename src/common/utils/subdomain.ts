/**
 * A school's subdomain is its public address (`<subdomain>.<root domain>`)
 * and the key its landing page is resolved by. Keep this pattern in step with
 * the frontend proxy, which refuses to route anything that doesn't match.
 */
export const SUBDOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;

/**
 * Hostnames the platform needs for itself. A school holding one of these
 * would shadow a platform route (or look like an official GridLearnia page),
 * so they can never be requested.
 */
export const RESERVED_SUBDOMAINS: ReadonlySet<string> = new Set([
  'www',
  'app',
  'api',
  'admin',
  'dashboard',
  'console',
  'platform',
  'auth',
  'login',
  'signup',
  'account',
  'accounts',
  'help',
  'support',
  'docs',
  'status',
  'blog',
  'mail',
  'email',
  'smtp',
  'cdn',
  'static',
  'assets',
  'media',
  'files',
  'uploads',
  'staging',
  'dev',
  'test',
  'demo',
  'sandbox',
  // The site builder's own hosts (draft previews)
  'preview',
  'draft',
  'schools',
  'school',
  'sites',
  'gridlearnia',
  // Look-alikes a phishing page would want on a trusted-looking host
  'pay',
  'payment',
  'payments',
  'billing',
  'checkout',
  'secure',
  'security',
  'portal',
  'sso',
  'id',
  'oauth',
  'verify',
  'password',
  'reset',
]);

export const isValidSubdomain = (value: string): boolean =>
  SUBDOMAIN_PATTERN.test(value);

export const isReservedSubdomain = (value: string): boolean =>
  RESERVED_SUBDOMAINS.has(value.toLowerCase());
