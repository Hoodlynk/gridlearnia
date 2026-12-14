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
  guardianId: true,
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

    // The same escalation rules as granting a role directly: each role exists,
    // is within the inviter's own access, and sensitive ones ask for their
    // password (once: the confirmation covers the rest of the list).
    for (const key of dto.roleKeys) {
      await this.rbacService.assertCanGrant(tenantId, invitedBy, key, dto.password, 'invite');
    }

    return this.issue(tenantId, invitedBy, dto.email, dto.roleKeys, { staffId });
  }

  /**
   * Invite a guardian to the parent portal: the account they create is linked
   * to the guardian record and holds no role, so it sees only their children.
   */
  async inviteGuardian(tenantId: string, invitedBy: string, guardianId: string, email?: string) {
    const guardian = await this.prisma.guardian.findFirst({
      where: { id: guardianId, tenantId, deletedAt: null },
      select: { id: true, email: true, userId: true },
    });
    if (!guardian) throw new NotFoundException('Guardian not found');
    if (guardian.userId) {
      throw new ConflictException('This guardian already has an account');
    }
    const to = (email ?? guardian.email)?.trim().toLowerCase();
    if (!to) {
      throw new BadRequestException('This guardian has no email address. Add one to invite them.');
    }

    // A member of staff who is also a parent already has an account here:
    // link it, no invitation needed.
    const member = await this.prisma.membership.findFirst({
      where: { tenantId, removedAt: null, user: { email: to } },
      select: { userId: true },
    });
    if (member) {
      const taken = await this.prisma.guardian.count({
        where: { tenantId, userId: member.userId, deletedAt: null },
      });
      if (taken > 0) {
        throw new ConflictException('That account is already linked to another guardian');
      }
      await this.prisma.guardian.update({
        where: { id: guardian.id },
        data: { userId: member.userId },
      });
      this.rbacService.invalidate(member.userId);
      void this.auditService.record({
        action: 'GUARDIAN_LINKED',
        tenantId,
        actorId: invitedBy,
        resourceType: 'guardian',
        resourceId: guardian.id,
        metadata: { userId: member.userId },
        summary: `${to} can now see their children in the parent portal`,
      });
      return { linked: true as const, email: to };
    }

    return this.issue(tenantId, invitedBy, to, [], { guardianId });
  }

  private async issue(
    tenantId: string,
    invitedBy: string,
    email: string,
    roleKeys: string[],
    link: { staffId?: string; guardianId?: string },
  ) {
    const dto = { email, roleKeys };
    const staffId = link.staffId;

    // People may belong to several schools; only a current member of *this*
    // school can't be invited again.
    const alreadyMember = await this.prisma.membership.count({
      where: { tenantId, removedAt: null, user: { email: dto.email } },
    });
    if (alreadyMember > 0) {
      throw new ConflictException('This user is already in your school');
    }

    if (!link.guardianId) await this.quotas.assertCanAddMember(tenantId);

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
        guardianId: link.guardianId ?? null,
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

    // A role archived since the invite was sent is not handed out.
    const roles = (
      await Promise.all(
        invitation.roleKeys.map((key) =>
          this.rbacService.resolveRole(invitation.tenantId, key),
        ),
      )
    ).filter((role) => !role.archivedAt);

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
      if (!invitation.guardianId) {
        await this.quotas.assertCanAddMember(invitation.tenantId, tx);
      }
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
      // A guardian invite links the account to the guardian record (the
      // parent portal reads children through it); never steal a set link.
      if (invitation.guardianId) {
        await tx.guardian.updateMany({
          where: {
            id: invitation.guardianId,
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
      summary: `${user.email} joined ${invitation.tenant.subdomain} as ${invitation.guardianId ? 'a guardian' : invitation.roleKeys.join(' + ')}`,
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
