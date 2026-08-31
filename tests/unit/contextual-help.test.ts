/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import {
  extractHelpSection,
  extractHelpTableOfContents,
  getContextualHelp,
  getContextualHelpByFeature,
  getManualHrefForFeature,
  helpHeadingId,
} from '../../src/lib/contextual-help';

describe('contextual help registry', () => {
  it.each([
    ['/organizer/events', 'organizer-setup'],
    ['/organizer/events/new', 'organizer-setup'],
    ['/organizer/events/demo', 'event-workspace'],
    ['/organizer/events/demo/schedule', 'event-program'],
    ['/organizer/events/demo/registrations/123', 'event-operations'],
    ['/organizer/events/demo/messaging', 'event-integrations'],
    ['/organizer/events/demo/virtual', 'event-virtual'],
    ['/organizer/events/demo/sponsorship', 'event-sponsorship'],
    ['/organizer/events/demo/traffic', 'event-readiness'],
    ['/organizer/events/demo/activity', 'event-activity'],
    ['/organizer/docs', 'organizer-api'],
    ['/organizer/docs/', 'organizer-api'],
    ['/organizer/admin', 'site-admin'],
    ['/organizer/admin/', 'site-admin'],
    ['/events/demo', 'public-event'],
    ['/events/demo/register/group', 'public-registration'],
    ['/events/demo/schedule/session-1', 'public-program'],
    ['/events/demo/recap', 'public-recap'],
    ['/events/demo/scholarships/apply', 'public-scholarships'],
    ['/events/demo/cfp', 'public-cfp'],
    ['/events/demo/speakers', 'public-speakers'],
    ['/events/demo/sponsors/sponsor-1', 'public-sponsors'],
    ['/speaker', 'speaker-portal'],
    ['/sponsor/example', 'sponsor-portal'],
    ['/reviewer', 'reviewer-portal'],
    ['/promoter', 'promoter-portal'],
    ['/profile', 'attendee-account'],
    ['/reports/report-token', 'attendee-report'],
  ])('maps %s to %s', (pathname, feature) => {
    expect(getContextualHelp(pathname)?.feature).toBe(feature);
  });

  it('maps the real organizer docs route to agent/API help, not the dead api-docs path', () => {
    expect(getContextualHelp('/organizer/docs')).toMatchObject({
      feature: 'organizer-api',
      guide: 'using-agents',
      section: 'scope-give-the-agent-the-least-it-needs',
    });
    // Dead / invented paths must not gain the dedicated organizer-api entry.
    expect(getContextualHelp('/organizer/api-docs')?.feature).not.toBe('organizer-api');
    expect(getContextualHelp('/organizer/api-docs-invented')?.feature).not.toBe('organizer-api');
  });

  it('points the organizer API Docs nav item at the implemented /organizer/docs route', async () => {
    // Sitewide nav items live in admin-site-nav (#274); chrome renders them from there.
    const navSource = await readFile('src/lib/admin-site-nav.ts', 'utf8');
    expect(navSource).toContain("href: '/organizer/docs'");
    expect(navSource).toContain("label: 'API Docs'");
    expect(navSource).not.toContain("href: '/organizer/api-docs'");
    const layoutSource = await readFile('src/app/(admin)/admin-layout-client.tsx', 'utf8');
    expect(layoutSource).toContain('SITE_ADMIN_NAV');
  });

  it.each([
    '/',
    '/help',
    '/help/attendee',
    '/setup',
    '/setup-required',
    '/sign-in',
  ])('omits help on non-operational route %s', (pathname) => {
    expect(getContextualHelp(pathname)).toBeNull();
  });

  it('keeps reviewer and promoter help limited to their exact role homes', () => {
    expect(getContextualHelp('/reviewer/assignments')).toBeNull();
    expect(getContextualHelp('/promoter/reports')).toBeNull();
  });

  it('normalizes query strings, fragments, and trailing slashes', () => {
    expect(getContextualHelp('/events/demo/schedule/?day=2#morning')?.feature).toBe(
      'public-program'
    );
  });

  it('allows only registered feature identifiers', () => {
    expect(getContextualHelpByFeature('event-program')?.guide).toBe(
      'program-operations'
    );
    expect(getContextualHelpByFeature('../../organizer')).toBeNull();
    expect(getContextualHelpByFeature('unknown')).toBeNull();
  });

  it('uses dedicated sections for distinct public workflows', () => {
    expect(getContextualHelp('/events/demo/scholarships')?.section).toBe('scholarships');
    expect(getContextualHelp('/events/demo/recap')?.section).toBe('event-recap');
    expect(getContextualHelp('/reports/report-token')).toMatchObject({
      guide: 'outreach-reporting',
      section: 'share-a-tokenized-report-safely',
    });
  });

  it('keeps required field help programmatically associated with their fields', async () => {
    const [ticketManager, ticketSettings, cfpReview] = await Promise.all([
      readFile(
        'src/app/(admin)/organizer/events/[slug]/tickets/ticket-types-manager.tsx',
        'utf8'
      ),
      readFile(
        'src/app/(admin)/organizer/events/[slug]/settings/sections/tickets.tsx',
        'utf8'
      ),
      readFile(
        'src/app/(admin)/organizer/events/[slug]/cfp/review/review-content.tsx',
        'utf8'
      ),
    ]);

    // Ticket manager + settings: field-level FieldHelp only (#723).
    expect(ticketManager).toContain("fieldHelpDescribedById('tickets.saleStartsAt')");
    expect(ticketManager).toContain("fieldHelpDescribedById('tickets.saleEndsAt')");
    expect(ticketManager).toContain('fieldKey="tickets.tierGroup"');
    expect(ticketManager).toContain('fieldKey="tickets.roleKind"');
    expect(ticketManager).not.toContain('ticket-sale-window-help');
    expect(ticketManager).not.toContain('ticket-tier-help');
    expect(ticketManager).not.toContain('ticket-role-help');

    expect(ticketSettings).toContain("fieldHelpDescribedById('tickets.saleStartsAt')");
    expect(ticketSettings).toContain("fieldHelpDescribedById('tickets.saleEndsAt')");
    expect(ticketSettings).toContain('fieldKey="tickets.saleStartsAt"');
    expect(ticketSettings).toContain('fieldKey="tickets.saleEndsAt"');
    expect(ticketSettings).not.toContain('new-ticket-sale-window-help');
    for (const field of ['starts', 'ends']) {
      expect(ticketSettings).toContain(`htmlFor="new-ticket-sale-${field}-at"`);
      expect(ticketSettings).toContain(`id="new-ticket-sale-${field}-at"`);
    }

    for (const field of ['relevance', 'clarity', 'speaker-credibility', 'overall']) {
      expect(cfpReview).toContain(`htmlFor="score-${field}"`);
      expect(cfpReview).toContain(`aria-describedby="score-${field}-help"`);
      expect(cfpReview).toContain(`id="score-${field}-help"`);
    }
  });
});

