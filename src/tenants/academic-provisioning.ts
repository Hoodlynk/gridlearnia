/**
 * Defaults used when a newly approved school is provisioned with its academic
 * structure. The applicant picks a country (or an international curriculum)
 * and then which sections (education bands) the school offers during
 * onboarding; approval turns that choice into Section rows and gives the
 * school a ready-to-edit academic calendar.
 */

/**
 * Every education band an applicant can choose from, across all supported
 * systems, ordered by schooling stage — earliest first. `orderedSections`
 * ranks by position in this list, so a school's picks always come back in the
 * order a learner passes through them, whichever system they came from.
 *
 * This is the union of the `levels` of every entry in EDUCATION_SYSTEMS
 * below; an applicant only ever sees the bands of the system they picked.
 */
export const SECTION_OPTIONS = [
  // Early years
  'Early Years',
  'Kindergarten',
  'Nursery',
  'Pre-Primary',
  // Primary
  'Primary Years Programme (PYP)',
  'Elementary',
  'Primary',
  // Lower / junior secondary
  'Junior Secondary',
  'Lower Secondary',
  'Middle School',
  'Middle Years Programme (MYP)',
  'O-Level',
  // Upper / senior secondary
  'Secondary',
  'Senior Secondary',
  'Upper Secondary',
  'High School',
  'A-Level',
  'Sixth Form',
  'Diploma Programme (DP)',
] as const;

export type SectionOption = (typeof SECTION_OPTIONS)[number];

/**
 * A country's education system, or an international curriculum. The applicant
 * picks one of these first and the section checkboxes are drawn from its
 * `levels` — so a Ugandan school is offered O-Level/A-Level while a Kenyan one
 * is offered Junior/Senior Secondary.
 */
export interface EducationSystem {
  /** Stored on the request. ISO 3166-1 alpha-2, or INT-* for curricula. */
  code: string;
  /** Country name, or the curriculum name for the INT-* entries. */
  name: string;
  /** Groups the picker: East African Community members vs. international. */
  region: 'East Africa' | 'International';
  /** Shorthand for the structure, shown as a hint under the picker. */
  structure: string;
  /** Offered bands, in the order a learner passes through them. */
  levels: readonly SectionOption[];
}

/**
 * East African Community members first (the platform's home market), then the
 * curricula international schools run. Level names use each system's own
 * vocabulary — that's what the school's staff will recognise.
 */
export const EDUCATION_SYSTEMS: readonly EducationSystem[] = [
  {
    code: 'KE',
    name: 'Kenya',
    region: 'East Africa',
    structure: 'CBC 2-6-3-3 — "Secondary" is the legacy 8-4-4 band',
    levels: [
      'Pre-Primary',
      'Primary',
      'Junior Secondary',
      'Senior Secondary',
      'Secondary',
    ],
  },
  {
    code: 'UG',
    name: 'Uganda',
    region: 'East Africa',
    structure: '7-4-2 — P1–P7, then S1–S4 (O-Level) and S5–S6 (A-Level)',
    levels: ['Nursery', 'Primary', 'O-Level', 'A-Level'],
  },
  {
    code: 'TZ',
    name: 'Tanzania',
    region: 'East Africa',
    structure: '2-7-4-2 — Standards 1–7, Forms 1–4, then Forms 5–6',
    levels: ['Pre-Primary', 'Primary', 'O-Level', 'A-Level'],
  },
  {
    code: 'RW',
    name: 'Rwanda',
    region: 'East Africa',
    structure: '3-6-3-3 — P1–P6, then S1–S3 (O-Level) and S4–S6 (A-Level)',
    levels: ['Nursery', 'Primary', 'O-Level', 'A-Level'],
  },
  {
    code: 'BI',
    name: 'Burundi',
    region: 'East Africa',
    structure: '6-4-3 — six primary grades, then two secondary cycles',
    levels: ['Pre-Primary', 'Primary', 'Lower Secondary', 'Upper Secondary'],
  },
  {
    code: 'SS',
    name: 'South Sudan',
    region: 'East Africa',
    structure: '8-4 — eight primary grades, then four secondary',
    levels: ['Pre-Primary', 'Primary', 'Secondary'],
  },
  {
    code: 'SO',
    name: 'Somalia',
    region: 'East Africa',
    structure: '8-4 — grades 1–8, then Form 1–4',
    levels: ['Pre-Primary', 'Primary', 'Secondary'],
  },
  {
    code: 'CD',
    name: 'DR Congo',
    region: 'East Africa',
    structure: '6-6 — six primary years, then two secondary cycles',
    levels: ['Pre-Primary', 'Primary', 'Lower Secondary', 'Upper Secondary'],
  },
  {
    code: 'INT-GB',
    name: 'British / Cambridge',
    region: 'International',
    structure: 'Key Stages through IGCSE, then A-Levels in sixth form',
    levels: [
      'Early Years',
      'Primary',
      'Lower Secondary',
      'Upper Secondary',
      'Sixth Form',
    ],
  },
  {
    code: 'INT-IB',
    name: 'International Baccalaureate',
    region: 'International',
    structure: 'PYP (3–12), MYP (11–16), Diploma (16–19)',
    levels: [
      'Primary Years Programme (PYP)',
      'Middle Years Programme (MYP)',
      'Diploma Programme (DP)',
    ],
  },
  {
    code: 'INT-US',
    name: 'American',
    region: 'International',
    structure: 'K-12 — elementary, middle, and high school',
    levels: ['Kindergarten', 'Elementary', 'Middle School', 'High School'],
  },
];

