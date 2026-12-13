import { BadRequestException } from '@nestjs/common';

/**
 * The block-based school website: a theme plus pages made of typed blocks.
 *
 * Mirrors the frontend's content model exactly
 * (gridlearnia-frontend: src/features/site-builder/model.ts): types, enums,
 * limits, reserved slugs and block variants. Change both together.
 *
 * Content is written by school admins and served to anonymous visitors, so it
 * is parsed through a strict allow-list: every value is checked and copied
 * field by field, unknown keys are dropped, and anything out of shape is
 * refused with a readable path ("pages[2].blocks[0].props.title: too long").
 */

// ── Model ───────────────────────────────────────────────────────────────────

export type PresetId = 'heritage' | 'modern' | 'friendly';
export const PRESET_IDS: readonly PresetId[] = ['heritage', 'modern', 'friendly'];

export interface SiteTheme {
  preset: PresetId;
  primary: string;
  secondary: string;
}

export type ArtKind = 'campus' | 'classroom' | 'field' | 'library' | 'science' | 'portrait' | 'art';
export const ART_KINDS: readonly ArtKind[] = [
  'campus',
  'classroom',
  'field',
  'library',
  'science',
  'portrait',
  'art',
];

export interface SiteImage {
  art: ArtKind;
  /** An image the school uploaded (site_images.id). */
  imageId?: string;
  alt: string;
}

export interface SiteLink {
  label: string;
  /** A page slug ('' for home, 'admissions', …) or an https:// URL. */
  to: string;
}

export type IconName =
  | 'users'
  | 'book'
  | 'flask'
  | 'trophy'
  | 'music'
  | 'bus'
  | 'heart'
  | 'leaf'
  | 'shield'
  | 'globe'
  | 'palette'
  | 'sun';
export const ICON_NAMES: readonly IconName[] = [
  'users',
  'book',
  'flask',
  'trophy',
  'music',
  'bus',
  'heart',
  'leaf',
  'shield',
  'globe',
  'palette',
  'sun',
];

type Def<T extends string, V extends string, P> = {
  id: string;
  type: T;
  variant: V;
  hidden?: boolean;
  props: P;
};

export type HeroBlock = Def<
  'hero',
  'image' | 'split' | 'centered',
  { title: string; text?: string; image: SiteImage; primary?: SiteLink; secondary?: SiteLink }
>;
export type PageHeaderBlock = Def<'pageHeader', 'plain' | 'band', { title: string; text?: string }>;
export type TextBlock = Def<'text', 'single' | 'aside', { title?: string; body: string[]; image?: SiteImage }>;
export type WelcomeBlock = Def<
  'welcome',
  'portrait',
  { title: string; name: string; role: string; body: string[]; image: SiteImage }
>;
export type FeaturesBlock = Def<
  'features',
  'grid' | 'list',
  { title: string; intro?: string; items: { icon: IconName; title: string; text: string }[] }
>;
export type TeamBlock = Def<
  'team',
  'grid' | 'list',
  { title: string; intro?: string; members: { name: string; role: string; image?: SiteImage }[] }
>;
export type ProgrammesBlock = Def<'programmes', 'cards' | 'list', { title: string; intro?: string }>;
export type CampusesBlock = Def<'campuses', 'cards', { title: string }>;
export type EventsBlock = Def<'events', 'list' | 'dates', { title: string; limit: number }>;
export type NewsBlock = Def<'news', 'cards' | 'list', { title: string; limit: number }>;
export type TestimonialsBlock = Def<
  'testimonials',
  'quotes',
  { title: string; items: { quote: string; name: string; role: string }[] }
>;
export type GalleryBlock = Def<'gallery', 'grid' | 'strip', { title: string; images: SiteImage[] }>;
export type StepsBlock = Def<'steps', 'numbered', { title: string; items: { title: string; text: string }[] }>;
export type FeesBlock = Def<
  'fees',
  'table',
  { title: string; note?: string; rows: { label: string; amount: string }[] }
>;
export type FaqBlock = Def<'faq', 'accordion', { title: string; items: { q: string; a: string }[] }>;
export type CtaBlock = Def<'cta', 'band', { title: string; text?: string; primary: SiteLink }>;
export type ContactBlock = Def<'contact', 'split', { title: string; form: boolean }>;
export type StatsBlock = Def<
  'stats',
  'row',
  { title?: string; items: { value: string; label: string }[]; note?: string }
