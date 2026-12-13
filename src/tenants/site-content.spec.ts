import { BadRequestException } from '@nestjs/common';
import {
  BLOCK_VARIANTS,
  collectImageIds,
  isSiteLinkTarget,
  normaliseAnnouncement,
  normaliseSiteContent,
  SITE_LIMITS,
} from './site-content';

const IMG_A = '0b6f1d2e-3c4a-4b5c-8d9e-0f1a2b3c4d5e';
const IMG_B = '1c7a2e3f-4d5b-4c6d-9e0f-1a2b3c4d5e6f';

/** A site that uses every block type at least once. */
function sample(): any {
  return {
    version: 1,
    theme: { preset: 'heritage', primary: '#1f3a8a', secondary: '#a3e635' },
    showTermDates: true,
    pages: [
      {
        id: 'home',
        slug: '',
        title: 'Home',
        inNav: true,
        blocks: [
          {
            id: 'hero',
            type: 'hero',
            variant: 'image',
            props: {
              title: 'Welcome to Sunrise',
              text: 'A caring school.',
              image: { art: 'campus', imageId: IMG_A, alt: 'The main building' },
              primary: { label: 'Apply', to: 'admissions' },
              secondary: { label: 'Visit us', to: 'https://maps.example.com/sunrise' },
            },
          },
          {
            id: 'welcome',
            type: 'welcome',
            variant: 'portrait',
            props: {
              title: "Head's welcome",
              name: 'Jane Doe',
              role: 'Principal',
              body: ['First paragraph.', 'Second paragraph.'],
              image: { art: 'portrait', alt: '' },
            },
          },
          {
            id: 'features',
            type: 'features',
            variant: 'grid',
            props: {
              title: 'Why choose us',
              intro: 'Three reasons.',
              items: [{ icon: 'book', title: 'Small classes', text: '25 per class' }],
            },
          },
          { id: 'prog', type: 'programmes', variant: 'cards', props: { title: 'Programmes' } },
          { id: 'camp', type: 'campuses', variant: 'cards', props: { title: 'Campuses' } },
          { id: 'ev', type: 'events', variant: 'dates', props: { title: 'Coming up', limit: 4 } },
          { id: 'news', type: 'news', variant: 'cards', props: { title: 'News', limit: 3 } },
          {
            id: 'quotes',
            type: 'testimonials',
            variant: 'quotes',
            props: { title: 'Parents say', items: [{ quote: 'Great.', name: 'A parent', role: 'Parent' }] },
          },
          {
            id: 'stats',
            type: 'stats',
            variant: 'row',
            props: { items: [{ value: '98%', label: 'pass rate' }], note: 'KCSE 2025' },
          },
          {
            id: 'aff',
            type: 'affiliations',
            variant: 'row',
            props: { title: 'Accredited by', items: ['KEPSHA'] },
          },
          {
            id: 'cta',
            type: 'cta',
            variant: 'band',
            hidden: true,
            props: { title: 'Ready?', primary: { label: 'Contact us', to: 'contact' } },
          },
        ],
      },
      {
        id: 'admissions',
        slug: 'admissions',
        title: 'Admissions',
        inNav: true,
        blocks: [
          { id: 'ph', type: 'pageHeader', variant: 'band', props: { title: 'Admissions' } },
          {
            id: 'steps',
            type: 'steps',
            variant: 'numbered',
            props: { title: 'How to apply', items: [{ title: 'Visit', text: 'Book a tour.' }] },
          },
          {
            id: 'fees',
            type: 'fees',
            variant: 'table',
            props: { title: 'Fees', note: 'Per term', rows: [{ label: 'Tuition', amount: 'KES 40,000' }] },
          },
          {
            id: 'faq',
            type: 'faq',
            variant: 'accordion',
            props: { title: 'Questions', items: [{ q: 'Transport?', a: 'Yes.' }] },
          },
        ],
      },
      {
        id: 'about',
        slug: 'about-us',
        title: 'About',
        inNav: false,
        blocks: [
          {
            id: 'text',
            type: 'text',
            variant: 'aside',
            props: { title: 'Our story', body: ['Founded in 1998.'], image: { art: 'library', alt: 'Library' } },
          },
          {
            id: 'team',
            type: 'team',
            variant: 'grid',
            props: {
              title: 'Our team',
              members: [{ name: 'John', role: 'Deputy', image: { art: 'portrait', imageId: IMG_B, alt: 'John' } }],
            },
          },
          {
            id: 'gallery',
            type: 'gallery',
            variant: 'grid',
            props: { title: 'Gallery', images: [{ art: 'field', imageId: IMG_A, alt: 'Sports day' }] },
          },
        ],
      },
      {
        id: 'contact',
        slug: 'contact',
        title: 'Contact',
        inNav: true,
        blocks: [{ id: 'c', type: 'contact', variant: 'split', props: { title: 'Get in touch', form: true } }],
      },
    ],
    news: [
      { id: 'n1', date: '2026-11-30', title: 'Sports day', excerpt: 'We won.', image: { art: 'field', alt: '' } },
    ],
    events: [{ id: 'e1', date: '2027-01-05', title: 'Term opens', detail: 'Boarders report by 4pm' }],
  };
}

