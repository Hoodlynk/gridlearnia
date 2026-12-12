import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { ImportEntity, ImportJobStatus, ImportRowStatus, Tenant } from '@prisma/client';
import { FastifyReply, FastifyRequest } from 'fastify';
import { CurrentTenant } from '../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { RequireTenant } from '../common/decorators/require-tenant.decorator';
import { SafeUser } from '../common/types';
import { firstFile } from '../common/utils/multipart';
import { RequirePermissions } from '../rbac/decorators/require-permissions.decorator';
import { CreateImportJobDto } from './dto/import-job.dto';
import { ImportJobsService } from './import-jobs.service';

/** Uploads are text/csv and capped well below the multipart limit. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;

@ApiTags('migration')
@ApiBearerAuth()
@RequireTenant()
@Controller('migration/imports')
export class ImportJobsController {
  constructor(private readonly service: ImportJobsService) {}

  @Get('catalog')
  @RequirePermissions('school-settings:view')
  @ApiOperation({
    summary: 'What can be imported, with the columns each file accepts',
  })
  catalog() {
    return this.service.catalog();
  }

  @Get('templates/:entity')
  @RequirePermissions('school-settings:view')
  @ApiOperation({ summary: 'Download a ready-to-fill CSV template' })
  async template(
    @Param('entity') entity: string,
    @Res() reply: FastifyReply,
  ) {
    const key = entity.toUpperCase() as ImportEntity;
    if (!Object.values(ImportEntity).includes(key)) {
      throw new BadRequestException(`Unknown import entity "${entity}"`);
    }
    const { fileName, content } = this.service.template(key);
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${fileName}"`)
      .send(content);
  }

  @Get()
  @RequirePermissions('school-settings:view')
  @ApiQuery({ name: 'entity', required: false, enum: ImportEntity })
  @ApiQuery({ name: 'status', required: false, enum: ImportJobStatus })
  @ApiOperation({ summary: 'List import jobs' })
  list(
    @CurrentTenant() tenant: Tenant,
    @Query('entity') entity?: ImportEntity,
    @Query('status') status?: ImportJobStatus,
  ) {
    return this.service.list(tenant.id, { entity, status });
  }

  @Get(':id')
  @RequirePermissions('school-settings:view')
  @ApiOperation({ summary: 'Get one import job with its counts' })
  get(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.get(tenant.id, id);
  }

  @Get(':id/rows')
  @RequirePermissions('school-settings:view')
  @ApiQuery({ name: 'status', required: false, enum: ImportRowStatus })
  @ApiQuery({ name: 'take', required: false, type: Number })
  @ApiQuery({ name: 'skip', required: false, type: Number })
  @ApiOperation({
    summary: 'Rows with their per-row verdict — filter by INVALID to fix a file',
  })
  rows(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Query('status') status?: ImportRowStatus,
    @Query('take') take?: string,
    @Query('skip') skip?: string,
  ) {
    return this.service.rows(tenant.id, id, {
      status,
      take: take ? Number(take) : undefined,
      skip: skip ? Number(skip) : undefined,
    });
  }

  @Post()
  @RequirePermissions('school-settings:manage')
  @ApiOperation({ summary: 'Start an import job' })
  create(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Body() dto: CreateImportJobDto,
  ) {
    return this.service.create(tenant.id, user.id, dto);
  }

  @Post(':id/file')
  @RequirePermissions('school-settings:manage')
  @ApiConsumes('multipart/form-data')
  @ApiOperation({ summary: 'Upload the CSV — multipart field "file"' })
  async upload(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() req: FastifyRequest,
  ) {
    const file = await firstFile(req);
    if (!file) throw new BadRequestException('No file uploaded');

    let buffer: Buffer;
    try {
      buffer = await file.toBuffer();
    } catch {
      // toBuffer() throws when the multipart size limit truncated the stream.
      throw new BadRequestException('The file is too large');
    }
    if (buffer.length === 0) throw new BadRequestException('The file is empty');
    if (buffer.length > MAX_FILE_BYTES) {
      throw new BadRequestException('The file is larger than 10MB');
    }

    return this.service.attachFile(tenant.id, id, {
      buffer,
      fileName: file.filename ?? 'import.csv',
    });
  }

  @Post(':id/validate')
  @RequirePermissions('school-settings:manage')
  @ApiOperation({
    summary: 'Dry run — resolve every row and report errors, writing nothing',
  })
  validate(
    @CurrentTenant() tenant: Tenant,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.validate(tenant.id, id);
  }

  @Post(':id/commit')
  @RequirePermissions('school-settings:manage')
  @ApiOperation({ summary: 'Write the valid rows into the live tables' })
  commit(
    @CurrentTenant() tenant: Tenant,
    @CurrentUser() user: SafeUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.service.commit(tenant.id, id, user.id);
  }

  @Post(':id/cancel')
  @RequirePermissions('school-settings:manage')
  @ApiOperation({ summary: 'Abandon an uncommitted job' })
  cancel(@CurrentTenant() tenant: Tenant, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.cancel(tenant.id, id);
  }
}
