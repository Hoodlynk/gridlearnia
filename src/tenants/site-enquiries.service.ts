import { Injectable, NotFoundException } from '@nestjs/common';
import { SiteEnquiryStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

const MAX_LISTED = 100;

const VIEW = {
  id: true,
  name: true,
  email: true,
  phone: true,
  message: true,
  status: true,
  createdAt: true,
  handledAt: true,
} as const;

/**
 * The school's inbox of messages sent through its website's contact form.
 * Every query is keyed on the session's tenantId.
 */
@Injectable()
export class SiteEnquiriesService {
  constructor(private readonly prisma: PrismaService) {}

  async list(tenantId: string, status?: SiteEnquiryStatus) {
    const [items, newCount] = await Promise.all([
      this.prisma.siteEnquiry.findMany({
        where: { tenantId, ...(status ? { status } : {}) },
        select: VIEW,
        orderBy: { createdAt: 'desc' },
        take: MAX_LISTED,
      }),
      this.prisma.siteEnquiry.count({ where: { tenantId, status: SiteEnquiryStatus.NEW } }),
    ]);
    return { items, newCount };
  }

  async setStatus(tenantId: string, id: string, status: SiteEnquiryStatus) {
    const existing = await this.prisma.siteEnquiry.findFirst({
      where: { id, tenantId },
      select: { id: true, status: true, handledAt: true },
    });
    if (!existing) throw new NotFoundException('Enquiry not found');
    const handledAt =
      status === SiteEnquiryStatus.HANDLED
        ? existing.status === SiteEnquiryStatus.HANDLED && existing.handledAt
          ? existing.handledAt
          : new Date()
        : null;
    return this.prisma.siteEnquiry.update({
      // Ownership checked above; the id alone is unique.
      where: { id: existing.id },
      data: { status, handledAt },
      select: VIEW,
    });
  }

  async remove(tenantId: string, id: string) {
    const { count } = await this.prisma.siteEnquiry.deleteMany({ where: { id, tenantId } });
    if (count === 0) throw new NotFoundException('Enquiry not found');
    return { deleted: true };
  }
}
