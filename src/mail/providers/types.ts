/**
 * Provider-agnostic email types.
 *
 * Every template helper builds a normalized {@link EmailMessage} and hands it to
 * MailService, which routes it to the active provider with automatic failover.
 * Adding a provider only requires implementing {@link EmailProvider} — the
 * template helpers and callers stay untouched.
 */

export type EmailProviderName = 'mailgun' | 'resend';

export const EMAIL_PROVIDER_NAMES: EmailProviderName[] = ['mailgun', 'resend'];

export const isProviderName = (value: unknown): value is EmailProviderName =>
  typeof value === 'string' &&
  (EMAIL_PROVIDER_NAMES as string[]).includes(value);

/**
 * Normalized email payload. `from` is a fully formatted sender string
 * ("GridLearnia <no-reply@example.com>") built once by MailService so every
 * provider sends under the identical From header.
 */
export interface EmailMessage {
  from: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: EmailAttachment[];
}

export interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

/**
 * A pluggable email backend. `send` returns the provider's message id and
 * throws on failure, so the dispatcher can fail over to the next provider.
 */
export interface EmailProvider {
  readonly name: EmailProviderName;
  /** Whether the provider has the credentials it needs to attempt a send. */
  isConfigured(): boolean;
  send(message: EmailMessage): Promise<string>;
  /**
   * Check the credentials against the provider's API at boot, so a dead key is
   * reported at deploy time rather than on a user's first signup. Throws with a
   * diagnosable message when the credentials are not usable.
   */
  verify(): Promise<void>;
}
