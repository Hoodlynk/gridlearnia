import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Mailgun from 'mailgun.js';
import formData from 'form-data';
import type { EmailMessage, EmailProvider } from './types';

/** Cap a hung Mailgun connection so fire-and-forget sends can't leak. */
const SEND_TIMEOUT_MS = 30_000;

/**
 * Mailgun errors surface as a bare "Unauthorized" with no indication of which
 * of the several possible causes applies. Attach the status and the most likely
 * explanation so a misconfiguration is diagnosable from the logs alone.
 */
function describeMailgunError(error: unknown): string {
  const err = error as { status?: number; details?: string; message?: string };
  const status = typeof err?.status === 'number' ? err.status : undefined;
  const base = err?.details ?? err?.message ?? String(error);

  if (status === 401) {
    return (
      `401 Unauthorized — ${base}. The key was rejected outright: it is revoked/rotated, ` +
      `or MAILGUN_API_BASE_URL points at the wrong region (EU accounts must use ` +
      `https://api.eu.mailgun.net)`
    );
  }
  if (status === 403) {
    return (
      `403 Forbidden — ${base}. The key is valid but not authorised for this ` +
      `sending domain, or the domain is unverified`
    );
  }
  if (status === 404) {
    return (
      `404 Not Found — ${base}. The sending domain (derived from ` +
      `EMAIL_FROM_ADDRESS) does not exist in this Mailgun account`
    );
  }
  return status ? `${status} — ${base}` : base;
}

/**
 * Mailgun adapter. The sending domain is derived from EMAIL_FROM_ADDRESS rather
 * than configured separately, so it can never drift from the From header. The
 * client is created lazily on first use.
 */
@Injectable()
export class MailgunProvider implements EmailProvider {
  readonly name = 'mailgun' as const;

  private readonly logger = new Logger(MailgunProvider.name);
  private readonly apiKey?: string;
  private readonly apiBaseUrl: string;
  private readonly sendingDomain: string;
  private client: ReturnType<Mailgun['client']> | null = null;

  constructor(configService: ConfigService) {
    this.apiKey = configService.get<string>('mail.apiKey');
    this.apiBaseUrl =
      configService.get<string>('mail.apiBaseUrl') ?? 'https://api.mailgun.net';
    this.sendingDomain = configService.get<string>('mail.sendingDomain') ?? '';
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey && this.sendingDomain);
  }

  private getClient(): ReturnType<Mailgun['client']> {
    if (!this.client) {
      const mailgun = new Mailgun(formData);
      this.client = mailgun.client({
        username: 'api',
        key: this.apiKey as string,
        url: this.apiBaseUrl,
        timeout: SEND_TIMEOUT_MS,
      });
      this.logger.log(
        `Mailgun client initialized (domain=${this.sendingDomain}, api=${this.apiBaseUrl})`,
      );
    }
    return this.client;
  }

  async send(message: EmailMessage): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error(
        'Mailgun is not configured (MAILGUN_API_KEY / EMAIL_FROM_ADDRESS)',
      );
    }

    try {
      const result = await this.getClient().messages.create(
        this.sendingDomain,
        {
          from: message.from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
          ...(message.attachments?.length
            ? {
                attachment: message.attachments.map((a) => ({
                  filename: a.filename,
                  data: a.content,
                  contentType: a.contentType,
                })),
              }
            : {}),
        },
      );
      if (!result.id) {
        throw new Error('Mailgun returned no message id');
      }
      return result.id;
    } catch (error) {
      throw new Error(describeMailgunError(error));
    }
  }

  /** Validates the key and domain ownership in one call. */
  async verify(): Promise<void> {
    try {
      await this.getClient().domains.get(this.sendingDomain);
    } catch (error) {
      throw new Error(describeMailgunError(error));
    }
  }
}
