import { Global, Module } from '@nestjs/common';
import { MailService } from './mail.service';
import { MailgunProvider } from './providers/mailgun.provider';
import { ResendProvider } from './providers/resend.provider';

@Global()
@Module({
  providers: [MailService, MailgunProvider, ResendProvider],
  exports: [MailService],
})
export class MailModule {}
