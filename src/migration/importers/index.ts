import { ImportEntity } from '@prisma/client';
import { enrollmentsImporter } from './enrollments.importer';
import { feeStructuresImporter } from './fee-structures.importer';
import { guardiansImporter } from './guardians.importer';
import { invoicesImporter } from './invoices.importer';
import { paymentsImporter } from './payments.importer';
import { resultsImporter } from './results.importer';
import { staffImporter } from './staff.importer';
import { studentsImporter } from './students.importer';
import { EntityImporter } from './types';

/**
 * Every importable entity, in the order a school should run them: each one
 * resolves references that the entries above it created.
 */
export const IMPORTERS: EntityImporter[] = [
  studentsImporter,
  guardiansImporter,
  staffImporter,
  enrollmentsImporter,
  resultsImporter,
  feeStructuresImporter,
  invoicesImporter,
  paymentsImporter,
];

const BY_ENTITY = new Map<ImportEntity, EntityImporter>(
  IMPORTERS.map((importer) => [importer.entity, importer]),
);

export const importerFor = (entity: ImportEntity): EntityImporter => {
  const importer = BY_ENTITY.get(entity);
  if (!importer) throw new Error(`No importer registered for ${entity}`);
  return importer;
};

export * from './types';
