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
  parseManifestoConfig,
  renderManifesto,
} from '@/components/homepage/manifesto';
import type { HomeRenderContext } from '@/components/homepage-renderers';

const DEFAULTS = {
  eyebrow: 'The 2027 theme',
  title: 'Make AI Work for You',
  question:
    'Every talk has to answer one question. What do you do differently on Monday?',
  body: [
    'It is not a tagline, it is a mission. We help people become the one in the room who knows what to do — and we want everyone to leave able to do something they could not do when they walked in.',
    'The future of AI is only bright if the people using it understand it. That means teaching users and leaders to make AI work for them, rather than the other way around. We want the AI future to look more like the Jetsons than the Terminator.',
    'And the question is the acceptance filter, not a slogan: every submission to the call for speakers is judged against it, and a session that only describes what a model can do gets declined — however good the demo is.',
  ],
  figure: null,
} as const;

function markup(config: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    renderManifesto({} as HomeRenderContext, config),
  );
}

describe('parseManifestoConfig', () => {
  it('returns the exact approved copy for empty config', () => {
    expect(parseManifestoConfig({})).toEqual(DEFAULTS);

    const html = markup();
    expect(html).toContain(DEFAULTS.eyebrow);
    expect(html).toContain(DEFAULTS.title);
    expect(html).toContain(DEFAULTS.question);
    for (const paragraph of DEFAULTS.body) {
      expect(html).toContain(paragraph);
    }
  });

  it('replaces every default with valid organizer overrides and ignores unknown keys', () => {
    const parsed = parseManifestoConfig({
      eyebrow: 'Our operating principle',
      title: 'Ship the useful thing',
      question: 'What changes for the attendee?',
      body: ['First override.', 'Second override.'],
      figure: {
        imageUrl: '/images/manifesto-figure.webp',
        alt: 'Attendees solving a problem together',
        ignoredNestedKey: 'ignored',
      },
      ignoredTopLevelKey: 'ignored',
    });

    expect(parsed).toEqual({
      eyebrow: 'Our operating principle',
      title: 'Ship the useful thing',
      question: 'What changes for the attendee?',
      body: ['First override.', 'Second override.'],
      figure: {
        imageUrl: '/images/manifesto-figure.webp',
        alt: 'Attendees solving a problem together',
      },
    });

    const html = markup({ ...parsed });
    expect(html).toContain('Our operating principle');
    expect(html).toContain('Ship the useful thing');
    expect(html).toContain('What changes for the attendee?');
    expect(html).toContain('First override.');
    expect(html).not.toContain(DEFAULTS.title);
  });

  it('never throws for malformed config and ignores invalid or empty overrides', () => {
    const malformed: unknown[] = [
      null,
      undefined,
      true,
      42,
      'manifesto',
      [],
      {
        eyebrow: '',
        title: 7,
        question: '   ',
        body: [],
        figure: 'not-an-object',
      },
      {
        body: ['valid paragraph', ''],
        figure: { imageUrl: '/figure.webp', alt: 23 },
      },
      {
        body: ['one', 'two', 'three', 'four', 'five'],
        figure: { imageUrl: '', alt: 'Empty source' },
      },
    ];

    for (const candidate of malformed) {
      expect(() => parseManifestoConfig(candidate)).not.toThrow();
      expect(parseManifestoConfig(candidate).eyebrow).toBe(DEFAULTS.eyebrow);
    }

    expect(parseManifestoConfig(malformed[6])).toEqual(DEFAULTS);
    expect(parseManifestoConfig(malformed[7])).toEqual(DEFAULTS);
    expect(parseManifestoConfig(malformed[8])).toEqual(DEFAULTS);
  });

  it('fails closed for throwing top-level accessors and Proxies', () => {
    const throwingGetter = Object.defineProperty({}, 'title', {
      enumerable: true,
      get() {
        throw new Error('private top-level getter detail');
      },
    });
    const throwingProxy = new Proxy(
      {},
      {
        get() {
          throw new Error('private proxy detail');
        },
      },
    );

    for (const candidate of [throwingGetter, throwingProxy]) {
      expect(() => parseManifestoConfig(candidate)).not.toThrow();
      const first = parseManifestoConfig(candidate);
      const second = parseManifestoConfig(candidate);
      expect(first).toEqual(DEFAULTS);
      expect(second).toEqual(DEFAULTS);
      expect(first).not.toBe(second);
      expect(first.body).not.toBe(second.body);
    }
  });

  it('fails closed with no figure when a nested figure getter throws', () => {
    const figure = Object.defineProperty({}, 'imageUrl', {
      enumerable: true,
      get() {
        throw new Error('private nested getter detail');
      },
    });
    const config = {
      eyebrow: 'This partial override must not leak',
      figure,
    };

    expect(() => parseManifestoConfig(config)).not.toThrow();
    expect(parseManifestoConfig(config)).toEqual(DEFAULTS);
    expect(markup(config)).not.toContain('<figure');
  });
});

describe('renderManifesto', () => {
  it('omits the entire figure shell when the figure is absent or invalid', () => {
    expect(markup()).not.toContain('<figure');
    expect(
      markup({ figure: { imageUrl: '/figure.webp', alt: '' } }),
    ).not.toContain('<figure');
    expect(markup({ figure: { imageUrl: false, alt: 'Diagram' } })).not.toContain(
      '<figure',
    );
    expect(markup()).toContain(DEFAULTS.title);
  });

  it('renders configured alt text as an escaped image attribute', () => {
    const html = markup({
      figure: {
        imageUrl: '/images/manifesto-figure.webp',
        alt: 'Diagram "><script>alert("x")</script>',
      },
    });

    expect(html).toContain('<figure');
    expect(html).toContain('src="/images/manifesto-figure.webp"');
    expect(html).toContain(
      'alt="Diagram &quot;&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"',
    );
    expect(html).not.toContain('<script>');
  });

  it('labels each repeated section with its own real heading in SSR markup', () => {
    const html = renderToStaticMarkup(
      createElement(
        Fragment,
        null,
        renderManifesto({} as HomeRenderContext, {}),
        renderManifesto({} as HomeRenderContext, { title: 'A second manifesto' }),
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

  it('stays inside the approved static, accessible design-system boundary', () => {
    const source = readFileSync(
      join(process.cwd(), 'src/components/homepage/manifesto.tsx'),
      'utf8',
    );

    expect(source).toContain('aria-labelledby={headingId}');
    expect(source).toMatch(/<h2\s+id=\{headingId\}/);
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
    // 2026-09-10 measured review: white/45 on #0B1426 is 4.42:1, under WCAG
    // 1.4.3's 4.5:1. Secondary body copy uses the white/60 body token.
    expect(source).not.toContain('text-white/45');

    expect(source).not.toMatch(/['"]use client['"]/);
    expect(source).not.toMatch(/framer-motion|\bmotion\b|animate-|transition/);
    expect(source).not.toMatch(/font-(?:bold|semibold)/);
    expect(source).not.toMatch(/\bborder(?:-|\b)/);
    expect(source).not.toMatch(/<style|\bstyle=/);
    expect(source).not.toMatch(/@\/lib\/db|prisma|\bfetch\s*\(/i);
  });
});
