import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { invitationTemplate } from './templates/invitation.template';
import { timetableSwapTemplate } from './templates/timetable-swap.template';
import { loginCodeTemplate } from './templates/login-code.template';
import { voteNoticeTemplate } from './templates/vote-notice.template';
import { reportCardTemplate } from './templates/report-card.template';
import { resetPasswordTemplate } from './templates/reset-password.template';
import {
  schoolApprovedTemplate,
  schoolChangesRequestedTemplate,
  schoolRejectedTemplate,
} from './templates/school-review.template';
import { verifyEmailTemplate } from './templates/verify-email.template';
import { MailgunProvider } from './providers/mailgun.provider';
import { ResendProvider } from './providers/resend.provider';
import {
  isProviderName,
  type EmailAttachment,
  type EmailProvider,
  type EmailProviderName,
} from './providers/types';
import { isUndeliverable } from '../common/student-account';

interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: EmailAttachment[];
}

/** What happened to one message, for callers that record deliveries. */
export interface MailOutcome {
  sent: boolean;
  error?: string;
}

/**
 * Outbound email with provider failover. Sends are fire-and-forget: a provider
 * outage must never fail a registration or resend request.
 *
 * Delivery is attempted against the primary provider first and, when failover
 * is enabled, falls back to the backup on any error. Both providers send under
 * the identical From header, so the same domain must be verified in each.
 *
 * With no provider configured the message is logged instead of sent, so the
 * flow stays exercisable in development.
 */
@Injectable()
export class MailService implements OnModuleInit {
  private readonly logger = new Logger(MailService.name);
  private readonly providers: Record<EmailProviderName, EmailProvider>;
  private readonly primary: EmailProviderName;
  private readonly backup: EmailProviderName;
  private readonly failoverEnabled: boolean;
  private readonly from: string;
  private readonly appUrl: string;

  constructor(
    configService: ConfigService,
    mailgun: MailgunProvider,
    resend: ResendProvider,
  ) {
    this.providers = { mailgun, resend };

    const primary = configService.get<string>('mail.primaryProvider');
    const backup = configService.get<string>('mail.backupProvider');
    this.primary = isProviderName(primary) ? primary : 'mailgun';
    this.backup = isProviderName(backup) ? backup : 'resend';
    this.failoverEnabled =
      configService.get<boolean>('mail.failoverEnabled') ?? true;

    const fromName = configService.get<string>('mail.fromName') ?? 'GridLearnia';
    const fromAddress = configService.get<string>('mail.fromAddress') ?? '';
    this.from = `${fromName} <${fromAddress}>`;
    this.appUrl =
      configService.get<string>('appUrl') ?? 'http://localhost:3000';

    if (!this.isConfigured) {
      this.logger.warn(
        'No email provider is configured (EMAIL_FROM_ADDRESS plus MAILGUN_API_KEY and/or RESEND_API_KEY) — emails are logged, not sent',
      );
    }
  }

  /** Providers to try, in order, skipping any without credentials. */
  private get candidates(): EmailProvider[] {
    const order: EmailProviderName[] = [this.primary];
    if (this.failoverEnabled && this.backup !== this.primary) {
      order.push(this.backup);
    }
    return order
      .map((name) => this.providers[name])
      .filter((provider) => provider?.isConfigured());
  }

