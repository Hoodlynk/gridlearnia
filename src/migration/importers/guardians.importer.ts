import { ImportEntity, ImportMode } from '@prisma/client';
import { FieldReader } from './fields';
import { STUDENT_REF_ALIASES, resolveStudentId } from './student-ref';
import {
  CommitResult,
  Db,
  EntityImporter,
  ImportContext,
  ValidationResult,
} from './types';

/**
 * Parents and guardians, linked to the student on the same row. One row is one
 * guardian↔student link, so a guardian with three children appears three times
 * and is matched (not duplicated) on the second and third rows.
 */
export const guardiansImporter: EntityImporter = {
  entity: ImportEntity.GUARDIANS,
  label: 'Guardians',
  description:
    'Parents and guardians, each linked to one student. Repeat a guardian across rows to link them to several children.',
  columns: [
    { name: 'admissionNumber', aliases: STUDENT_REF_ALIASES.admissionNumber, required: true, description: "The child's admission number (or use studentExternalId)", example: 'ADM-2026-001' },
    { name: 'studentExternalId', aliases: STUDENT_REF_ALIASES.externalId, description: "The child's id in your old system", example: '48213' },
    { name: 'firstName', aliases: ['first name', 'guardian first name'], required: true, description: '', example: 'Grace' },
    { name: 'lastName', aliases: ['last name', 'surname', 'guardian surname'], required: true, description: '', example: 'Otieno' },
    { name: 'phone', aliases: ['mobile', 'telephone', 'phone number'], required: true, description: 'The primary contact number', example: '+254712345678' },
    { name: 'relationship', aliases: ['relation', 'relationship to student'], required: true, description: 'Mother, Father, Uncle, Guardian…', example: 'Mother' },
    { name: 'email', description: '', example: 'grace.otieno@example.com' },
    { name: 'occupation', description: '', example: 'Teacher' },
    { name: 'address', description: '', example: 'PO Box 123, Nairobi' },
    { name: 'isPrimary', aliases: ['primary', 'main contact'], description: 'yes/no — the main contact for this student', example: 'yes' },
    { name: 'externalId', aliases: ['guardian_external_id', 'guardianExternalId', 'parent id'], description: "The guardian's id in your old system", example: 'P-9931' },
  ],

  async validate(
    db: Db,
    ctx: ImportContext,
    raw: Record<string, string>,
  ): Promise<ValidationResult> {
    const f = new FieldReader(raw);

    const studentId = await resolveStudentId(db, ctx, f);
    const firstName = f.required('firstName', ['firstName', 'first name', 'guardian first name']);
    const lastName = f.required('lastName', ['lastName', 'last name', 'surname', 'guardian surname']);
    const phone = f.required('phone', ['phone', 'mobile', 'telephone', 'phone number']);
    const relationship = f.required('relationship', ['relationship', 'relation', 'relationship to student']);
    const email = f.email('email', ['email', 'e-mail']);
    const occupation = f.optional(['occupation', 'job']);
    const address = f.optional(['address']);
    const externalId = f.optional([
      'guardianExternalId',
      'guardian_external_id',
      'parent id',
      'externalId',
    ]);
    const primaryRaw = f.optional(['isPrimary', 'primary', 'main contact']);
    const isPrimary = /^(y|yes|true|1|primary)$/i.test(primaryRaw ?? '');

    if (!f.ok) return { errors: f.errors };

    // Match an existing guardian by external id, else by phone — the number is
    // what schools actually deduplicate parents on.
    const existing = await db.guardian.findFirst({
      where: {
        tenantId: ctx.tenantId,
        deletedAt: null,
        OR: [...(externalId ? [{ externalId }] : []), { phone: phone! }],
      },
      select: { id: true },
    });

    return {
      errors: [],
      matchedId: existing?.id,
      normalized: {
        studentId,
        relationship,
        isPrimary,
        guardian: {
          firstName,
          lastName,
          phone,
          email: email ?? null,
          occupation: occupation ?? null,
          address: address ?? null,
          externalId: externalId ?? null,
        },
      },
    };
  },

  async commit(
    db: Db,
    ctx: ImportContext,
    n: Record<string, unknown>,
    matchedId?: string,
  ): Promise<CommitResult> {
    const guardianData = n.guardian as Record<string, unknown>;
    const studentId = n.studentId as string;

    let guardianId = matchedId;
    if (guardianId) {
      if (ctx.mode === ImportMode.UPSERT) {
        await db.guardian.update({
          where: { id: guardianId, tenantId: ctx.tenantId },
          data: { ...guardianData, sourceSystem: ctx.sourceSystem ?? null } as never,
        });
      }
    } else {
      const created = await db.guardian.create({
        data: {
          ...guardianData,
          tenantId: ctx.tenantId,
          sourceSystem: ctx.sourceSystem ?? null,
        } as never,
        select: { id: true },
      });
      guardianId = created.id;
    }

    // The link is what this row really asserts, so it is created even when the
    // guardian already existed — that is how a second child gets attached.
    const link = await db.studentGuardian.upsert({
      where: { studentId_guardianId: { studentId, guardianId: guardianId! } },
      create: {
        studentId,
        guardianId: guardianId!,
        relationship: n.relationship as string,
        isPrimary: n.isPrimary as boolean,
      },
      update:
        ctx.mode === ImportMode.UPSERT
          ? {
              relationship: n.relationship as string,
              isPrimary: n.isPrimary as boolean,
            }
          : {},
      select: { guardianId: true },
    });

    return { targetId: link.guardianId, skipped: Boolean(matchedId) && ctx.mode === ImportMode.CREATE_ONLY };
  },
};
