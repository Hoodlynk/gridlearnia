import { ImportEntity, ImportMode, Prisma } from '@prisma/client';

/** Anything that can run a query — the client or an interactive transaction. */
export type Db = Prisma.TransactionClient;

/** Everything a row is interpreted against, taken from the job. */
export interface ImportContext {
  tenantId: string;
  campusId: string;
  academicYearId?: string | null;
  termId?: string | null;
  mode: ImportMode;
  sourceSystem?: string | null;
}

export interface RowError {
  /** The source column the problem is in, or '_row' for a whole-row problem. */
  field: string;
  message: string;
}

export interface ValidationResult {
  /** Present only when there are no errors. Handed verbatim to commit(). */
  normalized?: Record<string, unknown>;
  errors: RowError[];
  /**
   * An existing record this row matched. In CREATE_ONLY mode the row is
   * SKIPPED; in UPSERT mode it is updated.
   */
  matchedId?: string;
}

export interface CommitResult {
  targetId: string;
  /** True when an existing record was left untouched (CREATE_ONLY). */
  skipped?: boolean;
}

/** One column of a source file, as advertised in the downloadable template. */
export interface ColumnSpec {
  /** Canonical header written into the template. */
  name: string;
  /** Other spellings accepted from an uploaded file. */
  aliases?: string[];
  required?: boolean;
  description: string;
  example?: string;
}

/**
 * How one entity is imported. Validation must be side-effect free: it runs on
 * every dry run and may run many times before a school commits.
 */
export interface EntityImporter {
  entity: ImportEntity;
  label: string;
  description: string;
  columns: ColumnSpec[];
  /** Job-level context this entity cannot be imported without. */
  requires?: { academicYear?: boolean; term?: boolean };

  validate(
    db: Db,
    ctx: ImportContext,
    raw: Record<string, string>,
  ): Promise<ValidationResult>;

  commit(
    db: Db,
    ctx: ImportContext,
    normalized: Record<string, unknown>,
    matchedId?: string,
  ): Promise<CommitResult>;
}

/** All header spellings a column will answer to. */
export const aliasesOf = (column: ColumnSpec): string[] => [
  column.name,
  ...(column.aliases ?? []),
];
