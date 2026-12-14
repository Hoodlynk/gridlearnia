import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, QuestionDifficulty, QuestionType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CreateQuestionDto, QuestionFilters, UpdateQuestionDto } from './dto/question.dto';
import { checkQuestion, imageIdsOf, QuestionContent } from './question-content';

export const questionSelect = {
  id: true,
  subjectId: true,
  gradeId: true,
  topic: true,
  subTopic: true,
  type: true,
  difficulty: true,
  marks: true,
  content: true,
  createdAt: true,
  updatedAt: true,
  subject: { select: { id: true, name: true, code: true } },
  grade: { select: { id: true, name: true } },
  _count: { select: { uses: true } },
} satisfies Prisma.QuestionSelect;

type Row = Prisma.QuestionGetPayload<{ select: typeof questionSelect }>;

export function toQuestion(row: Row) {
  const { _count, marks, content, ...rest } = row;
  return {
    ...rest,
    marks: Number(marks),
    content: content as unknown as QuestionContent,
    usedInPapers: _count.uses,
  };
}

const PAGE_SIZE = 50;

/**
 * The school's question bank: questions per subject and level, written once
 * and reused across papers. Removing a question hides it from the bank but
 * keeps it on papers that already use it.
 */
@Injectable()
export class QuestionsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(tenantId: string, f: QuestionFilters) {
    const search = f.search?.trim();
    const where: Prisma.QuestionWhereInput = {
      tenantId,
      deletedAt: null,
      ...(f.subjectId ? { subjectId: f.subjectId } : {}),
      ...(f.gradeId ? { gradeId: f.gradeId } : {}),
      ...(f.topic ? { topic: { equals: f.topic, mode: 'insensitive' } } : {}),
      ...(f.type ? { type: f.type } : {}),
      ...(f.difficulty ? { difficulty: f.difficulty } : {}),
      ...(search
        ? {
            OR: [
              { searchText: { contains: search, mode: 'insensitive' } },
              { topic: { contains: search, mode: 'insensitive' } },
              { subTopic: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const page = Math.max(1, f.page ?? 1);
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.question.findMany({
        where,
        select: questionSelect,
        orderBy: [{ updatedAt: 'desc' }],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
      }),
      this.prisma.question.count({ where }),
    ]);
    return { items: rows.map(toQuestion), total, page, pageSize: PAGE_SIZE };
  }

  /** Topics already used for a subject, for the topic field's suggestions. */
  async topics(tenantId: string, subjectId?: string) {
    const rows = await this.prisma.question.groupBy({
      by: ['topic', 'subTopic'],
      where: {
        tenantId,
        deletedAt: null,
        topic: { not: null },
        ...(subjectId ? { subjectId } : {}),
      },
      _count: { _all: true },
      orderBy: { topic: 'asc' },
    });
    const topics = new Map<string, { topic: string; count: number; subTopics: Set<string> }>();
    for (const row of rows) {
      const topic = row.topic as string;
      const entry = topics.get(topic) ?? { topic, count: 0, subTopics: new Set<string>() };
      entry.count += row._count._all;
      if (row.subTopic) entry.subTopics.add(row.subTopic);
      topics.set(topic, entry);
    }
    return [...topics.values()].map((t) => ({ ...t, subTopics: [...t.subTopics].sort() }));
  }

  async get(tenantId: string, id: string) {
    const row = await this.prisma.question.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: questionSelect,
    });
    if (!row) throw new NotFoundException('Question not found');
    return toQuestion(row);
  }

  async create(tenantId: string, userId: string, dto: CreateQuestionDto) {
    await this.assertSubject(tenantId, dto.subjectId);
    if (dto.gradeId) await this.assertGrade(tenantId, dto.gradeId);
    const checked = checkQuestion(dto.type, dto.content, dto.marks);
    await this.assertImages(tenantId, checked.content);
    const row = await this.prisma.question.create({
      data: {
        tenantId,
        subjectId: dto.subjectId,
        gradeId: dto.gradeId ?? null,
        topic: dto.topic?.trim() || null,
        subTopic: dto.subTopic?.trim() || null,
        type: dto.type,
        difficulty: dto.difficulty ?? 'MEDIUM',
        marks: checked.marks,
        content: checked.content as unknown as Prisma.InputJsonValue,
        searchText: checked.searchText,
        createdById: userId,
      },
      select: questionSelect,
    });
    return toQuestion(row);
  }

