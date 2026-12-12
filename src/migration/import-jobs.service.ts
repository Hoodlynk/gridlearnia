import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  ImportEntity,
  ImportJobStatus,
  ImportMode,
  ImportRowStatus,
  Prisma,
} from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { QuotaService } from '../quotas/quota.service';
import { StorageService } from '../storage/storage.service';
import { CsvParseError, parseCsv, toCsv } from './csv';
import { CreateImportJobDto } from './dto/import-job.dto';
import { IMPORTERS, importerFor } from './importers';
import { ImportContext, RowError } from './importers/types';

/** A single upload is capped — beyond this a school should split the file. */
const MAX_ROWS = 20_000;
/** Rows per commit transaction. Large enough to be fast, small enough that a
 *  failure rolls back a comprehensible slice rather than the whole file. */
const COMMIT_BATCH = 200;
/** Rows validated per pass — validation is read-only so batching is only
 *  about memory, not atomicity. */
const VALIDATE_BATCH = 500;

const jobSelect = {
  id: true,
  entity: true,
  status: true,
  mode: true,
  sourceSystem: true,
  fileName: true,
  columns: true,
  totalRows: true,
  validRows: true,
  invalidRows: true,
  importedRows: true,
  skippedRows: true,
  failedRows: true,
  error: true,
  createdAt: true,
  validatedAt: true,
  committedAt: true,
  campus: { select: { id: true, name: true } },
  academicYear: { select: { id: true, name: true } },
  term: { select: { id: true, name: true } },
  creator: { select: { id: true, firstName: true, lastName: true, email: true } },
} satisfies Prisma.ImportJobSelect;

@Injectable()
export class ImportJobsService {
  private readonly logger = new Logger(ImportJobsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly quotas: QuotaService,
  ) {}

  /** The catalog the UI renders: what can be imported and with which columns. */
  catalog() {
    return IMPORTERS.map((importer) => ({
      entity: importer.entity,
      label: importer.label,
      description: importer.description,
      requires: importer.requires ?? {},
      columns: importer.columns.map((column) => ({
        name: column.name,
        required: Boolean(column.required),
        description: column.description,
        example: column.example ?? '',
        aliases: column.aliases ?? [],
      })),
    }));
  }

  /** A ready-to-fill CSV: header row plus one example row. */
  template(entity: ImportEntity): { fileName: string; content: string } {
    const importer = importerFor(entity);
    const columns = importer.columns.map((c) => c.name);
    const example = importer.columns.map((c) => c.example ?? '');
    return {
      fileName: `gridlearnia-${entity.toLowerCase().replace(/_/g, '-')}-template.csv`,
      content: toCsv(columns, [example]),
    };
  }