export const EDUCATION_SYSTEM_CODES = EDUCATION_SYSTEMS.map((s) => s.code);

/** No single system offers more bands than this — the cap on `sections`. */
export const MAX_SECTIONS = Math.max(
  ...EDUCATION_SYSTEMS.map((s) => s.levels.length),
);

/** Look up a system by its stored code; undefined for unknown/absent codes. */
export function findEducationSystem(
  code?: string | null,
): EducationSystem | undefined {
  return EDUCATION_SYSTEMS.find((s) => s.code === code);
}

/**
 * Which of `names` the given system doesn't offer. An unknown or absent code
 * can't be checked against, so nothing is reported — the DTO's membership
 * check against SECTION_OPTIONS still applies.
 */
export function sectionsNotOffered(
  code: string | null | undefined,
  names: string[],
): string[] {
  const system = findEducationSystem(code);
  if (!system) {
    return [];
  }
  const offered = new Set<string>(system.levels);
  return names.filter((name) => !offered.has(name));
}

// Default calendar seeded on approval: a three-term year (Kenya-first, matching
// the default localization). It's a starting point — the school edits terms,
// dates, and adds more years afterwards.
const DEFAULT_TERMS: { name: string; startMonth: number; endMonth: number }[] = [
  { name: 'Term 1', startMonth: 0, endMonth: 3 }, // Jan – Apr
  { name: 'Term 2', startMonth: 4, endMonth: 7 }, // May – Aug
  { name: 'Term 3', startMonth: 8, endMonth: 11 }, // Sep – Dec
];

export interface DefaultAcademicYear {
  name: string;
  startDate: Date;
  endDate: Date;
  isCurrent: boolean;
  terms: { name: string; order: number; startDate: Date; endDate: Date }[];
}

/** Build the current calendar year with its default terms. */
export function buildDefaultAcademicYear(now = new Date()): DefaultAcademicYear {
  const year = now.getUTCFullYear();
  return {
    name: String(year),
    startDate: new Date(Date.UTC(year, 0, 1)),
    endDate: new Date(Date.UTC(year, 11, 31)),
    isCurrent: true,
    terms: DEFAULT_TERMS.map((term, index) => ({
      name: term.name,
      order: index + 1,
      startDate: new Date(Date.UTC(year, term.startMonth, 1)),
      // Day 0 of the next month = last day of endMonth.
      endDate: new Date(Date.UTC(year, term.endMonth + 1, 0)),
    })),
  };
}

/**
 * De-duplicate the chosen section names and order them by their canonical
 * position in SECTION_OPTIONS (earliest stage first), assigning a 0-based
 * `order`.
 * Unknown names sort to the end (they're rejected by the DTO, so this is
 * just defensive).
 */
export function orderedSections(
  names: string[],
): { name: string; order: number }[] {
  const rank = (name: string) => {
    const i = (SECTION_OPTIONS as readonly string[]).indexOf(name);
    return i === -1 ? SECTION_OPTIONS.length : i;
  };
  return [...new Set(names)]
    .sort((a, b) => rank(a) - rank(b))
    .map((name, index) => ({ name, order: index }));
}
