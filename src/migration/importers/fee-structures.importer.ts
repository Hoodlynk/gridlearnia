import { FeeFrequency, ImportEntity, ImportMode, Prisma } from '@prisma/client';
import { FieldReader } from './fields';
import {
  CommitResult,
  Db,
  EntityImporter,
  ImportContext,
  ValidationResult,
} from './types';

const FREQUENCY_LOOKUP: Record<string, FeeFrequency> = {
  once: FeeFrequency.ONCE,
  onetime: FeeFrequency.ONCE,
  onceoff: FeeFrequency.ONCE,
  term: FeeFrequency.PER_TERM,
  perterm: FeeFrequency.PER_TERM,
  termly: FeeFrequency.PER_TERM,
  year: FeeFrequency.PER_YEAR,
  peryear: FeeFrequency.PER_YEAR,
  annual: FeeFrequency.PER_YEAR,
  annually: FeeFrequency.PER_YEAR,
  yearly: FeeFrequency.PER_YEAR,
};

// Reuse the invoice file's category spellings so a school only learns one set.
import { FeeCategory } from '@prisma/client';

const CATEGORY_LOOKUP: Record<string, FeeCategory> = {
  tuition: FeeCategory.TUITION,
  fees: FeeCategory.TUITION,
  admission: FeeCategory.ADMISSION,
  registration: FeeCategory.ADMISSION,
  transport: FeeCategory.TRANSPORT,
  bus: FeeCategory.TRANSPORT,
  boarding: FeeCategory.BOARDING,
  hostel: FeeCategory.BOARDING,
  meals: FeeCategory.MEALS,
  lunch: FeeCategory.MEALS,
  uniform: FeeCategory.UNIFORM,
  activity: FeeCategory.ACTIVITY,
  exam: FeeCategory.EXAM,
  development: FeeCategory.DEVELOPMENT,
  other: FeeCategory.OTHER,
};

/**
 * The fee schedule itself, so a school can carry its pricing across rather than
 * retyping it. One row is one chargeable item; rows sharing a structure name
 * are folded into one structure, which is how a fee schedule is usually
 * exported — a block of lines under a grade heading.
 */
