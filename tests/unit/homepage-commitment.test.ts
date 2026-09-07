/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  parseCommitmentConfig,
  renderCommitment,
  type CommitmentColumn,
  type CommitmentStat,
} from '@/components/homepage/commitment';
import type { HomeRenderContext } from '@/components/homepage-renderers';

const DEFAULT_COPY = {
  eyebrow: 'Our commitment',
  title: 'A region doesn’t get good at AI one company at a time.',
  intro:
    'So we build the room for all three at once — government, education and business, hearing the same talks on the same day.',
  columns: [
    {
      eyebrow: 'Government',
      title: 'The people writing the rules',
      body:
        'Economic development, state and municipal teams. If policy is going to keep up with the technology, the people setting it need to hear the same sessions as the people shipping it — not a summary six months later.',
    },
    {
      eyebrow: 'Education',
      title: 'Faculty on stage, students in the seats',
      body:
        'NC State, Duke, and the community colleges that quietly do most of the region’s retraining. Scholarship seats go to students and career-changers, and faculty belong on the program rather than in the audience.',
    },
    {
      eyebrow: 'Business',
      title: 'Two-person shops and the Fortune 50',
      body:
        'In the same hallway, on purpose. The startup learns what enterprise procurement actually needs, and the enterprise finds out what is possible this quarter instead of next year.',
    },
  ],
  stats: [],
  cta: null,
} satisfies ReturnType<typeof parseCommitmentConfig>;

const unusedContext = {} as HomeRenderContext;

function column(index = 1): CommitmentColumn {
  return {
    eyebrow: `Column ${index}`,
    title: `Value title ${index}`,
    body: `Value body ${index}`,
  };
}

function stat(index = 1): CommitmentStat {
  return {
    value: `${index}00`,
    label: `Verified result ${index}`,
    source: `Published report ${index}`,
  };
}

function markup(config: Record<string, unknown> = {}): string {
  const node = renderCommitment(unusedContext, config);
  return node == null ? '' : renderToStaticMarkup(node);
}

