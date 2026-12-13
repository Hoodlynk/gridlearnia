import { CampusStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/**
 * The records a school site fills itself from (the "live" blocks), shared by
 * the public page and the admin editor's preview so both show the same thing.
 * Every query is keyed on the tenantId the caller resolved, nothing else.
 */

export interface SiteProgramme {
  name: string;
  curriculum: string | null;
}

export interface SiteCampus {
  name: string;
  address: string | null;
  phone: string | null;
  isMain: boolean;
}

export interface SiteTerm {
  name: string;
  /** YYYY-MM-DD */
  startDate: string;
  /** YYYY-MM-DD */
  endDate: string;
}

export interface SiteLiveData {
  programmes: SiteProgramme[];
  campuses: SiteCampus[];
  terms: SiteTerm[];
}

const MAX_TERMS = 8;

const ymd = (d: Date) => d.toISOString().slice(0, 10);

export async function loadSiteCampuses(prisma: PrismaService, tenantId: string): Promise<SiteCampus[]> {
  return prisma.campus.findMany({
    where: { tenantId, status: CampusStatus.ACTIVE, deletedAt: null },
    select: { name: true, address: true, phone: true, isMain: true },
    orderBy: [{ isMain: 'desc' }, { name: 'asc' }],
  });
}

/** A section exists once per campus; a site lists each level once. */
export async function loadSiteProgrammes(
  prisma: PrismaService,
  tenantId: string,
): Promise<SiteProgramme[]> {
  const sections = await prisma.section.findMany({
    where: { tenantId, deletedAt: null },
    select: { name: true, order: true, curriculum: { select: { name: true } } },
    orderBy: [{ order: 'asc' }, { name: 'asc' }],
  });
  const seen = new Set<string>();
  return sections
    .filter((p) => {
      const key = p.name.trim().toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((p) => ({ name: p.name, curriculum: p.curriculum?.name ?? null }));
}

/** Current and upcoming terms (ended no earlier than yesterday), soonest first. */
export async function loadSiteTerms(
  prisma: PrismaService,
  tenantId: string,
  now: Date = new Date(),
): Promise<SiteTerm[]> {
  const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  const terms = await prisma.academicTerm.findMany({
    where: { academicYear: { tenantId }, endDate: { gte: since } },
    select: { name: true, startDate: true, endDate: true },
    orderBy: [{ startDate: 'asc' }, { order: 'asc' }],
    take: MAX_TERMS,
  });
  return terms.map((t) => ({ name: t.name, startDate: ymd(t.startDate), endDate: ymd(t.endDate) }));
}

export async function loadSiteLiveData(prisma: PrismaService, tenantId: string): Promise<SiteLiveData> {
  const [programmes, campuses, terms] = await Promise.all([
    loadSiteProgrammes(prisma, tenantId),
    loadSiteCampuses(prisma, tenantId),
    loadSiteTerms(prisma, tenantId),
  ]);
  return { programmes, campuses, terms };
}