function expectInvalid(content: unknown, message: string | RegExp) {
  let error: unknown;
  try {
    normaliseSiteContent(content);
  } catch (e) {
    error = e;
  }
  expect(error).toBeInstanceOf(BadRequestException);
  expect((error as BadRequestException).message).toMatch(message);
}

describe('normaliseSiteContent', () => {
  it('accepts a site using every block type', () => {
    const out = normaliseSiteContent(sample());
    const types = new Set(out.pages.flatMap((p) => p.blocks.map((b) => b.type)));
    expect([...types].sort()).toEqual(Object.keys(BLOCK_VARIANTS).sort());
    expect(out.pages[0].blocks.find((b) => b.id === 'cta')?.hidden).toBe(true);
  });

  it('is idempotent and lossless on valid content', () => {
    const once = normaliseSiteContent(sample());
    expect(once).toEqual(sample());
    expect(normaliseSiteContent(once)).toEqual(once);
  });

  it('returns a fresh object, never the input', () => {
    const input = sample();
    const out = normaliseSiteContent(input);
    expect(out).not.toBe(input);
    expect(out.pages[0]).not.toBe(input.pages[0]);
  });

  it('drops unknown keys at every level', () => {
    const input = sample();
    input.secret = 'x';
    input.theme.css = 'body{}';
    input.pages[0].html = '<script>';
    input.pages[0].blocks[0].onClick = 'alert(1)';
    input.pages[0].blocks[0].props.style = 'color:red';
    input.pages[0].blocks[0].props.image.src = 'https://evil.example/x.png';
    input.pages[0].blocks[0].props.primary.target = '_blank';
    input.news[0].author = 'me';
    const json = JSON.stringify(normaliseSiteContent(input));
    for (const leaked of ['secret', 'css', 'html', 'onClick', 'style', 'evil.example', 'target', 'author']) {
      expect(json).not.toContain(leaked);
    }
  });

  it('trims text, lowercases colours and omits blank optional text', () => {
    const input = sample();
    input.theme.primary = '#1F3A8A';
    input.pages[0].title = '  Home  ';
    input.pages[0].blocks[0].props.text = '   ';
    input.pages[0].blocks[0].props.title = '  Welcome  ';
    const out = normaliseSiteContent(input);
    expect(out.theme.primary).toBe('#1f3a8a');
    expect(out.pages[0].title).toBe('Home');
    const hero = out.pages[0].blocks[0];
    expect(hero.props).not.toHaveProperty('text');
    expect((hero.props as { title: string }).title).toBe('Welcome');
  });

  it('collects every referenced uploaded image once', () => {
    expect(collectImageIds(normaliseSiteContent(sample())).sort()).toEqual([IMG_A, IMG_B].sort());
  });

  describe('rejects', () => {
    it('a bad top level', () => {
      expectInvalid(null, /^content: must be an object/);
      expectInvalid({ ...sample(), version: 2 }, /^version: must be 1/);
      expectInvalid({ ...sample(), showTermDates: 'yes' }, /^showTermDates:/);
      expectInvalid({ ...sample(), pages: [] }, /^pages: must not be empty/);
    });

    it('bad theme values', () => {
      const badHex = sample();
      badHex.theme.primary = 'red';
      expectInvalid(badHex, /^theme\.primary: must be a hex colour/);
      const shortHex = sample();
      shortHex.theme.secondary = '#fff';
      expectInvalid(shortHex, /^theme\.secondary:/);
      const preset = sample();
      preset.theme.preset = 'brutalist';
      expectInvalid(preset, /^theme\.preset: must be one of/);
    });

    it('bad slugs', () => {
      for (const slug of ['About', 'about us', '-about', 'about--us', 'a/b', 'x'.repeat(41)]) {
        const input = sample();
        input.pages[2].slug = slug;
        expectInvalid(input, /^pages\[2\]\.slug:/);
      }
    });

    it('reserved slugs', () => {
      for (const slug of ['api', 'login', 'dashboard', 'assets']) {
        const input = sample();
        input.pages[2].slug = slug;
        expectInvalid(input, /^pages\[2\]\.slug: "\w+" is reserved/);
      }
    });

    it('duplicate slugs, page ids and block ids', () => {
      const slug = sample();
      slug.pages[2].slug = 'admissions';
      expectInvalid(slug, /^pages\[2\]\.slug: duplicate page address/);
      const pageId = sample();
      pageId.pages[2].id = 'home';
      expectInvalid(pageId, /^pages\[2\]\.id: duplicate page id/);
      const blockId = sample();
      blockId.pages[1].blocks[1].id = 'ph';
      expectInvalid(blockId, /^pages\[1\]\.blocks\[1\]\.id: duplicate block id/);
    });

    it('a home page that is not first, or a second home page', () => {
      const notFirst = sample();
      [notFirst.pages[0], notFirst.pages[1]] = [notFirst.pages[1], notFirst.pages[0]];
      expectInvalid(notFirst, /^pages\[0\]\.slug: the first page must be the home page/);
      const twoHomes = sample();
      twoHomes.pages[3].slug = '';
      expectInvalid(twoHomes, /^pages\[3\]\.slug: only the first page can be the home page/);
    });

    it('bad ids', () => {
      const input = sample();
      input.pages[0].blocks[0].id = 'has space';
      expectInvalid(input, /^pages\[0\]\.blocks\[0\]\.id:/);
    });

    it('an unknown block type or a variant the type does not offer', () => {
      const type = sample();
      type.pages[0].blocks[0].type = 'iframe';
      expectInvalid(type, /^pages\[0\]\.blocks\[0\]\.type: must be one of/);
      const variant = sample();
      variant.pages[0].blocks[3].variant = 'grid'; // programmes: cards | list
      expectInvalid(variant, /^pages\[0\]\.blocks\[3\]\.variant: must be one of cards, list/);
    });

    it('text over its limit, naming the path', () => {
      const input = sample();
      input.pages[2].blocks[0].props.title = 'x'.repeat(121);
      expectInvalid(input, 'pages[2].blocks[0].props.title: too long');
      const para = sample();
      para.pages[2].blocks[0].props.body = ['ok', 'x'.repeat(2001)];
      expectInvalid(para, 'pages[2].blocks[0].props.body[1]: too long');
      const stat = sample();
      stat.pages[0].blocks[8].props.items[0].value = '1234567890123';
      expectInvalid(stat, 'pages[0].blocks[8].props.items[0].value: too long');
    });

    it('a missing required title', () => {
      const input = sample();
      input.pages[0].blocks[0].props.title = '   ';
      expectInvalid(input, 'pages[0].blocks[0].props.title: required');
    });

    it('an http:// or other non-https link', () => {
      for (const to of ['http://example.com', 'javascript:alert(1)', 'mailto:a@b.c', `https://e.com/${'x'.repeat(300)}`]) {
        const input = sample();
        input.pages[0].blocks[0].props.primary.to = to;
        expectInvalid(input, /^pages\[0\]\.blocks\[0\]\.props\.primary\.to: links must use https/);
      }
    });

    it('a link to a page that does not exist', () => {
      const input = sample();
      input.pages[0].blocks[10].props.primary.to = 'fees';
      expectInvalid(input, 'pages[0].blocks[10].props.primary.to: no page with the address "fees"');
    });

    it('a bad image', () => {
      const art = sample();
      art.pages[0].blocks[0].props.image.art = 'selfie';
      expectInvalid(art, /props\.image\.art: must be one of/);
      const id = sample();
      id.pages[0].blocks[0].props.image.imageId = '../../tenant-b/logo.png';
      expectInvalid(id, /props\.image\.imageId: must be an uploaded image id/);
    });

    it('lists over their limits', () => {
      const cases: [number, number, string, number][] = [
        [0, 2, 'items', SITE_LIMITS.features],
        [0, 7, 'items', SITE_LIMITS.testimonials],
        [0, 8, 'items', SITE_LIMITS.stats],
        [0, 9, 'items', SITE_LIMITS.affiliations],
        [1, 1, 'items', SITE_LIMITS.steps],
        [1, 2, 'rows', SITE_LIMITS.fees],
        [1, 3, 'items', SITE_LIMITS.faq],
        [2, 1, 'members', SITE_LIMITS.team],
        [2, 2, 'images', SITE_LIMITS.gallery],
        [2, 0, 'body', SITE_LIMITS.paragraphs],
      ];
      for (const [page, blockIndex, key, max] of cases) {
        const input = sample();
        const items = input.pages[page].blocks[blockIndex].props[key];
        input.pages[page].blocks[blockIndex].props[key] = Array.from({ length: max + 1 }, () => items[0]);
        expectInvalid(input, `pages[${page}].blocks[${blockIndex}].props.${key}: too many items (max ${max})`);
      }

      const pages = sample();
      pages.pages = [
        pages.pages[0],
        ...Array.from({ length: SITE_LIMITS.pages }, (_, i) => ({
          id: `p${i}`,
          slug: `p${i}`,
          title: 'Page',
          inNav: false,
          blocks: [],
        })),
      ];
      expectInvalid(pages, `pages: too many items (max ${SITE_LIMITS.pages})`);

      const blocks = sample();
      blocks.pages[3].blocks = Array.from({ length: SITE_LIMITS.blocksPerPage + 1 }, (_, i) => ({
        id: `b${i}`,
        type: 'campuses',
        variant: 'cards',
        props: { title: 'Campuses' },
      }));
      expectInvalid(blocks, `pages[3].blocks: too many items (max ${SITE_LIMITS.blocksPerPage})`);

      const news = sample();
      news.news = Array.from({ length: SITE_LIMITS.news + 1 }, (_, i) => ({ ...news.news[0], id: `n${i}` }));
      expectInvalid(news, `news: too many items (max ${SITE_LIMITS.news})`);
    });

    it('an events/news limit outside 1..12', () => {
      for (const limit of [0, 13, 2.5, '4']) {
        const input = sample();
        input.pages[0].blocks[5].props.limit = limit;
        expectInvalid(input, /^pages\[0\]\.blocks\[5\]\.props\.limit:/);
      }
    });

    it('bad dates', () => {
      for (const date of ['2026-02-30', '2026-13-01', '30/11/2026', '2026-1-5']) {
        const input = sample();
        input.news[0].date = date;
        expectInvalid(input, /^news\[0\]\.date:/);
      }
      const detail = sample();
      detail.events[0].detail = 'x'.repeat(201);
      expectInvalid(detail, 'events[0].detail: too long');
    });

    it('content over 512 KB', () => {
      const input = sample();
      input.padding = 'x'.repeat(512 * 1024);
      expectInvalid(input, /^content: too large/);
    });
  });
});

describe('site link targets (announcement bar)', () => {
  it('accepts home, a slug-shaped address or an https URL', () => {
    for (const ok of ['', 'admissions', 'about-us', 'https://example.com/x']) {
      expect(isSiteLinkTarget(ok)).toBe(true);
    }
    for (const bad of ['http://example.com', 'javascript:alert(1)', 'About Us', '//evil.example']) {
      expect(isSiteLinkTarget(bad)).toBe(false);
    }
  });

  it('reads stored announcements defensively', () => {
    expect(normaliseAnnouncement(null)).toBeNull();
    expect(normaliseAnnouncement({ text: '  ' })).toBeNull();
    expect(
      normaliseAnnouncement({ text: ' Open day ', link: { label: 'Go', to: 'javascript:x' }, extra: 1 }),
    ).toEqual({ text: 'Open day' });
    expect(normaliseAnnouncement({ text: 'Open day', link: { label: 'Book', to: 'admissions' } })).toEqual({
      text: 'Open day',
      link: { label: 'Book', to: 'admissions' },
    });
  });
});
