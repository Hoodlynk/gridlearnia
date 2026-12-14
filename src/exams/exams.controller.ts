import {
  BadRequestException,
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
  Req,
  Res,
} from '@nestjs/common';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { QuestionDifficulty, QuestionType, Tenant } from '@prisma/client';
import { FastifyReply, FastifyRequest } from 'fastify';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { TeachingScopeService } from '../rbac/teaching-scope.service';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { firstFile } from '../common/utils/multipart';
import { sendExport } from '../export/send-export';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import {
  CreateAssessmentsFromPaperDto,
  CreatePaperDto,
  GeneratePaperDto,
  SetPaperItemsDto,
  UpdatePaperDto,
} from './dto/paper.dto';
import { CreateQuestionDto, UpdateQuestionDto } from './dto/question.dto';
import { ExamImagesService } from './exam-images.service';
import { PaperVersion, VERSIONS } from './paper-layout';
import { PapersService } from './papers.service';
import { QuestionsService } from './questions.service';

const oneOf = <T extends string>(
  value: string | undefined,
  allowed: readonly T[],
): T | undefined =>
  value && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;

@ApiTags('exams')
@ApiBearerAuth()
@RequireTenant()
@Controller('exams')
export class ExamsController {
  constructor(
    private readonly questions: QuestionsService,
    private readonly papers: PapersService,
    private readonly images: ExamImagesService,
    private readonly scope: TeachingScopeService,
  ) {}