  async list(
    tenantId: string,
    filters: { entity?: ImportEntity; status?: ImportJobStatus },
  ) {
    return this.prisma.importJob.findMany({
      where: {
        tenantId,
        ...(filters.entity ? { entity: filters.entity } : {}),
        ...(filters.status ? { status: filters.status } : {}),
      },
      select: jobSelect,
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  async get(tenantId: string, id: string) {
    const job = await this.prisma.importJob.findFirst({
      where: { id, tenantId },
      select: jobSelect,
    });
    if (!job) throw new NotFoundException('Import job not found');
    return job;
  }

  async create(tenantId: string, userId: string, dto: CreateImportJobDto) {
    const importer = importerFor(dto.entity);

    const campus = await this.prisma.campus.findFirst({
      where: { id: dto.campusId, tenantId, deletedAt: null },
      select: { id: true },
    });
    if (!campus) throw new NotFoundException('Campus not found');

    if (importer.requires?.academicYear && !dto.academicYearId) {
      throw new BadRequestException(
        `${importer.label} must be imported against an academic year`,
      );
    }
    if (dto.academicYearId) {
      const year = await this.prisma.academicYear.findFirst({
        where: { id: dto.academicYearId, tenantId },
        select: { id: true },
      });
      if (!year) throw new NotFoundException('Academic year not found');
    }
    if (dto.termId) {
      const term = await this.prisma.academicTerm.findFirst({
        where: { id: dto.termId, academicYearId: dto.academicYearId },
        select: { id: true },
      });
      if (!term) {
        throw new BadRequestException(
          'Term does not belong to the given academic year',
        );
      }
    }

    return this.prisma.importJob.create({
      data: {
        tenantId,
        campusId: dto.campusId,
        entity: dto.entity,
        mode: dto.mode ?? ImportMode.CREATE_ONLY,
        sourceSystem: dto.sourceSystem?.trim() || null,
        academicYearId: dto.academicYearId ?? null,
        termId: dto.termId ?? null,
        createdBy: userId,
      },
      select: jobSelect,
    });
  }

  /**
   * Read an uploaded CSV into rows. Re-uploading replaces the previous rows
   * outright, so a school can fix their spreadsheet and try again on the same
   * job without accumulating stale lines.
   */
  async attachFile(
    tenantId: string,
    id: string,
    file: { buffer: Buffer; fileName: string },
  ) {
    const job = await this.requireJob(tenantId, id, [
      ImportJobStatus.DRAFT,
      ImportJobStatus.PARSED,
      ImportJobStatus.VALIDATED,
      ImportJobStatus.FAILED,
    ]);

    let parsed;
    try {
      parsed = parseCsv(file.buffer.toString('utf8'));
    } catch (error) {
      const message =
        error instanceof CsvParseError
          ? error.message
          : 'The file could not be read as CSV';
      await this.prisma.importJob.update({
        where: { id, tenantId },
        data: { status: ImportJobStatus.FAILED, error: message },
      });
      throw new BadRequestException(message);
    }

    if (parsed.rows.length === 0) {
      throw new BadRequestException('The file has a header but no data rows');
    }
    if (parsed.rows.length > MAX_ROWS) {
      throw new BadRequestException(
        `The file has ${parsed.rows.length} rows; the limit is ${MAX_ROWS}. Split it and import in parts.`,
      );
    }

    // Keep the original for audit and re-download. A storage outage must not
    // block the import itself — the rows are already in hand.
    let fileKey: string | null = null;
    // Over the school's storage limit (enforce mode) the import still runs;
    // only the archived copy is skipped.
    const canArchive =
      this.storage.isConfigured &&
      (await this.quotas
        .assertStorageAvailable(tenantId, file.buffer.length)
        .then(() => true, () => false));
    if (canArchive) {
      const key = `${this.storage.tenantFolder(tenantId, 'imports')}${id}/${Date.now()}-${file.fileName}`;
      try {
        await this.storage.putObject(key, file.buffer, 'text/csv');
        fileKey = key;
      } catch (error) {
        this.logger.warn(
          `Could not archive import file for job ${id}: ${
            error instanceof Error ? error.message : error
          }`,
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.importRow.deleteMany({ where: { jobId: id } });
      await tx.importRow.createMany({
        data: parsed.rows.map((raw, index) => ({
          jobId: id,
          tenantId,
          rowNumber: index + 1,
          raw: raw as Prisma.InputJsonValue,
          status: ImportRowStatus.PENDING,
        })),
      });
      await tx.importJob.update({
        where: { id, tenantId },
        data: {
          status: ImportJobStatus.PARSED,
          fileKey,
          fileName: file.fileName,
          columns: parsed.columns,
          totalRows: parsed.rows.length,
          validRows: 0,
          invalidRows: 0,
          importedRows: 0,
          skippedRows: 0,
          failedRows: 0,
          error: null,
          validatedAt: null,
          committedAt: null,
        },
      });
    });

    // Surface unrecognized headers as guidance, not an error — an export with
    // extra columns is normal and the recognized ones still import.
    const importer = importerFor(job.entity);
    const known = new Set(
      importer.columns.flatMap((c) =>
        [c.name, ...(c.aliases ?? [])].map((a) =>
          a.toLowerCase().replace(/[^a-z0-9]/g, ''),
        ),
      ),
    );
    const unrecognized = parsed.columns.filter(
      (c) => c && !known.has(c.toLowerCase().replace(/[^a-z0-9]/g, '')),
    );

    return {
      job: await this.get(tenantId, id),
      parsedRows: parsed.rows.length,
      columns: parsed.columns,
      unrecognizedColumns: unrecognized,
    };
  }

  /**
   * Dry run. Resolves every reference and marks each row VALID or INVALID
   * without writing anything to a live table — the school reads the errors,
   * fixes the file, and re-uploads.
   */
  async validate(tenantId: string, id: string) {
    const job = await this.requireJob(tenantId, id, [
      ImportJobStatus.PARSED,
      ImportJobStatus.VALIDATED,
      ImportJobStatus.FAILED,
    ]);
    const importer = importerFor(job.entity);
    const ctx = this.contextFor(job);

    await this.prisma.importJob.update({
      where: { id, tenantId },
      data: { status: ImportJobStatus.VALIDATING, error: null },
    });

    let valid = 0;
    let invalid = 0;
    // Duplicate detection is per-file: two rows claiming the same identity
    // would otherwise both pass and the second silently overwrite the first.
    const seen = new Map<string, number>();

    try {
      let cursor: string | undefined;
      for (;;) {
        const rows = await this.prisma.importRow.findMany({
          where: { jobId: id },
          select: { id: true, rowNumber: true, raw: true },
          orderBy: { rowNumber: 'asc' },
          take: VALIDATE_BATCH,
          ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
        });
        if (rows.length === 0) break;
        cursor = rows[rows.length - 1].id;

        for (const row of rows) {
          const raw = row.raw as Record<string, string>;
          let result;
          try {
            result = await importer.validate(
              this.prisma as never,
              ctx,
              raw,
            );
          } catch (error) {
            result = {
              errors: [
                {
                  field: '_row',
                  message:
                    error instanceof Error ? error.message : 'Validation failed',
                } as RowError,
              ],
            };
          }

          const errors = [...result.errors];
          if (errors.length === 0 && result.normalized) {
            const key = this.identityKey(job.entity, result.normalized);
            if (key) {
              const firstSeen = seen.get(key);
              if (firstSeen !== undefined) {
                errors.push({
                  field: '_row',
                  message: `duplicates row ${firstSeen} in this file`,
                });
              } else {
                seen.set(key, row.rowNumber);
              }
            }
          }

          const ok = errors.length === 0;
          ok ? valid++ : invalid++;

          await this.prisma.importRow.update({
            where: { id: row.id, tenantId },
            data: {
              status: ok ? ImportRowStatus.VALID : ImportRowStatus.INVALID,
              normalized: ok
                ? (this.toJson(result.normalized) as Prisma.InputJsonValue)
                : Prisma.DbNull,
              errors: ok
                ? Prisma.DbNull
                : (errors as unknown as Prisma.InputJsonValue),
              targetId: ok ? (result.matchedId ?? null) : null,
            },
          });
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Validation failed';
      await this.prisma.importJob.update({
        where: { id, tenantId },
        data: { status: ImportJobStatus.FAILED, error: message },
      });
      throw new BadRequestException(message);
    }

    await this.prisma.importJob.update({
      where: { id, tenantId },
      data: {
        status: ImportJobStatus.VALIDATED,
        validRows: valid,
        invalidRows: invalid,
        validatedAt: new Date(),
      },
    });

    return this.get(tenantId, id);
  }

  /**
   * Write the VALID rows. Invalid rows are left alone — a school can commit a
   * partially-clean file, fix the rest, and re-upload the remainder.
   */
  async commit(tenantId: string, id: string, userId: string) {
    const job = await this.requireJob(tenantId, id, [ImportJobStatus.VALIDATED]);
    if (job.validRows === 0) {
      throw new BadRequestException('No valid rows to import');
    }

    const importer = importerFor(job.entity);
    const ctx = this.contextFor(job);

    await this.prisma.importJob.update({
      where: { id, tenantId },
      data: { status: ImportJobStatus.COMMITTING, error: null },
    });

    let imported = 0;
    let skipped = 0;
    let failed = 0;

    try {
      for (;;) {
        const batch = await this.prisma.importRow.findMany({
          where: { jobId: id, status: ImportRowStatus.VALID },
          select: { id: true, rowNumber: true, normalized: true, targetId: true },
          orderBy: { rowNumber: 'asc' },
          take: COMMIT_BATCH,
        });
        if (batch.length === 0) break;

        // Each row is its own transaction: one bad row must not roll back the
        // 199 good ones beside it, and the school gets a per-row verdict.
        for (const row of batch) {
          try {
            const result = await this.prisma.$transaction((tx) =>
              importer.commit(
                tx,
                ctx,
                this.reviveDates(row.normalized as Record<string, unknown>),
                row.targetId ?? undefined,
              ),
            );
            result.skipped ? skipped++ : imported++;
            await this.prisma.importRow.update({
              where: { id: row.id, tenantId },
              data: {
                status: result.skipped
                  ? ImportRowStatus.SKIPPED
                  : ImportRowStatus.IMPORTED,
                targetId: result.targetId,
              },
            });
          } catch (error) {
            failed++;
            const message =
              error instanceof Error ? error.message : 'Write failed';
            this.logger.warn(
              `Import job ${id} row ${row.rowNumber} failed: ${message}`,
            );
            await this.prisma.importRow.update({
              where: { id: row.id, tenantId },
              data: {
                status: ImportRowStatus.FAILED,
                errors: [
                  { field: '_row', message },
                ] as unknown as Prisma.InputJsonValue,
              },
            });
          }
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Import failed';
      await this.prisma.importJob.update({
        where: { id, tenantId },
        data: { status: ImportJobStatus.FAILED, error: message },
      });
      throw new BadRequestException(message);
    }

    const finished = await this.prisma.importJob.update({
      where: { id, tenantId },
      data: {
        status: ImportJobStatus.COMPLETED,
        importedRows: imported,
        skippedRows: skipped,
        failedRows: failed,
        committedAt: new Date(),
      },
      select: jobSelect,
    });

    void this.audit.record({
      action: 'DATA_IMPORT_COMMITTED',
      tenantId,
      actorId: userId,
      resourceType: 'import_job',
      resourceId: id,
      metadata: {
        entity: job.entity,
        sourceSystem: job.sourceSystem,
        imported,
        skipped,
        failed,
        fileName: job.fileName,
      },
      summary: `Imported ${imported} ${job.entity.toLowerCase()} record(s) from ${
        job.sourceSystem ?? 'an external system'
      }${skipped ? `, ${skipped} skipped` : ''}${failed ? `, ${failed} failed` : ''}`,
      critical: true,
    });

    return finished;
  }

  async rows(
    tenantId: string,
    id: string,
    filters: { status?: ImportRowStatus; take?: number; skip?: number },
  ) {
    await this.requireJob(tenantId, id);
    const take = Math.min(filters.take ?? 50, 500);
    const where = {
      jobId: id,
      ...(filters.status ? { status: filters.status } : {}),
    };

    const [items, total] = await Promise.all([
      this.prisma.importRow.findMany({
        where,
        select: {
          id: true,
          rowNumber: true,
          status: true,
          raw: true,
          errors: true,
          targetId: true,
        },
        orderBy: { rowNumber: 'asc' },
        take,
        skip: filters.skip ?? 0,
      }),
      this.prisma.importRow.count({ where }),
    ]);
    return { items, total };
  }

  async cancel(tenantId: string, id: string) {
    const job = await this.requireJob(tenantId, id, [
      ImportJobStatus.DRAFT,
      ImportJobStatus.PARSED,
      ImportJobStatus.VALIDATED,
      ImportJobStatus.FAILED,
    ]);
    return this.prisma.importJob.update({
      where: { id: job.id, tenantId },
      data: { status: ImportJobStatus.CANCELLED },
      select: jobSelect,
    });
  }

  // ---------------------------------------------------------------- helpers

  private async requireJob(
    tenantId: string,
    id: string,
    allowed?: ImportJobStatus[],
  ) {
    const job = await this.prisma.importJob.findFirst({
      where: { id, tenantId },
    });
    if (!job) throw new NotFoundException('Import job not found');
    if (allowed && !allowed.includes(job.status)) {
      throw new BadRequestException(
        `This job is ${job.status} — expected one of: ${allowed.join(', ')}`,
      );
    }
    return job;
  }

  private contextFor(job: {
    tenantId: string;
    campusId: string;
    academicYearId: string | null;
    termId: string | null;
    mode: ImportMode;
    sourceSystem: string | null;
  }): ImportContext {
    return {
      tenantId: job.tenantId,
      campusId: job.campusId,
      academicYearId: job.academicYearId,
      termId: job.termId,
      mode: job.mode,
      sourceSystem: job.sourceSystem,
    };
  }

  /**
   * The natural key a second row would collide on. Invoices and fee structures
   * are deliberately excluded: repeating their identifier across rows is how a
   * multi-line record is expressed, not a duplicate.
   */
  private identityKey(
    entity: ImportEntity,
    normalized: Record<string, unknown>,
  ): string | null {
    switch (entity) {
      case ImportEntity.STUDENTS:
        return `adm:${String(normalized.admissionNumber).toLowerCase()}`;
      case ImportEntity.ENROLLMENTS:
        return `enr:${String(normalized.studentId)}`;
      case ImportEntity.ASSESSMENT_RESULTS:
        return `res:${normalized.enrollmentId}:${normalized.subjectId}:${String(
          normalized.assessmentName,
        ).toLowerCase()}`;
      case ImportEntity.STAFF:
        return `stf:${String(normalized.staffNumber).toLowerCase()}`;
      case ImportEntity.PAYMENTS:
        return `pay:${String(normalized.receiptNumber).toLowerCase()}`;
      case ImportEntity.GUARDIANS:
        return `grd:${normalized.studentId}:${String(
          (normalized.guardian as Record<string, unknown>)?.phone,
        ).toLowerCase()}`;
      default:
        return null;
    }
  }

  /** `normalized` is stored as JSON, so Dates leave as ISO strings. */
  private toJson(value: unknown): unknown {
    return JSON.parse(JSON.stringify(value));
  }

  /**
   * Turn those ISO strings back into Dates on the way into commit(), so an
   * importer can hand the value straight to Prisma without every one of them
   * re-parsing its own date fields.
   */
  private reviveDates<T>(value: T): T {
    if (typeof value === 'string') {
      return (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(value)
        ? new Date(value)
        : value) as T;
    }
    if (Array.isArray(value)) {
      return value.map((item) => this.reviveDates(item)) as unknown as T;
    }
    if (value && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([k, v]) => [
          k,
          this.reviveDates(v),
        ]),
      ) as T;
    }
    return value;
  }
}
