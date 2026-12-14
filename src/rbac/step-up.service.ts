import { ForbiddenException, Injectable } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';

/** After a correct password, further sensitive changes skip the prompt for this long. */
const WINDOW_MS = 5 * 60_000;

/**
 * Step-up: a sensitive access change (granting a role that moves money or
 * hands out access, adding such a permission to a role) asks the person
 * making it for their password again. A stolen session alone cannot grant
 * itself or a friend full control.
 */
@Injectable()
export class StepUpService {
  private readonly confirmed = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Passes when the actor confirmed in the last few minutes, or `password` is
   * theirs. Otherwise a 403 with code STEP_UP_REQUIRED (no password sent) or
   * STEP_UP_FAILED (wrong password), which the app answers with a prompt.
   */
  async require(
    actorId: string,
    password: string | undefined,
    context: { tenantId: string; what: string },
  ): Promise<void> {
    const until = this.confirmed.get(actorId);
    if (until && until > Date.now()) return;

    if (!password) {
      throw new ForbiddenException({
        code: 'STEP_UP_REQUIRED',
        message: `Enter your password to ${context.what}.`,
      });
    }

    const actor = await this.prisma.user.findUnique({
      where: { id: actorId },
      select: { passwordHash: true, email: true },
    });
    const ok = actor ? await bcrypt.compare(password, actor.passwordHash) : false;
    if (!ok) {
      void this.audit.record({
        action: 'STEP_UP_FAILED',
        tenantId: context.tenantId,
        actorId,
        resourceType: 'user',
        resourceId: actorId,
        summary: `Wrong password when trying to ${context.what}`,
      });
      throw new ForbiddenException({
        code: 'STEP_UP_FAILED',
        message: 'That password is not right. Try again.',
      });
    }

    this.confirmed.set(actorId, Date.now() + WINDOW_MS);
  }
}