>;
export type AffiliationsBlock = Def<'affiliations', 'row', { title: string; items: string[] }>;

export type Block =
  | HeroBlock
  | PageHeaderBlock
  | TextBlock
  | WelcomeBlock
  | FeaturesBlock
  | TeamBlock
  | ProgrammesBlock
  | CampusesBlock
  | EventsBlock
  | NewsBlock
  | TestimonialsBlock
  | GalleryBlock
  | StepsBlock
  | FeesBlock
  | FaqBlock
  | CtaBlock
  | ContactBlock
  | StatsBlock
  | AffiliationsBlock;

export type BlockType = Block['type'];

export interface SitePage {
  id: string;
  /** '' is the home page. */
  slug: string;
  title: string;
  inNav: boolean;
  blocks: Block[];
}

export interface NewsPost {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  title: string;
  excerpt: string;
  image?: SiteImage;
}

export interface SiteEvent {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  title: string;
  detail?: string;
}

/** What a school stores and publishes (draft and live copies). */
export interface SiteContent {
  version: 1;
  theme: SiteTheme;
  pages: SitePage[];
  news: NewsPost[];
  events: SiteEvent[];
  /** Add term opening and closing days from the academic calendar. */
  showTermDates: boolean;
}

export interface SiteAnnouncement {
  text: string;
  link?: SiteLink;
}

/** Shared limits, mirrored by the frontend editor. */
export const SITE_LIMITS = {
  pages: 12,
  blocksPerPage: 30,
  news: 50,
  events: 50,
  features: 12,
  team: 24,
  testimonials: 6,
  gallery: 24,
  steps: 8,
  fees: 20,
  faq: 20,
  stats: 6,
  affiliations: 12,
  paragraphs: 10,
} as const;

export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'api',
  'sites',
  '_next',
  'static',
  'assets',
  'login',
  'dashboard',
]);
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Each block type and the layouts it offers (the editor's BLOCK_CATALOGUE). */
export const BLOCK_VARIANTS: Record<BlockType, readonly string[]> = {
  hero: ['image', 'split', 'centered'],
  pageHeader: ['plain', 'band'],
  text: ['single', 'aside'],
  welcome: ['portrait'],
  features: ['grid', 'list'],
  team: ['grid', 'list'],
  programmes: ['cards', 'list'],
  campuses: ['cards'],
  events: ['list', 'dates'],
  news: ['cards', 'list'],
  testimonials: ['quotes'],
  gallery: ['grid', 'strip'],
  steps: ['numbered'],
  fees: ['table'],
  faq: ['accordion'],
  cta: ['band'],
  contact: ['split'],
  stats: ['row'],
  affiliations: ['row'],
};
const BLOCK_TYPES = Object.keys(BLOCK_VARIANTS) as BlockType[];

/** Serialized content larger than this is refused outright. */
export const MAX_SITE_CONTENT_BYTES = 512 * 1024;

const ID_PATTERN = /^[A-Za-z0-9_-]{1,40}$/;
const HEX = /^#[0-9a-f]{6}$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_SLUG = 40;
const MAX_URL = 300;

const LEN = {
  title: 120,
  text: 600,
  paragraph: 2000,
  name: 80,
  label: 40,
  pageTitle: 60,
  question: 200,
  answer: 1200,
  feeLabel: 80,
  amount: 40,
  statValue: 12,
  statLabel: 80,
  affiliation: 80,
  alt: 200,
  detail: 200,
  announcement: 160,
} as const;

// ── Primitive parsers ───────────────────────────────────────────────────────

type Obj = Record<string, unknown>;

function fail(path: string, message: string): never {
  throw new BadRequestException(`${path}: ${message}`);
}

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

function obj(v: unknown, path: string): Obj {
  if (!isObj(v)) fail(path, 'must be an object');
  return v;
}

/** A required string, trimmed. `min` 0 allows an empty string. */
function str(v: unknown, path: string, max: number, min = 1): string {
  if (typeof v !== 'string') fail(path, 'must be text');
  const s = v.trim();
  if (s.length < min) fail(path, min === 1 ? 'required' : `must be at least ${min} characters`);
  if (s.length > max) fail(path, 'too long');
  return s;
}

/** An optional string: absent, null or blank → undefined (omitted). */
function optStr(v: unknown, path: string, max: number): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') fail(path, 'must be text');
  const s = v.trim();
  if (s.length === 0) return undefined;
  if (s.length > max) fail(path, 'too long');
  return s;
}