  get isConfigured(): boolean {
    return this.candidates.length > 0;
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

  /**
   * Security notice: someone hit the account-lock threshold. Tells the owner
   * (who may be the one locked out) why, and how to get back in safely.
   */
  async sendAccountLockedEmail(to: string, minutes: number): Promise<void> {
    const resetUrl = `${this.appUrl}/forgot-password`;
    const subject = 'Your GridLearnia account was temporarily locked';
    const text =
      `There were too many unsuccessful sign-in attempts on your GridLearnia account, ` +
      `so sign-in is paused for ${minutes} minutes.\n\n` +
      `If this was you, wait and try again, or reset your password: ${resetUrl}\n\n` +
      `If it wasn't you, someone may know or be guessing your password. ` +
      `Reset it now; resetting also signs out every device.`;
    const html =
      `<p>There were too many unsuccessful sign-in attempts on your GridLearnia account, ` +
      `so sign-in is paused for <strong>${minutes} minutes</strong>.</p>` +
      `<p>If this was you, wait and try again, or <a href="${resetUrl}">reset your password</a>.</p>` +
      `<p>If it wasn't you, someone may know or be guessing your password. ` +
      `Reset it now; resetting also signs out every device.</p>`;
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

  /**
   * A report card for a guardian, PDF attached. Awaited (unlike the others):
   * the caller records whether it went.
   */
  async sendReportCard(input: {
    to: string;
    guardianName: string | null;
    studentName: string;
    schoolName: string;
    seriesName: string;
    pdf: Buffer;
    fileName: string;
  }): Promise<MailOutcome> {
    const { subject, text, html } = reportCardTemplate(input);
    return this.send({
      to: input.to,
      subject,
      text,
      html,
      attachments: [{ filename: input.fileName, content: input.pdf, contentType: 'application/pdf' }],
    });
  }

  /**
   * A vote opening or its results, to someone on the voter list. Awaited, so
   * a caller sending to many people goes one at a time.
   */
  async sendVoteNotice(input: {
    to: string;
    firstName: string | null;
    schoolName: string;
    title: string;
    body: string;
    actionLabel: string;
    /** Path in the app, from the root: "/portal/votes/<id>". */
    path: string;
  }): Promise<MailOutcome> {
    const { subject, text, html } = voteNoticeTemplate({
      ...input,
      link: `${this.appUrl}${input.path}`,
    });
    return this.send({ to: input.to, subject, text, html });
  }

  /**
   * Try each configured provider in turn, returning on the first success.
   * Never throws — a total email outage must not fail the calling request.
   */
  private async send(message: MailMessage): Promise<MailOutcome> {
    // Student accounts have placeholder addresses that cannot receive mail.
    if (isUndeliverable(message.to)) {
      return { sent: false, error: 'This account has no email address' };
    }
    const candidates = this.candidates;

    if (candidates.length === 0) {
      // Dev fallback: surface the content so the flow can be exercised.
      // Never in production: bodies carry reset links, sign-in codes and
      // invitation tokens, and logs are read by far more people (and
      // services) than the recipient's mailbox.
      if (process.env.NODE_ENV === 'production') {
        this.logger.error(
          `[mail:not-sent] to=${message.to} subject="${message.subject}" (no email provider configured; body withheld)`,
        );
      } else {
        this.logger.log(
          `[mail:not-sent] to=${message.to} subject="${message.subject}"\n${message.text}`,
        );
      }
      return { sent: false, error: 'Email is not set up on this server' };
    }

    let lastError = 'Unknown error';

    for (const provider of candidates) {
      try {
        const messageId = await provider.send({ ...message, from: this.from });
        if (provider.name !== this.primary) {
          this.logger.warn(
            `Email to=${message.to} sent via BACKUP provider ${provider.name} (${this.primary} failed: ${lastError})`,
          );
        } else {
          this.logger.log(
            `Email sent via ${provider.name} to=${message.to} id=${messageId}`,
          );
        }
        return { sent: true };
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `Email send failed via ${provider.name} to=${message.to}: ${lastError}`,
        );
        // Loop continues to the backup provider (if any).
      }
    }

    this.logger.error(
      `Email to=${message.to} NOT DELIVERED — all providers failed. Last error: ${lastError}`,
    );
    return { sent: false, error: lastError };
  }

  /**
   * Verify every configured provider's credentials at boot instead of
   * discovering they are dead on the first user-facing send. Never throws: a
   * provider outage at deploy time must not stop the API from starting.
   */
  async onModuleInit(): Promise<void> {
    const candidates = this.candidates;
    if (candidates.length === 0) {
      return;
    }

    await Promise.all(
      candidates.map(async (provider) => {
        const role = provider.name === this.primary ? 'primary' : 'backup';
        try {
          await provider.verify();
          this.logger.log(
            `Email provider ${provider.name} (${role}) credentials verified`,
          );
        } catch (error) {
          this.logger.error(
            `Email provider ${provider.name} (${role}) credential check FAILED: ` +
              `${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }),
    );

    const usable = candidates.map((p) => p.name).join(' -> ');
    this.logger.log(`Email delivery order: ${usable}`);
  }
}