  // ── Question bank ──────────────────────────────────────────────────────
  @Get('questions')
  @RequirePermissions('exams:view')
  @ApiOperation({ summary: 'Search the question bank (50 a page)' })
  @ApiQuery({ name: 'subjectId', required: false })
  @ApiQuery({ name: 'gradeId', required: false })
  @ApiQuery({ name: 'topic', required: false })
  @ApiQuery({ name: 'type', required: false, enum: QuestionType })
  @ApiQuery({ name: 'difficulty', required: false, enum: QuestionDifficulty })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'page', required: false })
  listQuestions(@CurrentTenant() tenant: Tenant, @Query() q: Record<string, string | undefined>) {
    return this.questions.list(tenant.id, {
      subjectId: q.subjectId || undefined,
      gradeId: q.gradeId || undefined,
      topic: q.topic || undefined,
      type: oneOf(q.type, Object.values(QuestionType)),
      difficulty: oneOf(q.difficulty, Object.values(QuestionDifficulty)),
      search: q.search,
      page: q.page ? Number(q.page) || 1 : 1,
    });
  }

  @Get('questions/topics')
  @RequirePermissions('exams:view')
  @ApiOperation({ summary: 'Topics and sub-topics used in the bank, with counts' })
  topics(@CurrentTenant() tenant: Tenant, @Query('subjectId') subjectId?: string) {
    return this.questions.topics(tenant.id, subjectId || undefined);
  }

  @Get('questions/summary')
  @RequirePermissions('exams:view')
  @ApiOperation({ summary: 'How many questions the bank holds, by type and difficulty' })
  summary(
    @CurrentTenant() tenant: Tenant,
    @Query('subjectId', ParseUUIDPipe) subjectId: string,
    @Query('gradeId') gradeId?: string,
  ) {
    return this.questions.summary(tenant.id, subjectId, gradeId || undefined);
  }

  @Get('questions/:id')
  @RequirePermissions('exams:view')
  getQuestion(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.questions.get(tenant.id, id);
  }

  @Post('questions')
  @RequirePermissions('exams:create')
  @ApiOperation({ summary: 'Add a question to the bank' })
  createQuestion(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Body() dto: CreateQuestionDto,
  ) {
    return this.questions.create(tenant.id, user.id, dto);
  }

  @Patch('questions/:id')
  @RequirePermissions('exams:update')
  updateQuestion(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateQuestionDto,
  ) {
    return this.questions.update(tenant.id, id, dto);
  }

  @Post('questions/:id/duplicate')
  @RequirePermissions('exams:create')
  duplicateQuestion(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.questions.duplicate(tenant.id, user.id, id);
  }

  @Delete('questions/:id')
  @RequirePermissions('exams:delete')
  @ApiOperation({ summary: 'Remove from the bank (papers that use it keep it)' })
  removeQuestion(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.questions.remove(tenant.id, id);
  }

  // ── Diagrams ───────────────────────────────────────────────────────────
  @Post('images')
  @RequirePermissions('exams:create')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload a diagram: multipart "file", PNG or JPEG up to 3MB' })
  async uploadImage(@CurrentTenant() tenant: Tenant, @Req() req: FastifyRequest) {
    const file = await firstFile(req);
    if (!file) throw new BadRequestException('No file uploaded');
    let buffer: Buffer;
    try {
      buffer = await file.toBuffer();
    } catch {
      throw new BadRequestException('The file is too large');
    }
    return this.images.upload(tenant.id, { buffer, mimeType: file.mimetype });
  }

  @Get('images/urls')
  @RequirePermissions('exams:view')
  @ApiOperation({ summary: 'Short-lived URLs for diagrams, ?ids=a,b,c' })
  imageUrls(@CurrentTenant() tenant: Tenant, @Query('ids') ids?: string) {
    const list = (ids ?? '').split(',').filter((id) => /^[0-9a-f-]{36}$/i.test(id));
    return this.images.urls(tenant.id, list);
  }

  // ── Papers ─────────────────────────────────────────────────────────────
  @Get('papers')
  @RequirePermissions('exams:view')
  @ApiQuery({ name: 'subjectId', required: false })
  @ApiQuery({ name: 'gradeId', required: false })
  @ApiQuery({ name: 'search', required: false })
  listPapers(
    @CurrentTenant() tenant: Tenant,
    @Query('subjectId') subjectId?: string,
    @Query('gradeId') gradeId?: string,
    @Query('search') search?: string,
  ) {
    return this.papers.list(tenant.id, {
      subjectId: subjectId || undefined,
      gradeId: gradeId || undefined,
      search,
    });
  }

  @Post('papers')
  @RequirePermissions('exams:create')
  createPaper(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Body() dto: CreatePaperDto,
  ) {
    return this.papers.create(tenant.id, user.id, dto);
  }

  @Get('papers/:id')
  @RequirePermissions('exams:view')
  getPaper(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.papers.get(tenant.id, id);
  }

  @Patch('papers/:id')
  @RequirePermissions('exams:update')
  updatePaper(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePaperDto,
  ) {
    return this.papers.update(tenant.id, id, dto);
  }

  @Put('papers/:id/items')
  @RequirePermissions('exams:update')
  @ApiOperation({ summary: "Set the paper's questions, in order" })
  setItems(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SetPaperItemsDto,
  ) {
    return this.papers.setItems(tenant.id, id, dto);
  }

  @Post('papers/:id/generate')
  @RequirePermissions('exams:update')
  @ApiOperation({ summary: 'Fill sections from the bank to a blueprint' })
  generate(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: GeneratePaperDto,
  ) {
    return this.papers.generate(tenant.id, id, dto);
  }

  @Post('papers/:id/duplicate')
  @RequirePermissions('exams:create')
  duplicatePaper(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.papers.duplicate(tenant.id, user.id, id);
  }

  @Delete('papers/:id')
  @RequirePermissions('exams:delete')
  removePaper(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.papers.remove(tenant.id, id);
  }

  @Post('papers/:id/assessments')
  @RequirePermissions('exams:create')
  @ApiOperation({ summary: 'Create an assessment from the paper for each class' })
  async createAssessments(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateAssessmentsFromPaperDto,
  ) {
    await this.scope.assertPaperClasses(tenant.id, user.id, id, dto.classIds);
    return this.papers.createAssessments(tenant.id, id, dto);
  }

  @Get('papers/:id/pdf')
  @RequirePermissions('exams:view')
  @ApiOperation({ summary: 'The question paper or marking scheme as a PDF, in version A–D' })
  @ApiQuery({ name: 'kind', required: false, enum: ['paper', 'scheme'] })
  @ApiQuery({ name: 'version', required: false, enum: VERSIONS })
  async pdf(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() reply: FastifyReply,
    @Query('kind') kind?: string,
    @Query('version') version?: string,
  ) {
    const file = await this.papers.pdf(
      tenant.id,
      id,
      kind === 'scheme' ? 'scheme' : 'paper',
      oneOf<PaperVersion>(version, VERSIONS) ?? 'A',
    );
    return sendExport(reply, file);
  }
}
