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
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { FastifyReply } from 'fastify';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { SafeUser } from '../common/types';
import { TeachingScopeService } from '../rbac/teaching-scope.service';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { parseFormat, sendExport } from '../export/send-export';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import {
  CreateSeriesDto,
  PaperAnalysisQueryDto,
  ResultsExportQueryDto,
  ResultsQueryDto,
  SaveQuestionScoresDto,
  SeriesAssessmentsDto,
  UpdateSeriesDto,
} from './dto/results.dto';
import { QuestionScoresService } from './question-scores.service';
import { SeriesService } from './series.service';

/** Exam series and their results, marks per question, and item analysis. */
@ApiTags('exams')
@ApiBearerAuth()
@RequireTenant()
@Controller('exams')
export class ResultsController {
  constructor(
    private readonly series: SeriesService,
    private readonly questionScores: QuestionScoresService,
    private readonly scope: TeachingScopeService,
  ) {}

  // ── Series ─────────────────────────────────────────────────────────────
  @Get('series')
  @RequirePermissions('exams:view')
  @ApiOperation({ summary: 'Exam series, newest first' })
  @ApiQuery({ name: 'academicYearId', required: false })
  listSeries(@CurrentTenant() tenant: Tenant, @Query('academicYearId') academicYearId?: string) {
    return this.series.list(tenant.id, academicYearId || undefined);
  }

  @Post('series')
  @RequirePermissions('exams:create')
  @ApiOperation({ summary: 'Start an exam series, optionally with assessments in it' })
  async createSeries(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Body() dto: CreateSeriesDto,
  ) {
    await this.scope.assertSchoolWide(tenant.id, user.id, 'exams', 'run exam series');
    return this.series.create(tenant.id, dto);
  }

  @Patch('series/:id')
  @RequirePermissions('exams:update')
  async updateSeries(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSeriesDto,
  ) {
    await this.scope.assertSchoolWide(tenant.id, user.id, 'exams', 'run exam series');
    return this.series.update(tenant.id, id, dto);
  }

  @Delete('series/:id')
  @RequirePermissions('exams:delete')
  @ApiOperation({ summary: 'Delete a series; its assessments and marks stay' })
  async removeSeries(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    await this.scope.assertSchoolWide(tenant.id, user.id, 'exams', 'run exam series');
    return this.series.remove(tenant.id, id);
  }

  @Put('series/:id/assessments')
  @RequirePermissions('exams:update')
  @ApiOperation({ summary: 'Add assessments to the series or take them out' })
  async setSeriesAssessments(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SeriesAssessmentsDto,
  ) {
    await this.scope.assertSchoolWide(tenant.id, user.id, 'exams', 'run exam series');
    return this.series.setAssessments(tenant.id, id, dto);
  }

  @Get('series/:id/results')
  @RequirePermissions('exams:view')
  @ApiOperation({
    summary:
      'Merit list, subject, stream and grade analysis for one level, with change since the previous series',
  })
  results(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: ResultsQueryDto,
  ) {
    return this.series.results(tenant.id, id, q);
  }

  @Get('series/:id/results/export')
  @RequirePermissions('exams:view')
  @ApiOperation({ summary: 'The merit list as CSV or PDF' })
  async exportResults(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: ResultsExportQueryDto,
    @Res() reply: FastifyReply,
  ) {
    const file = await this.series.exportResults(tenant.id, id, q, parseFormat(q.format));
    return sendExport(reply, file);
  }

  // ── Marks per question ─────────────────────────────────────────────────
  @Get('assessments/:id/question-scores')
  @RequirePermissions('exams:view')
  @ApiOperation({
    summary: "Each student's marks per question, for an assessment set from a paper",
  })
  questionSheet(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.questionScores.sheet(tenant.id, id);
  }

  @Put('assessments/:id/question-scores')
  @RequirePermissions('exams:update')
  @ApiOperation({ summary: 'Save marks per question; totals follow' })
  async saveQuestionScores(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveQuestionScoresDto,
  ) {
    await this.scope.assertAssessment(tenant.id, user.id, id);
    return this.questionScores.save(tenant.id, id, dto);
  }

  @Get('papers/:id/analysis')
  @RequirePermissions('exams:view')
  @ApiOperation({ summary: 'Item analysis: facility and discrimination of each question' })
  paperAnalysis(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: PaperAnalysisQueryDto,
  ) {
    return this.questionScores.paperAnalysis(tenant.id, id, q);
  }
}