function bool(v: unknown, path: string): boolean {
  if (typeof v !== 'boolean') fail(path, 'must be true or false');
  return v;
}

function int(v: unknown, path: string, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v)) fail(path, 'must be a whole number');
  if (v < min || v > max) fail(path, `must be between ${min} and ${max}`);
  return v;
}

function oneOf<T extends string>(v: unknown, path: string, allowed: readonly T[]): T {
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) {
    fail(path, `must be one of ${allowed.join(', ')}`);
  }
  return v as T;
}

function list(v: unknown, path: string, max: number, min = 0): unknown[] {
  if (!Array.isArray(v)) fail(path, 'must be a list');
  if (v.length < min) fail(path, min === 1 ? 'must not be empty' : `needs at least ${min} items`);
  if (v.length > max) fail(path, `too many items (max ${max})`);
  return v;
}

function id(v: unknown, path: string): string {
  if (typeof v !== 'string' || !ID_PATTERN.test(v)) {
    fail(path, 'must be 1-40 letters, digits, - or _');
  }
  return v;
}

function hex(v: unknown, path: string): string {
  if (typeof v !== 'string' || !HEX.test(v.trim())) fail(path, 'must be a hex colour like #1f3a8a');
  return v.trim().toLowerCase();
}

function date(v: unknown, path: string): string {
  const m = typeof v === 'string' ? DATE.exec(v) : null;
  if (!m) fail(path, 'must be a date (YYYY-MM-DD)');
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const parsed = new Date(Date.UTC(y, mo - 1, d));
  if (parsed.getUTCFullYear() !== y || parsed.getUTCMonth() !== mo - 1 || parsed.getUTCDate() !== d) {
    fail(path, 'is not a real date');
  }
  return m[0];
}

function unique(seen: Set<string>, value: string, path: string, what: string): void {
  if (seen.has(value)) fail(path, `duplicate ${what} "${value}"`);
  seen.add(value);
}

/** True for an absolute https:// URL of at most 300 characters. */
export function isHttpsUrl(value: string): boolean {
  if (value.length > MAX_URL) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !!url.hostname;
  } catch {
    return false;
  }
}

/**
 * A link target outside any particular content: '' (home), something shaped
 * like a page slug, or an https:// URL. Used for the announcement bar, which
 * is saved separately from the pages it may point at.
 */
export function isSiteLinkTarget(value: string): boolean {
  if (value === '') return true;
  if (value.length <= MAX_SLUG && SLUG_PATTERN.test(value)) return true;
  return isHttpsUrl(value);
}

// ── Content parsers ─────────────────────────────────────────────────────────

interface Ctx {
  /** Slugs of the pages in this content: link targets must be one of them. */
  slugs: ReadonlySet<string>;
}

function image(v: unknown, path: string): SiteImage {
  const o = obj(v, path);
  const out: SiteImage = { art: oneOf(o.art, `${path}.art`, ART_KINDS), alt: '' };
  if (o.imageId !== undefined && o.imageId !== null && o.imageId !== '') {
    if (typeof o.imageId !== 'string' || !UUID.test(o.imageId)) {
      fail(`${path}.imageId`, 'must be an uploaded image id');
    }
    out.imageId = o.imageId.toLowerCase();
  }
  out.alt = str(o.alt ?? '', `${path}.alt`, LEN.alt, 0);
  return out;
}

function optImage(v: unknown, path: string): SiteImage | undefined {
  return v === undefined || v === null ? undefined : image(v, path);
}