export const feeStructuresImporter: EntityImporter = {
  entity: ImportEntity.FEE_STRUCTURES,
  label: 'Fee structures',
  description:
    'Your fee schedule. One row per charge; rows sharing a structure name become one structure.',
  requires: { academicYear: true },
  columns: [
    { name: 'structureName', aliases: ['structure', 'fee structure', 'schedule'], required: true, description: 'Rows sharing this name form one structure', example: 'Grade 4 — 2026' },
    { name: 'grade', aliases: ['grade name', 'class level', 'form'], description: 'Leave blank for a campus-wide levy', example: 'Grade 4' },
    { name: 'itemName', aliases: ['item', 'fee item', 'description', 'particulars'], required: true, description: 'What is charged', example: 'Tuition' },
    { name: 'amount', aliases: ['fee', 'charge'], required: true, description: '', example: '15000' },
    { name: 'frequency', aliases: ['freq', 'billing cycle'], description: 'once, per term, per year — defaults to per term', example: 'per term' },
    { name: 'category', description: 'tuition, transport, boarding, meals, uniform, activity, exam, admission, development, other', example: 'tuition' },
    { name: 'isMandatory', aliases: ['mandatory', 'compulsory', 'required'], description: 'yes/no — optional items are not auto-billed', example: 'yes' },
    { name: 'term', aliases: ['term name'], description: 'Pin a per-term item to one term', example: 'Term 1' },
  ],

  async validate(
    db: Db,
    ctx: ImportContext,
    raw: Record<string, string>,
  ): Promise<ValidationResult> {
    const f = new FieldReader(raw);

    const structureName = f.required('structureName', ['structureName', 'structure', 'fee structure', 'schedule']);
    const itemName = f.required('itemName', ['itemName', 'item', 'fee item', 'description', 'particulars']);
    const amount = f.money('amount', ['amount', 'fee', 'charge'], { required: true });
    const gradeName = f.optional(['grade', 'grade name', 'class level', 'form']);
    const termName = f.optional(['term', 'term name']);
    const frequency = f.enum('frequency', ['frequency', 'freq', 'billing cycle'], FREQUENCY_LOOKUP, {
      fallback: FeeFrequency.PER_TERM,
    });
    const category = f.enum('category', ['category', 'type'], CATEGORY_LOOKUP, {
      fallback: FeeCategory.OTHER,
    });
    const mandatoryRaw = f.optional(['isMandatory', 'mandatory', 'compulsory', 'required']);
    const isMandatory = mandatoryRaw ? /^(y|yes|true|1)$/i.test(mandatoryRaw) : true;

    if (!f.ok) return { errors: f.errors };

    let gradeId: string | null = null;
    if (gradeName) {
      const grade = await db.grade.findFirst({
        where: {
          tenantId: ctx.tenantId,
          deletedAt: null,
          name: { equals: gradeName, mode: 'insensitive' },
          section: { campusId: ctx.campusId },
        },
        select: { id: true },
      });
      if (!grade) {
        f.fail('grade', `no grade named "${gradeName}" exists on this campus`);
      } else {
        gradeId = grade.id;
      }
    }

    let termId: string | null = null;
    if (termName) {
      const term = await db.academicTerm.findFirst({
        where: {
          academicYearId: ctx.academicYearId!,
          name: { equals: termName, mode: 'insensitive' },
        },
        select: { id: true },
      });
      if (!term) {
        f.fail('term', `no term named "${termName}" exists in this academic year`);
      } else {
        termId = term.id;
      }
    }
    if (!f.ok) return { errors: f.errors };

    const existingStructure = await db.feeStructure.findFirst({
      where: {
        tenantId: ctx.tenantId,
        deletedAt: null,
        academicYearId: ctx.academicYearId!,
        campusId: ctx.campusId,
        name: { equals: structureName!, mode: 'insensitive' },
      },
      select: { id: true },
    });

    const existingItem = existingStructure
      ? await db.feeItem.findFirst({
          where: {
            feeStructureId: existingStructure.id,
            name: { equals: itemName!, mode: 'insensitive' },
          },
          select: { id: true },
        })
      : null;

    return {
      errors: [],
      matchedId: existingItem?.id,
      normalized: {
        structureName,
        gradeId,
        itemName,
        amount: amount!.toString(),
        frequency,
        category,
        isMandatory,
        termId,
      },
    };
  },

  async commit(
    db: Db,
    ctx: ImportContext,
    n: Record<string, unknown>,
    matchedId?: string,
  ): Promise<CommitResult> {
    if (matchedId && ctx.mode === ImportMode.CREATE_ONLY) {
      return { targetId: matchedId, skipped: true };
    }

    const itemData = {
      name: n.itemName as string,
      amount: new Prisma.Decimal(n.amount as string),
      frequency: n.frequency as FeeFrequency,
      category: n.category as FeeCategory,
      isMandatory: n.isMandatory as boolean,
      termId: (n.termId as string | null) ?? null,
    };

    if (matchedId) {
      const updated = await db.feeItem.update({
        where: { id: matchedId, tenantId: ctx.tenantId },
        data: itemData,
        select: { id: true },
      });
      return { targetId: updated.id };
    }

    // Re-resolve: an earlier row in this commit may have created the structure.
    const structureName = n.structureName as string;
    let structure = await db.feeStructure.findFirst({
      where: {
        tenantId: ctx.tenantId,
        deletedAt: null,
        academicYearId: ctx.academicYearId!,
        campusId: ctx.campusId,
        name: { equals: structureName, mode: 'insensitive' },
      },
      select: { id: true },
    });

    if (!structure) {
      structure = await db.feeStructure.create({
        data: {
          tenantId: ctx.tenantId,
          campusId: ctx.campusId,
          academicYearId: ctx.academicYearId!,
          gradeId: (n.gradeId as string | null) ?? null,
          name: structureName,
        },
        select: { id: true },
      });
    }

    const item = await db.feeItem.create({
      data: { ...itemData, tenantId: ctx.tenantId, feeStructureId: structure.id },
      select: { id: true },
    });
    return { targetId: item.id };
  },
};
