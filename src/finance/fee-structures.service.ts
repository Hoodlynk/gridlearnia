import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateFeeStructureDto,
  FeeItemDto,
  UpdateFeeStructureDto,
} from './dto/fee-structure.dto';
import { money } from './money';

const structureSelect = {
  id: true,
  name: true,
  description: true,
  isActive: true,
  createdAt: true,
  campus: { select: { id: true, name: true } },
  academicYear: { select: { id: true, name: true } },
  grade: { select: { id: true, name: true } },
  items: {
    select: {
      id: true,
      name: true,
      category: true,
      amount: true,
      frequency: true,
      isMandatory: true,
      term: { select: { id: true, name: true } },
    },
    orderBy: { name: 'asc' },
  },
} satisfies Prisma.FeeStructureSelect;

@Injectable()
export class FeeStructuresService {
  constructor(private readonly prisma: PrismaService) {}

  async list(
    tenantId: string,
    filters: { academicYearId?: string; campusId?: string; gradeId?: string },
  ) {
    return this.prisma.feeStructure.findMany({
      where: {
        tenantId,
        deletedAt: null,
        ...(filters.academicYearId
          ? { academicYearId: filters.academicYearId }
          : {}),
        ...(filters.campusId ? { campusId: filters.campusId } : {}),
        ...(filters.gradeId ? { gradeId: filters.gradeId } : {}),
      },
      select: structureSelect,
      orderBy: [{ createdAt: 'desc' }],
    });
  }

  async get(tenantId: string, id: string) {
    const structure = await this.prisma.feeStructure.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: structureSelect,
    });
    if (!structure) throw new NotFoundException('Fee structure not found');
    return structure;
  }

  async create(tenantId: string, dto: CreateFeeStructureDto) {
    await this.assertContext(tenantId, dto.campusId, dto.academicYearId, dto.gradeId);
    await this.assertTermsBelong(dto.academicYearId, dto.items);

    return this.prisma.feeStructure.create({
      data: {
        tenantId,
        campusId: dto.campusId,
        academicYearId: dto.academicYearId,
        gradeId: dto.gradeId ?? null,
        name: dto.name.trim(),
        description: dto.description?.trim() ?? null,
        items: { create: dto.items.map((item) => this.itemData(tenantId, item)) },
      },
      select: structureSelect,
    });
  }

  async update(tenantId: string, id: string, dto: UpdateFeeStructureDto) {
    const existing = await this.prisma.feeStructure.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: { id: true, academicYearId: true },
    });
    if (!existing) throw new NotFoundException('Fee structure not found');

    if (dto.items) {
      await this.assertTermsBelong(existing.academicYearId, dto.items);
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.items) {
        // Replacing the list detaches any invoice line that referenced an old
        // item (feeItemId is SetNull) — the invoice keeps its own amounts, so
        // the bill is unaffected, only the provenance pointer is lost.
        await tx.feeItem.deleteMany({ where: { feeStructureId: id } });
        await tx.feeItem.createMany({
          data: dto.items.map((item) => ({
            ...this.itemData(tenantId, item),
            feeStructureId: id,
          })),
        });
      }

      return tx.feeStructure.update({
        where: { id, tenantId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description?.trim() ?? null }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
        select: structureSelect,
      });
    });
  }

  async remove(tenantId: string, id: string) {
    const structure = await this.prisma.feeStructure.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: { id: true },
    });
    if (!structure) throw new NotFoundException('Fee structure not found');

    await this.prisma.feeStructure.update({
      where: { id, tenantId },
      data: { deletedAt: new Date(), isActive: false },
    });
    return { deleted: true };
  }

  private itemData(tenantId: string, item: FeeItemDto) {
    return {
      tenantId,
      name: item.name.trim(),
      category: item.category ?? 'OTHER',
      amount: money(item.amount),
      frequency: item.frequency ?? 'PER_TERM',
      termId: item.termId ?? null,
      isMandatory: item.isMandatory ?? true,
    };
  }

  private async assertContext(
    tenantId: string,
    campusId: string,
    academicYearId: string,
    gradeId?: string,
  ) {
    const [campus, year, grade] = await Promise.all([
      this.prisma.campus.findFirst({
        where: { id: campusId, tenantId, deletedAt: null },
        select: { id: true },
      }),
      this.prisma.academicYear.findFirst({
        where: { id: academicYearId, tenantId },
        select: { id: true },
      }),
      gradeId
        ? this.prisma.grade.findFirst({
            where: { id: gradeId, tenantId, deletedAt: null },
            select: { id: true, section: { select: { campusId: true } } },
          })
        : Promise.resolve(null),
    ]);

    if (!campus) throw new NotFoundException('Campus not found');
    if (!year) throw new NotFoundException('Academic year not found');
    if (gradeId && !grade) throw new NotFoundException('Grade not found');
    if (grade && grade.section.campusId !== campusId) {
      throw new BadRequestException(
        'Grade belongs to a different campus than the one given',
      );
    }
  }

  /** A PER_TERM item can only name a term inside the structure's own year. */
  private async assertTermsBelong(academicYearId: string, items: FeeItemDto[]) {
    const termIds = [
      ...new Set(items.map((i) => i.termId).filter((id): id is string => !!id)),
    ];
    if (termIds.length === 0) return;

    const found = await this.prisma.academicTerm.findMany({
      where: { id: { in: termIds }, academicYearId },
      select: { id: true },
    });
    if (found.length !== termIds.length) {
      throw new BadRequestException(
        'One or more fee items reference a term outside this academic year',
      );
    }
  }
}
