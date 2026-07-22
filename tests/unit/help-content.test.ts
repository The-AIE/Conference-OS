/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { NextRequest } from 'next/server';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GET } from '../../src/app/api/docs/route';
import HelpPage from '../../src/app/help/page';
import HelpGuidePage from '../../src/app/help/[guide]/page';
import { HelpDocument } from '../../src/components/help-document';
import {
  HELP_GUIDES,
  listUnregisteredUserGuideFiles,
  readHelpGuide,
} from '../../src/lib/help-content';
import { extractHelpTableOfContents } from '../../src/lib/contextual-help';

describe('version-matched help corpus', () => {
  it('has a unique, readable Markdown source for every required audience', async () => {
    expect(HELP_GUIDES.map(({ slug }) => slug)).toEqual(
      expect.arrayContaining([
        'organizer',
        'attendee',
        'speaker',
        'sponsor',
        'reviewer',
        'promoter',
        'self-hosting',
      ])
    );
    expect(new Set(HELP_GUIDES.map(({ slug }) => slug)).size).toBe(HELP_GUIDES.length);

    for (const metadata of HELP_GUIDES) {
      const guide = await readHelpGuide(metadata.slug);
      expect(guide?.content).toMatch(/^#\s+\S/m);
      expect(guide?.content.length).toBeGreaterThan(300);
    }
  });

  it('registers every docs/user/*.md file in the central manual index', async () => {
    expect(await listUnregisteredUserGuideFiles()).toEqual([]);
  });

  it('renders an index whose links resolve to every registered guide with a TOC', async () => {
    const result = await HelpPage();
    expect(result.type).toBe('main');

    const indexHtml = renderToStaticMarkup(result);
    expect(indexHtml).toContain('ConferenceOS manual');
    expect(indexHtml).toContain('Manual chapters');
    for (const guide of HELP_GUIDES) {
      expect(indexHtml).toContain(`href="/help/${guide.slug}"`);
      expect(indexHtml).toContain(`id="guide-${guide.slug}"`);
      const source = await readHelpGuide(guide.slug);
      const toc = extractHelpTableOfContents(source?.content ?? '');
      const section = toc.find((entry) => entry.level === 2);
      if (section) {
        expect(indexHtml).toContain(`href="/help/${guide.slug}#${section.id}"`);
      }
      const documentTitle = /^#\s+(.+)$/m.exec(source?.content ?? '')?.[1];
      const guideHtml = renderToStaticMarkup(
        await HelpGuidePage({ params: Promise.resolve({ guide: guide.slug }) })
      );
      expect(guideHtml).toContain('<article');
      expect(guideHtml).toContain('On this page');
      expect(documentTitle).toBeTruthy();
      expect(guideHtml).toContain(documentTitle);
    }
  });

  it('renders supported Markdown without treating source text as HTML', () => {
    const html = renderToStaticMarkup(
      createElement(HelpDocument, {
        content: '# Safe guide\n\nUse **verified** `<script>alert(1)</script>` text.\n\n- One item',
      })
    );
    expect(html).toContain('<h1');
    expect(html).toContain('<strong');
    expect(html).toContain('<ul');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('id="safe-guide"');
  });

  it('serves a public JSON index at /api/docs', async () => {
    const response = await GET(new NextRequest('http://localhost/api/docs'));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.guides).toHaveLength(HELP_GUIDES.length);
    expect(body.guides[0]).not.toHaveProperty('file');
  });

  it('serves one guide and rejects unknown guide names', async () => {
    const response = await GET(new NextRequest('http://localhost/api/docs?guide=attendee'));
    const body = await response.json();
    expect(body.guide.slug).toBe('attendee');
    expect(body.guide.content).toContain('# Attendee guide');

    const missing = await GET(new NextRequest('http://localhost/api/docs?guide=../../secret'));
    expect(missing.status).toBe(404);
  });

  it.each([
    ['event-sponsorship', '/help/organizer#sponsorship', '## Sponsorship'],
    ['public-scholarships', '/help/attendee#scholarships', '## Scholarships'],
    ['public-recap', '/help/attendee#event-recap', '## Event recap'],
    ['attendee-report', '/help/organizer#shared-reports', '## Shared reports'],
    ['reviewer-portal', '/help/reviewer#reviewer-overview', '## Reviewer overview'],
    ['promoter-portal', '/help/promoter#promoter-overview', '## Promoter overview'],
  ])('serves only the allowlisted Markdown section for %s', async (feature, href, heading) => {
    const response = await GET(new NextRequest(`http://localhost/api/docs?feature=${feature}`));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.help.feature).toBe(feature);
    expect(body.help.href).toBe(href);
    expect(body.help.content).toContain(heading);
    expect(body.help.content.match(/^##\s+/gm)).toHaveLength(1);
  });

  it('rejects unknown contextual feature identifiers', async () => {
    const missing = await GET(
      new NextRequest('http://localhost/api/docs?feature=../../organizer')
    );
    expect(missing.status).toBe(404);
  });
});