describe('COMMITMENT config parser (#1835)', () => {
  it('renders only the owner-approved nonnumeric defaults from empty config', () => {
    expect(parseCommitmentConfig({})).toEqual(DEFAULT_COPY);

    const html = markup();
    expect(html).toContain(DEFAULT_COPY.eyebrow);
    expect(html).toContain(DEFAULT_COPY.title);
    expect(html).toContain(DEFAULT_COPY.intro);
    for (const item of DEFAULT_COPY.columns) {
      expect(html).toContain(item.eyebrow);
      expect(html).toContain(item.title);
      expect(html).toContain(item.body);
    }
    expect(html).not.toContain('500');
    expect(html).not.toContain('1,000');
    expect(html).not.toContain('/community/partners');
    expect(html).not.toContain('<a ');
  });

  it('accepts trimmed safe overrides and drops unknown keys at every level', () => {
    expect(
      parseCommitmentConfig({
        eyebrow: '  Shared purpose  ',
        title: '  Build it together  ',
        intro: '  One room, three perspectives.  ',
        columns: [
          {
            eyebrow: '  Public service  ',
            title: '  Policy meets practice  ',
            body: '  Teams learn together.  ',
            ignored: 'not returned',
          },
        ],
        stats: [
          {
            value: '  42  ',
            label: '  verified participants  ',
            source: '  Published attendance report  ',
            ignored: 'not returned',
          },
          {
            value: '  Every sector  ',
            label: '  represented in the room  ',
          },
        ],
        cta: {
          label: '  Learn how to participate  ',
          href: '  /participate?from=commitment#details  ',
          ignored: 'not returned',
        },
        ignored: 'not returned',
      }),
    ).toEqual({
      eyebrow: 'Shared purpose',
      title: 'Build it together',
      intro: 'One room, three perspectives.',
      columns: [
        {
          eyebrow: 'Public service',
          title: 'Policy meets practice',
          body: 'Teams learn together.',
        },
      ],
      stats: [
        {
          value: '42',
          label: 'verified participants',
          source: 'Published attendance report',
        },
        {
          value: 'Every sector',
          label: 'represented in the room',
          source: null,
        },
      ],
      cta: {
        label: 'Learn how to participate',
        href: '/participate?from=commitment#details',
      },
    });
  });

  it('drops malformed nested items while preserving valid siblings in order', () => {
    const parsed = parseCommitmentConfig({
      columns: [
        column(1),
        null,
        { eyebrow: 'Missing title', body: 'Body' },
        Object.create({
          eyebrow: 'Inherited',
          title: 'Inherited',
          body: 'Inherited',
        }),
        column(5),
      ],
      stats: [
        stat(1),
        { value: 2, label: 'Wrong value type', source: 'Report' },
        { value: 'Text only', label: '', source: 'Report' },
        stat(4),
      ],
    });

    expect(parsed.columns).toEqual([column(1), column(5)]);
    expect(parsed.stats).toEqual([stat(1), stat(4)]);
  });

  it('accepts six columns and stats, but rejects each whole over-cap field', () => {
    const exact = parseCommitmentConfig({
      columns: Array.from({ length: 6 }, (_, index) => column(index + 1)),
      stats: Array.from({ length: 6 }, (_, index) => stat(index + 1)),
    });
    expect(exact.columns).toHaveLength(6);
    expect(exact.stats).toHaveLength(6);

    const over = parseCommitmentConfig({
      columns: Array.from({ length: 7 }, (_, index) => column(index + 1)),
      stats: Array.from({ length: 7 }, (_, index) => stat(index + 1)),
    });
    expect(over.columns).toEqual(DEFAULT_COPY.columns);
    expect(over.stats).toEqual([]);
  });

  it('requires a nonempty safe visible source for every numeric stat claim', () => {
    const parsed = parseCommitmentConfig({
      stats: [
        { value: '500', label: 'missing source' },
        { value: '42%', label: 'control source', source: 'Report\nInjected' },
        { value: '９９', label: 'Unicode numeric claim' },
        { value: 'Scholarships', label: '27 promised seats' },
        { value: 'Every sector', label: 'nonnumeric claim' },
        { value: '12', label: 'sourced claim', source: 'Annual report' },
      ],
    });

    expect(parsed.stats).toEqual([
      {
        value: 'Every sector',
        label: 'nonnumeric claim',
        source: null,
      },
      { value: '12', label: 'sourced claim', source: 'Annual report' },
    ]);
  });

  it.each([
    '//evil.example/path',
    '///evil.example/path',
    '/\\evil.example/path',
    '\\evil.example/path',
    'https://example.test/participate',
    'javascript:alert(1)',
    'data:text/html,unsafe',
    'mailto:team@example.test',
    '/safe\nunsafe',
    '/safe\u0000unsafe',
    '/safe\u202eunsafe',
    `/${'a'.repeat(2_048)}`,
  ])('rejects unsafe or non-local CTA href %j', (href) => {
    expect(
      parseCommitmentConfig({
        cta: { label: 'Unsafe destination', href },
      }).cta,
    ).toBeNull();
  });

  it('omits incomplete CTA objects and accepts bounded same-site paths only', () => {
    expect(parseCommitmentConfig({ cta: { label: 'Missing href' } }).cta).toBeNull();
    expect(parseCommitmentConfig({ cta: { label: 7, href: '/participate' } }).cta).toBeNull();
    expect(
      parseCommitmentConfig({
        cta: { label: 'Participate', href: '/participate?kind=community#form' },
      }).cta,
    ).toEqual({
      label: 'Participate',
      href: '/participate?kind=community#form',
    });
  });

  it('reads only own data properties and contains hostile reflection', () => {
    const inherited = Object.create({
      eyebrow: 'Inherited eyebrow',
      title: 'Inherited title',
      intro: 'Inherited intro',
      columns: [column(9)],
      stats: [stat(9)],
      cta: { label: 'Inherited CTA', href: '/inherited' },
    });
    expect(parseCommitmentConfig(inherited)).toEqual(DEFAULT_COPY);

    let getterCalls = 0;
    const getterColumn = Object.defineProperty(
      { eyebrow: 'Getter', body: 'Body' },
      'title',
      {
        enumerable: true,
        get() {
          getterCalls += 1;
          throw new Error('private nested getter detail');
        },
      },
    );
    const descriptorHostile = new Proxy(column(2), {
      getOwnPropertyDescriptor() {
        throw new Error('private descriptor trap detail');
      },
    });
    const validColumn = column(3);
    expect(() =>
      parseCommitmentConfig({
        columns: [getterColumn, descriptorHostile, validColumn],
      }),
    ).not.toThrow();
    expect(
      parseCommitmentConfig({
        columns: [getterColumn, descriptorHostile, validColumn],
      }).columns,
    ).toEqual([validColumn]);
    expect(getterCalls).toBe(0);

    const revoked = Proxy.revocable<Record<string, unknown>>({}, {});
    revoked.revoke();
    const hostileConfig = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error('private top-level reflection detail');
        },
      },
    );
    for (const candidate of [revoked.proxy, hostileConfig]) {
      expect(() => parseCommitmentConfig(candidate)).not.toThrow();
      expect(parseCommitmentConfig(candidate)).toEqual(DEFAULT_COPY);
    }
  });

  it('ignores wrong-typed top-level values without suppressing safe siblings', () => {
    const parsed = parseCommitmentConfig({
      eyebrow: 7,
      title: [],
      intro: false,
      columns: 'not-an-array',
      stats: {},
      cta: '/not-an-object',
    });
    expect(parsed).toEqual(DEFAULT_COPY);
    expect(() => parseCommitmentConfig(null)).not.toThrow();
    expect(parseCommitmentConfig(null)).toEqual(DEFAULT_COPY);
  });
});

