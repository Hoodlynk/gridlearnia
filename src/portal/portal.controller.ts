import { Controller, Get, Param, ParseUUIDPipe, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { FastifyReply } from 'fastify';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { sendExport } from '../export/send-export';
import { ForPersona } from '../rbac/decorators/access.decorator';
import { PortalService } from './portal.service';

/** The parent portal: a guardian's own children, nothing else. */
@ApiTags('portal')
@ApiBearerAuth()
@RequireTenant()
@ForPersona('guardian')
@Controller('portal')
export class PortalController {
  constructor(private readonly portal: PortalService) {}

  @Get('children')
  @ApiOperation({ summary: "The guardian's children: class, attendance, fees, report cards" })
  children(@CurrentTenant() tenant: Tenant, @CurrentUser() user: SafeUser) {
    return this.portal.children(tenant.id, user.id);
  }

  @Get('children/:studentId')
  @ApiOperation({ summary: "One child's recent registers and fee account" })
  child(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('studentId', ParseUUIDPipe) studentId: string,
  ) {
    return this.portal.childDetail(tenant.id, user.id, studentId);
  }

  @Get('children/:studentId/report-cards/:seriesId/pdf')
  @ApiOperation({ summary: 'A report card the school has sent to parents, as a PDF' })
  async reportCard(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('studentId', ParseUUIDPipe) studentId: string,
    @Param('seriesId', ParseUUIDPipe) seriesId: string,
    @Res() reply: FastifyReply,
  ) {
    return sendExport(
      reply,
      await this.portal.reportCardPdf(tenant.id, user.id, studentId, seriesId),
    );
  }
}