describe('contextual help sections', () => {
  const markdown = [
    '# Guide',
    '',
    'Introduction.',
    '',
    '## Start an event',
    '',
    'First paragraph.',
    '',
    '### Detail',
    '',
    'Nested detail.',
    '',
    '## Before publishing',
    '',
    'Final paragraph.',
  ].join('\n');

  it('creates stable, URL-safe heading identifiers', () => {
    expect(helpHeadingId('Scope — give the agent the least it needs')).toBe(
      'scope-give-the-agent-the-least-it-needs'
    );
    expect(helpHeadingId('Using **AI** and `APIs`')).toBe('using-ai-and-apis');
  });

  it('builds a table of contents matching heading anchors', () => {
    expect(extractHelpTableOfContents(markdown)).toEqual([
      { level: 1, title: 'Guide', id: 'guide' },
      { level: 2, title: 'Start an event', id: 'start-an-event' },
      { level: 3, title: 'Detail', id: 'detail' },
      { level: 2, title: 'Before publishing', id: 'before-publishing' },
    ]);
  });

  it('resolves feature ids to central manual deep-links', () => {
    expect(getManualHrefForFeature('event-settings')).toBe(
      '/help/event-setup#configure-event-details-and-visibility'
    );
    expect(getManualHrefForFeature('public-registration')).toBe(
      '/help/attendee#register'
    );
    expect(getManualHrefForFeature('not-a-feature')).toBeNull();
  });

  it('extracts one exact section including nested headings', () => {
    expect(extractHelpSection(markdown, 'start-an-event')).toBe(
      ['## Start an event', '', 'First paragraph.', '', '### Detail', '', 'Nested detail.'].join(
        '\n'
      )
    );
  });

  it('does not fall back to a similarly named or unknown section', () => {
    expect(extractHelpSection(markdown, 'start')).toBeNull();
    expect(extractHelpSection(markdown, '../../secret')).toBeNull();
  });
});
