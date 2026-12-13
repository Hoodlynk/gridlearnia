/**
 * The sections a school landing page can show, and whether each is on when a
 * school hasn't chosen. Schools differ through these switches, never through
 * per-school code paths. Add a section here, not an `if (subdomain === …)`.
 */
export const SITE_SECTION_KEYS = [
  'about',
  'highlights',
  'programmes',
  'campuses',
  'admissions',
  'contact',
] as const;

export type SiteSectionKey = (typeof SITE_SECTION_KEYS)[number];
export type SiteSections = Record<SiteSectionKey, boolean>;

export const DEFAULT_SITE_SECTIONS: SiteSections = {
  about: true,
  highlights: true,
  programmes: true,
  campuses: true,
  admissions: true,
  contact: true,
};

export const SOCIAL_KEYS = [
  'facebook',
  'instagram',
  'x',
  'youtube',
  'linkedin',
  'tiktok',
] as const;

export type SocialKey = (typeof SOCIAL_KEYS)[number];
export type SiteSocials = Partial<Record<SocialKey, string>>;

export interface SiteHighlight {
  title: string;
  text: string;
}

export const MAX_HIGHLIGHTS = 3;

/** Hero images can be larger than a logo: they fill the top of the page. */
export const MAX_HERO_BYTES = 5 * 1024 * 1024;

export const HEX_COLOUR = /^#[0-9a-f]{6}$/i;

/** Public phone numbers (landing page contact, WhatsApp, enquiry form). */
export const PHONE_PATTERN = /^[+()0-9 -]{7,40}$/;

/** Uploaded site photos share the banner's limit. */
export const MAX_SITE_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * JSON columns are read back defensively: a row written before a field
 * existed, or edited by hand, must not break the public page or leak an
 * unexpected key through it.
 */
export function normaliseSections(value: unknown): SiteSections {
  const stored =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const out = { ...DEFAULT_SITE_SECTIONS };
  for (const key of SITE_SECTION_KEYS) {
    if (typeof stored[key] === 'boolean') out[key] = stored[key] as boolean;
  }
  return out;
}

export function normaliseSocials(value: unknown): SiteSocials {
  const stored =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const out: SiteSocials = {};
  for (const key of SOCIAL_KEYS) {
    const url = stored[key];
    if (typeof url === 'string' && url.startsWith('https://')) out[key] = url;
  }
  return out;
}

export function normaliseHighlights(value: unknown): SiteHighlight[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is SiteHighlight =>
        !!item &&
        typeof item === 'object' &&
        typeof (item as SiteHighlight).title === 'string' &&
        typeof (item as SiteHighlight).text === 'string',
    )
    .slice(0, MAX_HIGHLIGHTS)
    .map(({ title, text }) => ({ title, text }));
}