function link(v: unknown, path: string, ctx: Ctx): SiteLink {
  const o = obj(v, path);
  const label = str(o.label, `${path}.label`, LEN.label);
  if (typeof o.to !== 'string') fail(`${path}.to`, 'must be text');
  const to = o.to.trim();
  if (to !== '' && !ctx.slugs.has(to)) {
    if (/^[a-z]+:/i.test(to)) {
      if (!isHttpsUrl(to)) fail(`${path}.to`, 'links must use https:// (max 300 characters)');
    } else {
      fail(`${path}.to`, `no page with the address "${to}"`);
    }
  }
  return { label, to };
}

function optLink(v: unknown, path: string, ctx: Ctx): SiteLink | undefined {
  return v === undefined || v === null ? undefined : link(v, path, ctx);
}

function paragraphs(v: unknown, path: string): string[] {
  return list(v, path, SITE_LIMITS.paragraphs).map((p, i) => str(p, `${path}[${i}]`, LEN.paragraph));
}

/** Drops undefined values so optional fields are omitted, not stored as null. */
function compact<T extends object>(value: T): T {
  for (const key of Object.keys(value) as (keyof T)[]) {
    if (value[key] === undefined) delete value[key];
  }
  return value;
}

function blockProps(type: BlockType, v: unknown, path: string, ctx: Ctx): Block['props'] {
  const p = obj(v, path);
  const at = (key: string) => `${path}.${key}`;
  const title = () => str(p.title, at('title'), LEN.title);
  const items = (key: string, max: number) => list(p[key], at(key), max);

  switch (type) {
    case 'hero':
      return compact({
        title: title(),
        text: optStr(p.text, at('text'), LEN.text),
        image: image(p.image, at('image')),
        primary: optLink(p.primary, at('primary'), ctx),
        secondary: optLink(p.secondary, at('secondary'), ctx),
      });
    case 'pageHeader':
      return compact({ title: title(), text: optStr(p.text, at('text'), LEN.text) });
    case 'text':
      return compact({
        title: optStr(p.title, at('title'), LEN.title),
        body: paragraphs(p.body, at('body')),
        image: optImage(p.image, at('image')),
      });
    case 'welcome':
      return {
        title: title(),
        name: str(p.name, at('name'), LEN.name, 0),
        role: str(p.role, at('role'), LEN.name, 0),
        body: paragraphs(p.body, at('body')),
        image: image(p.image, at('image')),
      };
    case 'features':
      return compact({
        title: title(),
        intro: optStr(p.intro, at('intro'), LEN.text),
        items: items('items', SITE_LIMITS.features).map((item, i) => {
          const ip = `${at('items')}[${i}]`;
          const o = obj(item, ip);
          return {
            icon: oneOf(o.icon, `${ip}.icon`, ICON_NAMES),
            title: str(o.title, `${ip}.title`, LEN.title),
            text: str(o.text, `${ip}.text`, LEN.text, 0),
          };
        }),
      });
    case 'team':
      return compact({
        title: title(),
        intro: optStr(p.intro, at('intro'), LEN.text),
        members: items('members', SITE_LIMITS.team).map((item, i) => {
          const ip = `${at('members')}[${i}]`;
          const o = obj(item, ip);
          return compact({
            name: str(o.name, `${ip}.name`, LEN.name, 0),
            role: str(o.role, `${ip}.role`, LEN.name, 0),
            image: optImage(o.image, `${ip}.image`),
          });
        }),
      });
    case 'programmes':
      return compact({ title: title(), intro: optStr(p.intro, at('intro'), LEN.text) });
    case 'campuses':
      return { title: title() };
    case 'events':
    case 'news':
      return { title: title(), limit: int(p.limit, at('limit'), 1, 12) };
    case 'testimonials':
      return {
        title: title(),
        items: items('items', SITE_LIMITS.testimonials).map((item, i) => {
          const ip = `${at('items')}[${i}]`;
          const o = obj(item, ip);
          return {
            quote: str(o.quote, `${ip}.quote`, LEN.text, 0),
            name: str(o.name, `${ip}.name`, LEN.name, 0),
            role: str(o.role, `${ip}.role`, LEN.name, 0),
          };
        }),
      };
    case 'gallery':
      return {
        title: title(),
        images: items('images', SITE_LIMITS.gallery).map((img, i) => image(img, `${at('images')}[${i}]`)),
      };
    case 'steps':
      return {
        title: title(),
        items: items('items', SITE_LIMITS.steps).map((item, i) => {
          const ip = `${at('items')}[${i}]`;
          const o = obj(item, ip);
          return {
            title: str(o.title, `${ip}.title`, LEN.title),
            text: str(o.text, `${ip}.text`, LEN.text, 0),
          };
        }),
      };
    case 'fees':
      return compact({
        title: title(),
        note: optStr(p.note, at('note'), LEN.text),
        rows: items('rows', SITE_LIMITS.fees).map((item, i) => {
          const ip = `${at('rows')}[${i}]`;
          const o = obj(item, ip);
          return {
            label: str(o.label, `${ip}.label`, LEN.feeLabel, 0),
            amount: str(o.amount, `${ip}.amount`, LEN.amount, 0),
          };
        }),
      });
    case 'faq':
      return {
        title: title(),
        items: items('items', SITE_LIMITS.faq).map((item, i) => {
          const ip = `${at('items')}[${i}]`;
          const o = obj(item, ip);
          return {
            q: str(o.q, `${ip}.q`, LEN.question, 0),
            a: str(o.a, `${ip}.a`, LEN.answer, 0),
          };
        }),
      };
    case 'cta':
      return compact({
        title: title(),
        text: optStr(p.text, at('text'), LEN.text),
        primary: link(p.primary, at('primary'), ctx),
      });
    case 'contact':
      return { title: title(), form: bool(p.form, at('form')) };
    case 'stats':
      return compact({
        title: optStr(p.title, at('title'), LEN.title),
        items: items('items', SITE_LIMITS.stats).map((item, i) => {
          const ip = `${at('items')}[${i}]`;
          const o = obj(item, ip);
          return {
            value: str(o.value, `${ip}.value`, LEN.statValue, 0),
            label: str(o.label, `${ip}.label`, LEN.statLabel, 0),
          };
        }),
        note: optStr(p.note, at('note'), LEN.text),
      });
    case 'affiliations':
      return {
        title: title(),
        items: items('items', SITE_LIMITS.affiliations).map((item, i) =>
          str(item, `${at('items')}[${i}]`, LEN.affiliation, 0),
        ),
      };
  }
}

