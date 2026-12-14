import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { FastifyReply } from 'fastify';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { TeachingScopeService } from '../rbac/teaching-scope.service';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { sendExport } from '../export/send-export';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import {
  CommentBankEntryDto,
  FillRemarksDto,
  ReportCardSettingsDto,
  ReportCardsPdfQueryDto,
  ReportCardsQueryDto,
  SaveRemarksDto,
  SendReportCardsDto,
  UpdateCommentBankEntryDto,
} from './dto/report-cards.dto';
import { ReportCardsService } from './report-cards.service';

/** Report cards per exam series: remarks, comment bank, PDFs and sending to guardians. */
@ApiTags('report-cards')
@ApiBearerAuth()
@RequireTenant()
@Controller('exams')
export class ReportCardsController {
  constructor(
    private readonly reports: ReportCardsService,
    private readonly scope: TeachingScopeService,
  ) {}

  @Get('series/:id/report-cards')
  @RequirePermissions('report-cards:view')
  @ApiOperation({ summary: 'Report cards for a level (or one stream) in an exam series' })
  cards(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: ReportCardsQueryDto,
  ) {
    return this.reports.cards(tenant.id, id, q);
  }

  @Get('series/:id/report-cards/pdf')
  @RequirePermissions('report-cards:print')
  @ApiOperation({ summary: 'Report cards as one PDF, a page per student' })
  async pdf(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: ReportCardsPdfQueryDto,
    @Res() reply: FastifyReply,
  ) {
    const file = await this.reports.pdf(
      tenant.id,
      id,
      { gradeId: q.gradeId, classId: q.classId },
      q.enrollmentIds,
    );
    return sendExport(reply, file);
  }

  @Put('series/:id/report-cards/remarks')
  @RequirePermissions('report-cards:update')
  @ApiOperation({ summary: 'Save remarks and CBC ratings on report cards' })
  saveRemarks(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveRemarksDto,
  ) {
    return this.reports.saveRemarks(tenant.id, id, dto, user.id);
  }

  @Post('series/:id/report-cards/fill-remarks')
  @RequirePermissions('report-cards:update')
  @ApiOperation({ summary: 'Fill blank remarks from the comment bank' })
  async fill(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: FillRemarksDto,
  ) {
    await this.scope.assertSchoolWide(tenant.id, user.id, 'report-cards', 'fill remarks for a whole level');
    return this.reports.fillRemarks(tenant.id, id, dto);
  }

  @Post('series/:id/report-cards/send')
  @RequirePermissions('report-cards:approve')
  @ApiOperation({ summary: "Email report cards to students' guardians" })
  async send(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SendReportCardsDto,
  ) {
    await this.scope.assertSchoolWide(tenant.id, user.id, 'report-cards', 'send report cards to parents');
    return this.reports.send(tenant.id, id, dto, user.id);
  }

  // ── Settings ──
  @Get('report-cards/settings')
  @RequirePermissions('report-cards:view')
  settings(@CurrentTenant() tenant: Tenant) {
    return this.reports.settings(tenant.id);
  }

  @Patch('report-cards/settings')
  @RequirePermissions('report-cards:update')
  async updateSettings(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Body() dto: ReportCardSettingsDto,
  ) {
    await this.scope.assertSchoolWide(tenant.id, user.id, 'report-cards', 'change report card settings');
    return this.reports.updateSettings(tenant.id, dto);
  }

  // ── Comment bank ──
  @Get('comment-bank')
  @RequirePermissions('report-cards:view')
  bank(@CurrentTenant() tenant: Tenant) {
    return this.reports.bank(tenant.id);
  }

  @Post('comment-bank')
  @RequirePermissions('report-cards:update')
  add(@CurrentTenant() tenant: Tenant, @Body() dto: CommentBankEntryDto) {
    return this.reports.addToBank(tenant.id, dto);
  }

  @Post('comment-bank/suggested')
  @RequirePermissions('report-cards:update')
  @ApiOperation({ summary: 'Add the suggested remarks to the comment bank' })
  addSuggested(@CurrentTenant() tenant: Tenant) {
    return this.reports.addSuggested(tenant.id);
  }

  @Patch('comment-bank/:entryId')
  @RequirePermissions('report-cards:update')
  update(
    @CurrentTenant() tenant: Tenant,
    @Param('entryId', ParseUUIDPipe) entryId: string,
    @Body() dto: UpdateCommentBankEntryDto,
  ) {
    return this.reports.updateBankEntry(tenant.id, entryId, dto);
  }

  @Delete('comment-bank/:entryId')
  @RequirePermissions('report-cards:update')
  remove(@CurrentTenant() tenant: Tenant, @Param('entryId', ParseUUIDPipe) entryId: string) {
    return this.reports.removeBankEntry(tenant.id, entryId);
  }
}
