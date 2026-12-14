import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Resend } from 'resend';
import type { EmailMessage, EmailProvider } from './types';

/**
 * Resend adapter, used as the failover backup for Mailgun.
 *
 * The From address comes from the normalized message (built from
 * EMAIL_FROM_NAME / EMAIL_FROM_ADDRESS), so the same domain must be verified in
 * BOTH providers — otherwise the backup path authenticates fine and then
 * rejects the send.
 */
@Injectable()
export class ResendProvider implements EmailProvider {
  readonly name = 'resend' as const;

  private readonly logger = new Logger(ResendProvider.name);
  private readonly apiKey?: string;
  private client: Resend | null = null;

  constructor(configService: ConfigService) {
    this.apiKey = configService.get<string>('mail.resendApiKey');
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  private getClient(): Resend {
    if (!this.client) {
      this.client = new Resend(this.apiKey);
      this.logger.log('Resend client initialized');
    }
    return this.client;
  }

  async send(message: EmailMessage): Promise<string> {
    if (!this.isConfigured()) {
      throw new Error('Resend is not configured (RESEND_API_KEY)');
    }

    const { data, error } = await this.getClient().emails.send({
      from: message.from,
      to: message.to,
      subject: message.subject,
      text: message.text,
      ...(message.html ? { html: message.html } : {}),
      ...(message.attachments?.length
        ? {
            attachments: message.attachments.map((a) => ({
              filename: a.filename,
              content: a.content,
              contentType: a.contentType,
            })),
          }
        : {}),
    });

    if (error) {
      throw new Error(error.message || 'Resend send failed');
    }
    if (!data?.id) {
      throw new Error('Resend returned no message id');
    }
    return data.id;
  }

  /**
   * Listing domains is the cheapest authenticated call Resend exposes, but a
   * send-only ("restricted") key is forbidden from it while still being
   * perfectly able to send. Resend distinguishes the two cases by message, so
   * that specific rejection counts as a pass — treating it as a failure would
   * report a working key as broken at every boot.
   */
  async verify(): Promise<void> {
    const { error } = await this.getClient().domains.list();
    if (!error) {
      return;
    }
    if (/restricted to only send/i.test(error.message ?? '')) {
      this.logger.log(
        'Resend key is send-only (restricted) — accepted; domain list is not permitted for this key',
      );
      return;
    }
    throw new Error(error.message || 'Resend credential check failed');
  }
}