function block(v: unknown, path: string, ctx: Ctx, ids: Set<string>): Block {
  const o = obj(v, path);
  const blockId = id(o.id, `${path}.id`);
  unique(ids, blockId, `${path}.id`, 'block id');
  const type = oneOf(o.type, `${path}.type`, BLOCK_TYPES);
  const variant = oneOf(o.variant, `${path}.variant`, BLOCK_VARIANTS[type]);
  const out: Record<string, unknown> = { id: blockId, type, variant };
  if (o.hidden !== undefined) out.hidden = bool(o.hidden, `${path}.hidden`);
  out.props = blockProps(type, o.props, `${path}.props`, ctx);
  return out as unknown as Block;
}

function serializedSize(input: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(input) ?? '', 'utf8');
  } catch {
    fail('content', 'is not valid JSON');
  }
}

/**
 * Parse school site content through the allow-list. Returns a fresh object
 * holding only known fields (strings trimmed, colours lowercased, blank
 * optional text omitted). Throws BadRequestException naming the first
 * offending path. Idempotent: normalising its own output returns an equal
 * value.
 */
export function normaliseSiteContent(input: unknown): SiteContent {
  if (serializedSize(input) > MAX_SITE_CONTENT_BYTES) {
    fail('content', `too large (max ${MAX_SITE_CONTENT_BYTES / 1024} KB)`);
  }
  const root = obj(input, 'content');
  if (root.version !== 1) fail('version', 'must be 1');

  const t = obj(root.theme, 'theme');
  const theme: SiteTheme = {
    preset: oneOf(t.preset, 'theme.preset', PRESET_IDS),
    primary: hex(t.primary, 'theme.primary'),
    secondary: hex(t.secondary, 'theme.secondary'),
  };

  // Pass 1: page identities, so links in any block can point at any page.
  const rawPages = list(root.pages, 'pages', SITE_LIMITS.pages, 1);
  const pageIds = new Set<string>();
  const slugs = new Set<string>();
  const heads = rawPages.map((raw, i) => {
    const path = `pages[${i}]`;
    const o = obj(raw, path);
    const pageId = id(o.id, `${path}.id`);
    unique(pageIds, pageId, `${path}.id`, 'page id');

    if (typeof o.slug !== 'string') fail(`${path}.slug`, 'must be text');
    const slug = o.slug.trim();
    if (i === 0 && slug !== '') fail(`${path}.slug`, 'the first page must be the home page (slug "")');
    if (i > 0) {
      if (slug === '') fail(`${path}.slug`, 'only the first page can be the home page');
      if (slug.length > MAX_SLUG) fail(`${path}.slug`, 'too long');
      if (!SLUG_PATTERN.test(slug)) {
        fail(`${path}.slug`, 'use lowercase letters, digits and single hyphens');
      }
      if (RESERVED_SLUGS.has(slug)) fail(`${path}.slug`, `"${slug}" is reserved`);
    }
    unique(slugs, slug, `${path}.slug`, 'page address');

    return {
      o,
      path,
      head: {
        id: pageId,
        slug,
        title: str(o.title, `${path}.title`, LEN.pageTitle),
        inNav: bool(o.inNav, `${path}.inNav`),
      },
    };
  });

  // Pass 2: blocks.
  const ctx: Ctx = { slugs };
  const pages: SitePage[] = heads.map(({ o, path, head }) => {
    const blockIds = new Set<string>();
    const blocks = list(o.blocks, `${path}.blocks`, SITE_LIMITS.blocksPerPage).map((b, j) =>
      block(b, `${path}.blocks[${j}]`, ctx, blockIds),
    );
    return { ...head, blocks };
  });

  const newsIds = new Set<string>();
  const news: NewsPost[] = list(root.news ?? [], 'news', SITE_LIMITS.news).map((raw, i) => {
    const path = `news[${i}]`;
    const o = obj(raw, path);
    const postId = id(o.id, `${path}.id`);
    unique(newsIds, postId, `${path}.id`, 'news id');
    return compact({
      id: postId,
      date: date(o.date, `${path}.date`),
      title: str(o.title, `${path}.title`, LEN.title),
      excerpt: str(o.excerpt ?? '', `${path}.excerpt`, LEN.text, 0),
      image: optImage(o.image, `${path}.image`),
    });
  });

  const eventIds = new Set<string>();
  const events: SiteEvent[] = list(root.events ?? [], 'events', SITE_LIMITS.events).map((raw, i) => {
    const path = `events[${i}]`;
    const o = obj(raw, path);
    const eventId = id(o.id, `${path}.id`);
    unique(eventIds, eventId, `${path}.id`, 'event id');
    return compact({
      id: eventId,
      date: date(o.date, `${path}.date`),
      title: str(o.title, `${path}.title`, LEN.title),
      detail: optStr(o.detail, `${path}.detail`, LEN.detail),
    });
  });

  return {
    version: 1,
    theme,
    pages,
    news,
    events,
    showTermDates: bool(root.showTermDates, 'showTermDates'),
  };
}

/** Every uploaded image the content refers to, each once. */
export function collectImageIds(content: SiteContent): string[] {
  const ids = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(walk);
    } else if (isObj(value)) {
      // Only SiteImage carries imageId in normalised content.
      if (typeof value.imageId === 'string' && typeof value.art === 'string') ids.add(value.imageId);
      Object.values(value).forEach(walk);
    }
  };
  walk(content);
  return [...ids];
}

/**
 * The announcement bar, read back defensively (like the other JSON columns):
 * anything out of shape reads as no announcement rather than breaking a page.
 */
export function normaliseAnnouncement(value: unknown): SiteAnnouncement | null {
  if (!isObj(value) || typeof value.text !== 'string') return null;
  const text = value.text.trim();
  if (!text || text.length > LEN.announcement) return null;
  const out: SiteAnnouncement = { text };
  const l = value.link;
  if (
    isObj(l) &&
    typeof l.label === 'string' &&
    typeof l.to === 'string' &&
    l.label.trim().length >= 1 &&
    l.label.trim().length <= LEN.label &&
    isSiteLinkTarget(l.to.trim())
  ) {
    out.link = { label: l.label.trim(), to: l.to.trim() };
  }
  return out;
}