describe('COMMITMENT semantic SSR renderer (#1835)', () => {
  it('renders complete semantic no-JS content with adjacent visible sources', () => {
    const html = markup({
      eyebrow: 'Shared purpose',
      title: 'Build it together',
      intro: 'Every sector belongs.',
      columns: [column(1), column(2)],
      stats: [
        stat(1),
        {
          value: 'All year',
          label: 'community access',
          source: '<em>Published plan</em>',
        },
      ],
      cta: { label: 'Take part', href: '/participate' },
    });

    const headingId = html.match(/<section aria-labelledby="([^"]+)"/)?.[1];
    expect(headingId).toBeTruthy();
    expect(html).toContain(`<h2 id="${headingId}"`);
    expect(html).toContain('Shared purpose');
    expect(html).toContain('Build it together');
    expect(html).toContain('Every sector belongs.');
    expect(html.match(/<ul/g)).toHaveLength(2);
    expect(html.match(/<li/g)).toHaveLength(4);
    expect(html.indexOf('Column 1')).toBeLessThan(html.indexOf('Column 2'));
    expect(html).toContain('Published report 1');
    expect(html).toContain('&lt;em&gt;Published plan&lt;/em&gt;');
    expect(html).not.toContain('<em>Published plan</em>');
    expect(html).toContain('href="/participate"');
    expect(html).toContain('Take part');
    expect(html).not.toContain('<script');
  });

  it('omits optional stat and CTA regions when absent or wholly invalid', () => {
    const defaultHtml = markup();
    expect(defaultHtml).not.toContain('aria-label="Commitment statistics"');
    expect(defaultHtml).not.toContain('<a ');

    const invalidHtml = markup({
      stats: [{ value: '99', label: 'Unsourced numeric claim' }],
      cta: { label: 'Unsafe', href: '//evil.example' },
    });
    expect(invalidHtml).not.toContain('Unsourced numeric claim');
    expect(invalidHtml).not.toContain('<a ');
  });

  it('gives repeated COMMITMENT rows distinct IDs tied to their own headings', () => {
    const html = renderToStaticMarkup(
      createElement(
        Fragment,
        null,
        renderCommitment(unusedContext, {}),
        renderCommitment(unusedContext, { title: 'A second commitment' }),
      ),
    );
    const headingIds = [...html.matchAll(/<h2 id="([^"]+)"/g)].map(
      (match) => match[1],
    );
    const labelledBy = [...html.matchAll(/aria-labelledby="([^"]+)"/g)].map(
      (match) => match[1],
    );

    expect(headingIds).toHaveLength(2);
    expect(new Set(headingIds).size).toBe(2);
    expect(labelledBy).toEqual(headingIds);
  });

  it('stays config-only, static, source-safe, and within the design contract', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/homepage/commitment.tsx'),
      'utf8',
    );
    const loaderSource = readFileSync(
      join(process.cwd(), 'src/lib/homepage-section-data.ts'),
      'utf8',
    );

    expect(source).toContain('aria-labelledby={headingId}');
    expect(source).toMatch(/<h2\s+id=\{headingId\}/);
    expect(source).toContain('<ul');
    expect(source).toContain('Source:');
    expect(source).toContain('bg-space-900');
    expect(source).toContain('py-24 sm:py-32');
    expect(source).toContain('text-balance');
    expect(source).toContain('text-4xl');
    expect(source).toContain('sm:text-6xl');
    expect(source).toContain('font-medium');
    expect(source).toContain('max-w-prose');
    expect(source).toContain('rounded-[18px]');
    expect(source).toContain('bg-white/[0.04]');
    expect(source).toContain('text-white/60');
    expect(source).toContain('text-white/50');
    expect(source).not.toContain('text-white/45');

    expect(source).not.toMatch(/^['"]use client['"];?/m);
    expect(source).not.toMatch(/framer-motion|\bmotion\.|animate-|transition/);
    expect(source).not.toMatch(/font-(?:bold|semibold)/);
    expect(source).not.toMatch(/\bborder(?:-|\b)/);
    expect(source).not.toMatch(/<style|\sstyle=/);
    expect(source).not.toMatch(/@\/lib\/db|prisma|\bfetch\s*\(/i);
    expect(source).not.toContain('500');
    expect(source).not.toContain('1,000');
    expect(source).not.toContain('/community/partners');
    expect(loaderSource).not.toMatch(/\bCOMMITMENT\s*:/);
  });
});