  async update(tenantId: string, id: string, dto: UpdateQuestionDto) {
    const existing = await this.prisma.question.findFirst({
      where: { id, tenantId, deletedAt: null },
      select: { type: true, content: true, marks: true },
    });
    if (!existing) throw new NotFoundException('Question not found');
    if (dto.subjectId) await this.assertSubject(tenantId, dto.subjectId);
    if (dto.gradeId) await this.assertGrade(tenantId, dto.gradeId);

    const type: QuestionType = dto.type ?? existing.type;
    const reshape = dto.type !== undefined || dto.content !== undefined || dto.marks !== undefined;
    const checked = reshape
      ? checkQuestion(type, dto.content ?? existing.content, dto.marks ?? Number(existing.marks))
      : null;
    if (checked) await this.assertImages(tenantId, checked.content);

    const row = await this.prisma.question.update({
      where: { id, tenantId },
      data: {
        ...(dto.subjectId ? { subjectId: dto.subjectId } : {}),
        ...(dto.gradeId !== undefined ? { gradeId: dto.gradeId || null } : {}),
        ...(dto.topic !== undefined ? { topic: dto.topic?.trim() || null } : {}),
        ...(dto.subTopic !== undefined ? { subTopic: dto.subTopic?.trim() || null } : {}),
        ...(dto.difficulty ? { difficulty: dto.difficulty } : {}),
        ...(checked
          ? {
              type,
              marks: checked.marks,
              content: checked.content as unknown as Prisma.InputJsonValue,
              searchText: checked.searchText,
            }
          : {}),
      },
      select: questionSelect,
    });
    return toQuestion(row);
  }

  async duplicate(tenantId: string, userId: string, id: string) {
    const source = await this.prisma.question.findFirst({
      where: { id, tenantId, deletedAt: null },
    });
    if (!source) throw new NotFoundException('Question not found');
    const row = await this.prisma.question.create({
      data: {
        tenantId,
        subjectId: source.subjectId,
        gradeId: source.gradeId,
        topic: source.topic,
        subTopic: source.subTopic,
        type: source.type,
        difficulty: source.difficulty,
        marks: source.marks,
        content: source.content as Prisma.InputJsonValue,
        searchText: source.searchText,
        createdById: userId,
      },
      select: questionSelect,
    });
    return toQuestion(row);
  }

  async remove(tenantId: string, id: string) {
    const { count } = await this.prisma.question.updateMany({
      where: { id, tenantId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
    if (count === 0) throw new NotFoundException('Question not found');
    return { id };
  }

  /** Bank counts per difficulty and type for a subject, for the blueprint form. */
  async summary(tenantId: string, subjectId: string, gradeId?: string) {
    const rows = await this.prisma.question.groupBy({
      by: ['type', 'difficulty'],
      where: { tenantId, deletedAt: null, subjectId, ...(gradeId ? { gradeId } : {}) },
      _count: { _all: true },
      _sum: { marks: true },
    });
    return rows.map((r) => ({
      type: r.type as QuestionType,
      difficulty: r.difficulty as QuestionDifficulty,
      count: r._count._all,
      marks: Number(r._sum.marks ?? 0),
    }));
  }

  async assertSubject(tenantId: string, subjectId: string) {
    const subject = await this.prisma.subject.findFirst({
      where: { id: subjectId, OR: [{ tenantId }, { tenantId: null }] },
      select: { id: true },
    });
    if (!subject) throw new BadRequestException('Subject not found for this school');
  }

  async assertGrade(tenantId: string, gradeId: string) {
    const grade = await this.prisma.grade.findFirst({
      where: { id: gradeId, tenantId, deletedAt: null },
      select: { id: true },
    });
    if (!grade) throw new BadRequestException('Level not found for this school');
  }

  private async assertImages(tenantId: string, content: QuestionContent) {
    const ids = imageIdsOf(content);
    if (ids.length === 0) return;
    const found = await this.prisma.examImage.count({ where: { tenantId, id: { in: ids } } });
    if (found !== new Set(ids).size) throw new BadRequestException('Unknown diagram');
  }
}
