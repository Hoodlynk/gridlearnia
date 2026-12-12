import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InvitationStatus } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import { AuditService } from '../audit/audit.service';
import { MailService } from '../mail/mail.service';
import { DbScopes } from '../prisma/db-scope';
import { PrismaService } from '../prisma/prisma.service';
import { QuotaService } from '../quotas/quota.service';
import { UNINVITABLE_ROLE_KEYS } from '../rbac/rbac.constants';
import { RbacService } from '../rbac/rbac.service';
import { CreateInvitationDto } from './dto/create-invitation.dto';

const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const inviteSelect = {
  id: true,
  email: true,
  roleKeys: true,
  status: true,
  expiresAt: true,
  acceptedAt: true,
  createdAt: true,
};

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

@Injectable()
export class InvitationsService {
  private readonly logger = new Logger(InvitationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly rbacService: RbacService,
    private readonly auditService: AuditService,
    private readonly mailService: MailService,
    private readonly quotas: QuotaService,
  ) {}

  /**
   * Invite an email into the school with pre-assigned roles.
   * The raw token only ever leaves here inside the invitation email — the
   * database stores just its SHA-256 hash.
   */
  async create(
    tenantId: string,
    invitedBy: string,
    dto: CreateInvitationDto,
    // Set when the invite is issued *for* a staff profile — accepting it links
    // the new account back to that Staff row. Caller validates tenant ownership.
    staffId?: string,
  ) {
    const forbidden = dto.roleKeys.filter((key) =>
      UNINVITABLE_ROLE_KEYS.includes(key),
    );
    if (forbidden.length > 0) {
      throw new ForbiddenException(
        `Role(s) cannot be granted via invitation: ${forbidden.join(', ')}`,
      );
    }

    // Validate every role exists (tenant clone or system) before inviting.
    for (const key of dto.roleKeys) {
      await this.rbacService.resolveRole(tenantId, key);
    }

    // People may belong to several schools; only a current member of *this*
    // school can't be invited again.
    const alreadyMember = await this.prisma.membership.count({
      where: { tenantId, removedAt: null, user: { email: dto.email } },
    });
    if (alreadyMember > 0) {
      throw new ConflictException('This user is already in your school');
    }

    await this.quotas.assertCanAddMember(tenantId);

    const pending = await this.prisma.invitation.findFirst({
      where: {
        tenantId,
        email: dto.email,
        status: InvitationStatus.PENDING,
        expiresAt: { gt: new Date() },
      },
    });
    if (pending) {
      throw new ConflictException(
        'A pending invitation already exists for this email',
      );
    }

    const token = randomBytes(32).toString('hex');

    const invitation = await this.prisma.invitation.create({
      data: {
        tenantId,
        email: dto.email,
        roleKeys: dto.roleKeys,
        tokenHash: sha256(token),
        invitedBy,
        expiresAt: new Date(Date.now() + INVITE_TTL_MS),
        staffId: staffId ?? null,
      },
      select: inviteSelect,
    });

    this.logger.log(`Invitation created for ${dto.email}`);

    const tenant = await this.prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { name: true },
    });
    // Fire-and-forget: a mail outage must not fail the invitation itself.
    void this.mailService.sendInvitationEmail(
      dto.email,
      token,
      tenant?.name ?? 'your school',
      dto.roleKeys,
      INVITE_TTL_MS / (24 * 60 * 60 * 1000),
    );

    // The raw token is deliberately NOT returned — it only reaches the invitee
    // through the email, the same as verification and password-reset tokens.
    return invitation;
  }

  findAll(tenantId: string) {
    return this.prisma.invitation.findMany({
      where: { tenantId },
      select: inviteSelect,
      orderBy: { createdAt: 'desc' },
    });
  }

  async revoke(tenantId: string, id: string) {
    const invitation = await this.prisma.invitation.findFirst({
      where: { id, tenantId },
    });
    if (!invitation) {
      throw new NotFoundException('Invitation not found');
    }
    if (invitation.status !== InvitationStatus.PENDING) {
      throw new BadRequestException(`Invitation is already ${invitation.status}`);
    }

    return this.prisma.invitation.update({
      where: { id, tenantId },
      data: { status: InvitationStatus.REVOKED },
      select: inviteSelect,
    });
  }

  /**
   * A signed-in user redeems an invite token and joins the school (possibly
   * as their second school). The token is the access check, so the lookup
   * runs in platform scope: the invitee is not a member of the school yet.
   */
  accept(userId: string, token: string) {
    return DbScopes.asPlatform('invitation accept', () => this.acceptAsPlatform(userId, token));
  }

  private async acceptAsPlatform(userId: string, token: string) {
    const invitation = await this.prisma.invitation.findUnique({
      where: { tokenHash: sha256(token) },
      include: { tenant: true },
    });
    if (
      !invitation ||
      invitation.status !== InvitationStatus.PENDING ||
      invitation.expiresAt < new Date()
    ) {
      throw new BadRequestException('Invalid or expired invitation');
    }

    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
    });
    if (!user) {
      throw new NotFoundException('User not found');
    }
    if (user.email !== invitation.email) {
      throw new ForbiddenException(
        'This invitation was issued for a different email address',
      );
    }

    const roles = await Promise.all(
      invitation.roleKeys.map((key) =>
        this.rbacService.resolveRole(invitation.tenantId, key),
      ),
    );

    await this.prisma.$transaction(async (tx) => {
      // Claim the invitation first, atomically: of two concurrent accepts
      // exactly one flips PENDING → ACCEPTED; the other rolls back here.
      const claimed = await tx.invitation.updateMany({
        where: {
          id: invitation.id,
          status: InvitationStatus.PENDING,
          expiresAt: { gt: new Date() },
        },
        data: { status: InvitationStatus.ACCEPTED, acceptedAt: new Date() },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException('Invalid or expired invitation');
      }
      const existing = await tx.membership.findUnique({
        where: { userId_tenantId: { userId, tenantId: invitation.tenantId } },
      });
      if (existing && !existing.removedAt) {
        throw new ConflictException('You are already a member of this school');
      }
      // Seat limit, counted inside the transaction (serialised per school).
      await this.quotas.assertCanAddMember(invitation.tenantId, tx);
      if (existing) {
        // A former member coming back: same row, so their history stays theirs.
        await tx.membership.update({
          where: { id: existing.id },
          data: { removedAt: null, isActive: true },
        });
      } else {
        await tx.membership.create({
          data: { userId, tenantId: invitation.tenantId },
        });
      }
      // The first school someone joins becomes their default.
      if (!user.tenantId) {
        await tx.user.update({
          where: { id: userId },
          data: { tenantId: invitation.tenantId },
        });
      }
      // Grants apply in this school only.
      await tx.userRole.createMany({
        data: roles.map((role) => ({
          userId,
          roleId: role.id,
          tenantId: invitation.tenantId,
        })),
        skipDuplicates: true,
      });
      // If this invite was issued for a staff profile, bind the new account to
      // it — but never steal a link that's already set (Staff.userId is unique).
      if (invitation.staffId) {
        await tx.staff.updateMany({
          where: {
            id: invitation.staffId,
            tenantId: invitation.tenantId,
            userId: null,
            deletedAt: null,
          },
          data: { userId },
        });
      }

    });

    this.rbacService.invalidate(userId);
    this.logger.log(
      `Invitation accepted: user=${user.id} joined ${invitation.tenant.subdomain}`,
    );

    void this.auditService.record({
      action: 'INVITATION_ACCEPTED',
      tenantId: invitation.tenantId,
      actorId: userId,
      resourceType: 'invitation',
      resourceId: invitation.id,
      metadata: { email: user.email, roleKeys: invitation.roleKeys },
      summary: `${user.email} joined ${invitation.tenant.subdomain} as ${invitation.roleKeys.join(' + ')}`,
    });

    return {
      tenant: {
        id: invitation.tenant.id,
        name: invitation.tenant.name,
        subdomain: invitation.tenant.subdomain,
      },
      roles: invitation.roleKeys,
    };
  }
}
