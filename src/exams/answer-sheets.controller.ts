import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { FastifyReply } from 'fastify';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { sendExport } from '../export/send-export';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import { TeachingScopeService } from '../rbac/teaching-scope.service';
import { AnswerSheetsService } from './answer-sheets.service';
import { ScanSheetsDto } from './dto/answer-sheets.dto';
import { PaperVersion, VERSIONS } from './paper-layout';

const versionOf = (v?: string): PaperVersion =>
  (VERSIONS as readonly string[]).includes(v ?? '') ? (v as PaperVersion) : 'A';

/** Bubble answer sheets for printed papers, and marks read back from them. */
@ApiTags('exams')
@ApiBearerAuth()
@RequireTenant()
@Controller('exams/assessments/:id/answer-sheets')
export class AnswerSheetsController {
  constructor(
    private readonly sheets: AnswerSheetsService,
    private readonly scope: TeachingScopeService,
  ) {}

  @Get('pdf')
  @RequirePermissions('exams:view')
  @ApiOperation({ summary: "Every student's answer sheet as a PDF to print" })
  @ApiQuery({ name: 'version', required: false, enum: VERSIONS })
  @ApiQuery({
    name: 'enrollmentIds',
    required: false,
    description: 'Comma-separated: only these students',
  })
  async pdf(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() reply: FastifyReply,
    @Query('version') version?: string,
    @Query('enrollmentIds') enrollmentIds?: string,
  ) {
    await this.scope.assertAssessment(tenant.id, user.id, id);
    const only = (enrollmentIds ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => /^[0-9a-f-]{36}$/i.test(s))
      .slice(0, 500);
    const file = await this.sheets.pdf(tenant.id, id, versionOf(version), only);
    return sendExport(reply, file);
  }

  @Get('layout')
  @RequirePermissions('exams:update')
  @ApiOperation({ summary: 'Where each bubble is on the sheet, for reading scans' })
  @ApiQuery({ name: 'version', required: false, enum: VERSIONS })
  async layout(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('version') version?: string,
  ) {
    await this.scope.assertAssessment(tenant.id, user.id, id);
    return this.sheets.layout(tenant.id, id, versionOf(version));
  }

  @Post('scan')
  @HttpCode(200)
  @RequirePermissions('exams:update')
  @ApiOperation({ summary: 'Save marks from the bubbles read off scanned sheets' })
  async scan(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ScanSheetsDto,
  ) {
    await this.scope.assertAssessment(tenant.id, user.id, id);
    return this.sheets.scan(tenant.id, id, dto);
  }
}
