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
    ['/organizer/events', 'organizer-events'],
    ['/organizer/events/new', 'organizer-setup'],
    ['/organizer/events/demo', 'event-workspace'],
    ['/organizer/events/demo/schedule', 'event-schedule'],
    ['/organizer/events/demo/registrations/123', 'event-registrations'],
    ['/organizer/events/demo/messaging', 'event-messaging'],
    ['/organizer/events/demo/virtual', 'event-virtual'],
    ['/organizer/events/demo/sponsorship', 'event-sponsorship'],
    ['/organizer/events/demo/analytics', 'event-workspace'],
    ['/organizer/events/demo/traffic', 'event-analytics'],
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
    ['/events/demo/reviewer-invite/token-1', 'public-reviewer-invitation'],
    ['/events/demo/reviewer', 'public-reviewer-queue'],
    ['/events/demo/review', 'public-event-review'],
    ['/events/demo/speakers', 'public-speakers'],
    ['/events/demo/sponsors/sponsor-1', 'public-sponsors'],
    ['/speaker', 'speaker-portal'],
    ['/sponsor/example', 'sponsor-portal'],
    ['/reviewer', 'reviewer-portal'],
    ['/promoter', 'promoter-portal'],
    ['/profile', 'profile-past-event-records'],
    ['/profile/security', 'profile-past-event-records'],
    ['/reports/report-token', 'attendee-report'],
  ])('maps %s to %s', (pathname, feature) => {
    expect(getContextualHelp(pathname)?.feature).toBe(feature);
  });

  it.each([
    [
      '/organizer/venues',
      'organizer-venues',
      'manage-the-shared-venue-room-and-booth-layout-library',
    ],
    ['/organizer/events/demo/schedule', 'event-schedule', 'build-the-schedule'],
    ['/organizer/events/demo/offsite-events', 'event-offsite', 'manage-offsite-activities'],
    ['/organizer/events/demo/cfp', 'event-cfp', 'configure-and-open-the-cfp'],
    [
      '/organizer/events/demo/cfp/review',
      'event-cfp-review',
      'review-conflicts-of-interest-and-scores',
    ],
    [
      '/organizer/events/demo/reviews',
      'event-session-reviews',
      'moderate-session-reviews-and-extract-pull-quotes',
    ],
    [
      '/organizer/events/demo/pull-quotes',
      'event-pull-quotes',
      'moderate-session-reviews-and-extract-pull-quotes',
    ],
    [
      '/organizer/events/demo/speaker-cards',
      'event-speaker-cards',
      'prepare-speaker-cards-and-published-speaker-information',
    ],
    ['/organizer/events/demo/recap', 'event-recap', 'build-and-publish-the-recap'],
    [
      '/organizer/events/demo/tickets',
      'event-tickets',
      'create-and-verify-ticket-inventory',
    ],
    [
      '/organizer/events/demo/registrations',
      'event-registrations',
      'manage-registrations',
    ],
    [
      '/organizer/events/demo/discount-codes',
      'event-discount-codes',
      'create-and-use-discount-codes',
    ],
    ['/organizer/events/demo/invites', 'event-invites', 'send-and-manage-invitations'],
    ['/organizer/events/demo/segments', 'event-segments', 'build-people-segments'],
    ['/organizer/events/demo/checkin', 'event-checkin', 'operate-check-in'],
    [
      '/organizer/events/demo/attendance',
      'event-attendance',
      'review-attendance-and-export-safely',
    ],
    ['/organizer/events/demo/scholarships', 'event-scholarships', 'run-scholarships'],
    [
      '/organizer/events/demo/volunteers',
      'event-volunteers',
      'run-volunteer-opportunities',
    ],
    ['/organizer/events/demo/media', 'event-media', 'manage-media-and-media-partners'],
    [
      '/organizer/events/demo/media-partners',
      'event-media-partners',
      'manage-media-and-media-partners',
    ],
    ['/organizer/events/demo/crm', 'event-crm', 'find-a-person-or-organization'],
    [
      '/organizer/events/demo/crm/import',
      'event-crm-import',
      'import-crm-prospects-from-csv',
    ],
    [
      '/organizer/events/demo/crm/collisions',
      'event-crm-collisions',
      'review-contact-collisions',
    ],
    [
      '/organizer/events/demo/crm/pipeline',
      'event-crm-pipeline',
      'use-the-sponsorship-pipeline',
    ],
    [
      '/organizer/events/demo/crm/people/contact/contact-1',
      'event-crm-subject',
      'add-notes-tasks-and-tags',
    ],
    [
      '/organizer/events/demo/sponsorship',
      'event-sponsorship',
      'create-and-fulfill-a-sponsorship',
    ],
    [
      '/organizer/events/demo/lead-capture',
      'event-sponsor-leads',
      'track-sponsor-deliverables-and-attendee-leads',
    ],
    [
      '/organizer/events/demo/community-partners',
      'event-community-partners',
      'manage-community-partners-and-vendors',
    ],
    [
      '/organizer/events/demo/vendors',
      'event-vendors',
      'manage-community-partners-and-vendors',
    ],
    [
      '/organizer/events/demo/support',
      'event-support',
      'triage-and-resolve-a-support-case',
    ],
    [
      '/organizer/events/demo/support/settings',
      'event-support-settings',
      'configure-support-queues-and-routing',
    ],
    [
      '/organizer/events/demo/support/cases/case-1',
      'event-support-case',
      'triage-and-resolve-a-support-case',
    ],
    [
      '/organizer/events/demo/revenue',
      'event-finance',
      'read-revenue-and-budget-views',
    ],
    [
      '/organizer/events/demo/expenses',
      'event-finance',
      'read-revenue-and-budget-views',
    ],
    [
      '/organizer/events/demo/messaging',
      'event-messaging',
      'draft-an-email-or-sms-broadcast',
    ],
    [
      '/organizer/events/demo/moderation',
      'event-moderation',
      'moderate-public-content-and-conversations',
    ],
    [
      '/organizer/events/demo/promotions',
      'event-promotions',
      'create-a-promotion-asset-package',
    ],
    [
      '/organizer/events/demo/analytics',
      'event-workspace',
      'run-the-event-overview-and-readiness-checklist',
    ],
    [
      '/organizer/events/demo/traffic',
      'event-analytics',
      'read-analytics-and-traffic',
    ],
    ['/organizer/events/demo/reports', 'event-reports', 'generate-and-export-a-report'],
    [
      '/organizer/events/demo/activity',
      'event-activity',
      'use-the-activity-feed-for-operational-awareness',
    ],
    [
      '/organizer/events/demo/projects',
      'event-projects',
      'manage-event-projects-and-team-assignments',
    ],
    [
      '/organizer/events/demo/navigation',
      'event-navigation',
      'configure-the-public-navigation',
    ],
    [
      '/organizer/events/demo/ce-readiness',
      'event-ce-readiness',
      'operate-continuing-education-readiness',
    ],
    [
      '/organizer/events/demo/settings',
      'event-settings',
      'configure-event-details-and-visibility',
    ],
    [
      '/organizer/events/demo/virtual',
      'event-virtual',
      'run-link-only-virtual-sessions',
    ],
    [
      '/organizer/events/demo/search?q=keynote',
      'event-search',
      'search-within-one-event',
    ],
    [
      '/organizer/search',
      'site-search',
      'search-organizer-records-without-crossing-event-boundaries',
    ],
    [
      '/organizer/reviews',
      'site-reviews',
      'moderate-reviews-across-events',
    ],
    [
      '/organizer/bug-reports',
      'site-bug-reports',
      'triage-submitted-bug-reports',
    ],
    ['/organizer/health', 'site-health', 'monitor-site-health'],
    [
      '/organizer/organization',
      'site-organization',
      'configure-site-identity-and-organization-settings',
    ],
    [
      '/events/demo/reviewer-invite/token-1',
      'public-reviewer-invitation',
      'accept-an-invitation',
    ],
    [
      '/events/demo/reviewer',
      'public-reviewer-queue',
      'reviewer-overview',
    ],
    ['/events/demo/review', 'public-event-review', 'reviews'],
    [
      '/organizer/support/sponsors',
      'site-sponsors-inbox',
      'operate-the-cross-event-sponsors-inbox',
    ],
    [
      '/organizer/legal',
      'site-legal-documents',
      'publish-counsel-approved-legal-documents',
    ],
    [
      '/organizer/admin/karma',
      'site-rewards',
      'manage-karma-activities-and-achievement-badges',
    ],
    [
      '/organizer/admin/badges',
      'site-rewards',
      'manage-karma-activities-and-achievement-badges',
    ],
    [
      '/organizer/admin/hardening',
      'site-hardening',
      'review-site-hardening',
    ],
    [
      '/organizer/admin/integrations',
      'site-integrations',
      'review-site-integration-status',
    ],
    [
      '/organizer/admin/esp',
      'site-esp',
      'connect-an-esp-or-campaign-status-integration',
    ],
    [
      '/organizer/admin/navigation',
      'site-navigation',
      'configure-sitewide-navigation',
    ],
    [
      '/organizer/admin/system',
      'site-system',
      'inspect-system-identity',
    ],
    [
      '/organizer/admin/updates',
      'site-updates',
      'apply-a-controlled-application-update',
    ],
  ])('opens focused help for %s', (pathname, feature, section) => {
    expect(getContextualHelp(pathname)).toMatchObject({ feature, section });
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

  it('opens the past-event records article on /profile and keeps the account alias (#2001)', () => {
    expect(getContextualHelp('/profile')).toMatchObject({
      feature: 'profile-past-event-records',
      guide: 'past-event-records',
      section: 'we-added-you-from-a-past-event-how-to-update-your-details',
    });
    expect(getManualHrefForFeature('profile-past-event-records')).toBe(
      '/help/past-event-records#we-added-you-from-a-past-event-how-to-update-your-details'
    );
    // Profile field "Learn more" links still resolve to the account section.
    expect(getContextualHelpByFeature('attendee-account')).toMatchObject({
      guide: 'attendee',
      section: 'profile-and-account',
    });
  });

  it('opens Users and roles help on /organizer/admin/users ahead of the broader site-admin route', () => {
    expect(getContextualHelp('/organizer/admin/users')).toMatchObject({
      feature: 'site-users-and-roles',
      guide: 'users-and-roles',
      section: 'add-an-organizer',
    });
    expect(getContextualHelp('/organizer/admin/users/')?.feature).toBe('site-users-and-roles');
    expect(getContextualHelp('/organizer/admin/mcp-access')?.feature).toBe('site-mcp-access');
    expect(getContextualHelp('/organizer/admin')?.feature).toBe('site-admin');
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
