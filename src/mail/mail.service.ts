import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Mailgun from 'mailgun.js';
import formData from 'form-data';
import { invitationTemplate } from './templates/invitation.template';
import { timetableSwapTemplate } from './templates/timetable-swap.template';
import { loginCodeTemplate } from './templates/login-code.template';
import { resetPasswordTemplate } from './templates/reset-password.template';
import {
  schoolApprovedTemplate,
  schoolChangesRequestedTemplate,
  schoolRejectedTemplate,
} from './templates/school-review.template';
import { verifyEmailTemplate } from './templates/verify-email.template';

/** Cap a hung Mailgun connection so fire-and-forget sends can't leak. */
const SEND_TIMEOUT_MS = 30_000;

interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

/**
 * Outbound email via the Mailgun SDK. Sends are fire-and-forget:
 * a Mailgun outage must never fail a registration or resend request.
 * Unconfigured (no MAILGUN_API_KEY / EMAIL_FROM_ADDRESS) the service logs
 * instead of sending, so the flow stays testable in development.
 *
 * The sending domain is derived from EMAIL_FROM_ADDRESS rather than configured
 * separately, so it can never drift from the From header. The client is
 * created lazily on first send.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private readonly apiKey?: string;
  private readonly sendingDomain: string;
  private readonly from: string;
  private readonly appUrl: string;
  private client: ReturnType<Mailgun['client']> | null = null;

  constructor(configService: ConfigService) {
    this.apiKey = configService.get<string>('mail.apiKey');
    this.sendingDomain = configService.get<string>('mail.sendingDomain') ?? '';
    const fromName = configService.get<string>('mail.fromName') ?? 'GridLearnia';
    const fromAddress = configService.get<string>('mail.fromAddress') ?? '';
    this.from = `${fromName} <${fromAddress}>`;
    this.appUrl =
      configService.get<string>('appUrl') ?? 'http://localhost:3000';

    if (!this.isConfigured) {
      this.logger.warn(
        'Mailgun is not configured (MAILGUN_API_KEY / EMAIL_FROM_ADDRESS) — emails are logged, not sent',
      );
    }
  }

  get isConfigured(): boolean {
    return Boolean(this.apiKey && this.sendingDomain);
  }

  verificationLink(token: string): string {
    return `${this.appUrl}/verify-email?token=${token}`;
  }

  /** Fire-and-forget — call with `void`, never await in a request path. */
  async sendVerificationEmail(to: string, token: string): Promise<void> {
    const { subject, text, html } = verifyEmailTemplate(
      this.verificationLink(token),
    );
    await this.send({ to, subject, text, html });
  }

  /** Fire-and-forget — call with `void`, never await in a request path. */
  async sendLoginCodeEmail(
    to: string,
    code: string,
    ttlMinutes: number,
  ): Promise<void> {
    const { subject, text, html } = loginCodeTemplate(code, ttlMinutes);
    await this.send({ to, subject, text, html });
  }

  passwordResetLink(token: string): string {
    return `${this.appUrl}/reset-password?token=${token}`;
  }

  /** Fire-and-forget — call with `void`, never await in a request path. */
  async sendPasswordResetEmail(to: string, token: string): Promise<void> {
    const { subject, text, html } = resetPasswordTemplate(
      this.passwordResetLink(token),
    );
    await this.send({ to, subject, text, html });
  }

  /** Onboarding is where a tenantless user redeems an invitation; the query
   *  param opens the "join a school" step with the code pre-filled. */
  invitationLink(token: string): string {
    return `${this.appUrl}/onboarding?invitation=${token}`;
  }

  /** Fire-and-forget — call with `void`, never await in a request path. */
  async sendInvitationEmail(
    to: string,
    token: string,
    schoolName: string,
    roleKeys: string[],
    expiresInDays: number,
  ): Promise<void> {
    const { subject, text, html } = invitationTemplate(
      this.invitationLink(token),
      schoolName,
      roleKeys,
      expiresInDays,
    );
    await this.send({ to, subject, text, html });
  }

  /** Fire-and-forget — call with `void`, never await in a request path. */
  async sendSchoolApprovedEmail(to: string, schoolName: string): Promise<void> {
    const { subject, text, html } = schoolApprovedTemplate(
      schoolName,
      `${this.appUrl}/dashboard`,
    );
    await this.send({ to, subject, text, html });
  }

  /** Fire-and-forget — call with `void`, never await in a request path. */
  async sendSchoolRejectedEmail(
    to: string,
    schoolName: string,
    reason: string | null,
    attemptsLeft: number,
  ): Promise<void> {
    const { subject, text, html } = schoolRejectedTemplate(
      schoolName,
      reason,
      attemptsLeft,
    );
    await this.send({ to, subject, text, html });
  }

  /** Fire-and-forget — call with `void`, never await in a request path. */
  async sendSchoolChangesRequestedEmail(
    to: string,
    schoolName: string,
    comments: string,
  ): Promise<void> {
    const { subject, text, html } = schoolChangesRequestedTemplate(
      schoolName,
      comments,
      `${this.appUrl}/onboarding`,
    );
    await this.send({ to, subject, text, html });
  }

  /** Fire-and-forget — call with `void`, never await in a request path. */
  async sendSwapDecisionEmail(
    to: string,
    firstName: string,
    lesson: string,
    outcome: 'approved' | 'rejected',
    note?: string,
  ): Promise<void> {
    const { subject, text, html } = timetableSwapTemplate(
      firstName,
      lesson,
      outcome,
      note,
    );
    await this.send({ to, subject, text, html });
  }

  private getClient(): ReturnType<Mailgun['client']> {
    if (!this.client) {
      const mailgun = new Mailgun(formData);
      this.client = mailgun.client({
        username: 'api',
        key: this.apiKey as string,
        timeout: SEND_TIMEOUT_MS,
      });
      this.logger.log(`Mailgun client initialized (domain=${this.sendingDomain})`);
    }
    return this.client;
  }

  private async send(message: MailMessage): Promise<void> {
    if (!this.isConfigured) {
      // Dev fallback: surface the content so the flow can be exercised.
      this.logger.log(
        `[mail:not-sent] to=${message.to} subject="${message.subject}"\n${message.text}`,
      );
      return;
    }

    try {
      const result = await this.getClient().messages.create(
        this.sendingDomain,
        {
          from: this.from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
        },
      );
      if (!result.id) {
        this.logger.error(`Mailgun returned no message id for to=${message.to}`);
      }
    } catch (error) {
      this.logger.error(
        `Mailgun send failed to=${message.to}: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
}
