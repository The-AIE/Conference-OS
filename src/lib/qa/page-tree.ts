/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Hierarchical page registry for QA walkthrough mode (#1059).
 *
 * Code-only catalog — new surfaces can be added here without a redesign or
 * schema migration. Paths may include `:param` placeholders; matching is
 * done by `matchPageKey` / `findPageByPathname`.
 *
 * Expanded from a 39-leaf skeleton to the full route inventory for #1302 by
 * merging three independent lane inventories (public/attendee, organizer
 * workspace, site-admin/cross-cutting/flags). Merge notes:
 *
 * - Every leaf `key` that existed before this expansion was preserved even
 *   when a lane found the same route under a different key or in a
 *   different group, so existing localStorage QA progress and
 *   BugReport `pageContext.qaPageKey` references keep resolving.
 * - Accidental cross-lane overlaps (same route surfaced by two lanes) were
 *   collapsed to one leaf: bug-reports triage (`/organizer/bug-reports`,
 *   kept as `organizer.bug-reports`), the `/events/:eventSlug/sessions`
 *   legacy redirect (kept as `schedule.sessions-legacy`, absorbing lane C's
 *   duplicate `cross-cutting.legacy.redirect-sessions`), and `/demo-preview`
 *   (kept once, under Cross-cutting, alongside its two sibling demo-mode
 *   discovery flows rather than duplicated under Public site).
 * - `flagKey` is attached directly to the single canonical leaf for a
 *   flag-gated route (per lane A's own convention) rather than duplicated
 *   as separate on/off leaf pairs — lane C's dedicated on/off pairs for
 *   `attendee_directory` and `virtual_link_only` were folded into the
 *   canonical leaves' `flagKey` instead of kept as a parallel group, to
 *   avoid the QA panel listing the same URL 2-3x under different keys.
 * - Per lane C, only `attendee_directory` and `virtual_link_only` actually
 *   gate UI today; the other 14 registered flags in
 *   `src/lib/event-features.ts` are untraced and intentionally have no
 *   `flagKey` leaves here (see lane C notes for the full untraced list).
 */

export type QaPageStatus =
  | 'not_started'
  | 'in_progress'
  | 'reviewed'
  | 'blocked';

const QA_PAGE_STATUSES: readonly QaPageStatus[] = [
  'not_started',
  'in_progress',
  'reviewed',
  'blocked',
] as const;

export function isQaPageStatus(value: unknown): value is QaPageStatus {
  return (
    typeof value === 'string' &&
    (QA_PAGE_STATUSES as readonly string[]).includes(value)
  );
}

export type QaPageLeaf = {
  key: string;
  label: string;
  /** Route pattern; `:param` segments match any single path segment. */
  path: string;
  /**
   * Feature flag key (from `src/lib/event-features.ts` / virtual-link-only)
   * that this route's behavior depends on. Only set where a lane confirmed
   * the flag actually gates UI — most registered flags are untraced.
   */
  flagKey?: string;
  /** Explicit on/off cases to exercise on this canonical flag-gated route. */
  flagScenarios?: readonly QaFlagScenario[];
};

export type QaFlagScenario = {
  key: string;
  label: string;
  flagKey: string;
  expectedEnabled: boolean;
};

export type QaPageGroup = {
  key: string;
  label: string;
  children: QaPageLeaf[];
};

/** Top-level walkthrough hierarchy (public → organizer → admin). */
export const QA_PAGE_TREE: readonly QaPageGroup[] = [
  {
    key: 'public',
    label: 'Public site',
    children: [
      { key: 'public.home', label: 'Homepage / events listing', path: '/' },
      { key: 'public.events-index', label: 'Events index (redirects to /)', path: '/events' },
      { key: 'public.speakers', label: 'Speaker directory (site-wide)', path: '/speakers' },
      { key: 'public.news', label: 'News index', path: '/news' },
      { key: 'public.news.article', label: 'News article', path: '/news/:slug' },
      { key: 'public.search', label: 'Site search', path: '/search' },
      { key: 'public.status', label: 'Status', path: '/status' },
      { key: 'public.help', label: 'Help hub / manual', path: '/help' },
      { key: 'public.help.organizer', label: 'Help — Organizer guide', path: '/help/organizer' },
      { key: 'public.help.attendee', label: 'Help — Attendee guide', path: '/help/attendee' },
      { key: 'public.help.speaker', label: 'Help — Speaker guide', path: '/help/speaker' },
      { key: 'public.help.sponsor', label: 'Help — Sponsor guide', path: '/help/sponsor' },
      { key: 'public.help.reviewer', label: 'Help — Reviewer guide', path: '/help/reviewer' },
      { key: 'public.help.promoter', label: 'Help — Promoter guide', path: '/help/promoter' },
      { key: 'public.help.self-hosting', label: 'Help — Self-hosting guide', path: '/help/self-hosting' },
      { key: 'public.help.using-agents', label: 'Help — Using AI agents', path: '/help/using-agents' },
      { key: 'public.about', label: 'About', path: '/about' },
      { key: 'public.terms', label: 'Terms of service', path: '/terms' },
      { key: 'public.privacy', label: 'Privacy policy', path: '/privacy' },
      { key: 'public.cookies', label: 'Cookie policy', path: '/cookies' },
      { key: 'public.refunds', label: 'Refunds', path: '/refunds' },
      { key: 'public.code-of-conduct', label: 'Code of conduct', path: '/code-of-conduct' },
      { key: 'public.accessibility', label: 'Accessibility', path: '/accessibility' },
      { key: 'public.unauthorized', label: 'Unauthorized (fail-closed)', path: '/unauthorized' },
      { key: 'public.setup-required', label: 'Setup required (fail-closed)', path: '/setup-required' },
      { key: 'public.auth-retry', label: 'Auth retry (fail-closed)', path: '/auth-retry' },
      { key: 'public.setup', label: 'First-run setup', path: '/setup' },
      { key: 'public.sitemap', label: 'Sitemap', path: '/sitemap.xml' },
      { key: 'public.robots', label: 'Robots', path: '/robots.txt' },
    ],
  },
  {
    key: 'auth',
    label: 'Auth',
    children: [
      { key: 'auth.sign-in', label: 'Sign in', path: '/sign-in' },
      { key: 'auth.sign-up', label: 'Sign up', path: '/sign-up' },
    ],
  },
  {
    key: 'portals',
    label: 'Role portals',
    children: [
      { key: 'portals.dashboard', label: 'Post-login dashboard (role fan-out)', path: '/dashboard' },
      { key: 'portals.profile', label: 'User profile', path: '/profile' },
      { key: 'portals.speaker', label: 'Speaker portal', path: '/speaker' },
      { key: 'portals.reviewer', label: 'Reviewer portal', path: '/reviewer' },
      { key: 'portals.promoter', label: 'Promoter portal', path: '/promoter' },
      { key: 'portals.sponsor', label: 'Sponsor portal', path: '/sponsor' },
      { key: 'portals.sponsor.event', label: 'Sponsor portal — event', path: '/sponsor/:eventSponsorId' },
      { key: 'portals.preferences', label: 'Communication preferences', path: '/preferences' },
      { key: 'portals.checkin', label: 'Check-in kiosk picker', path: '/checkin' },
      { key: 'portals.checkin.event', label: 'Check-in kiosk (event)', path: '/checkin/:eventSlug' },
      { key: 'portals.reports', label: 'Shared promoter report', path: '/reports/:token' },
    ],
  },
  {
    key: 'events',
    label: 'Event public pages',
    children: [
      { key: 'events.landing', label: 'Event landing', path: '/events/:eventSlug' },
      { key: 'events.section.hero', label: 'Landing section — Hero', path: '/events/:eventSlug#event-hero-heading' },
      { key: 'events.section.about', label: 'Landing section — About', path: '/events/:eventSlug#about-heading' },
      { key: 'events.section.schedule', label: 'Landing section — Schedule / featured sessions', path: '/events/:eventSlug#featured-sessions-heading' },
      { key: 'events.section.speakers', label: 'Landing section — Featured speakers', path: '/events/:eventSlug#featured-speakers-heading' },
      { key: 'events.section.sponsors', label: 'Landing section — Sponsors', path: '/events/:eventSlug#sponsors-heading' },
      { key: 'events.section.tickets', label: 'Landing section — Tickets / registration', path: '/events/:eventSlug#tickets-heading' },
      { key: 'events.section.cfp', label: 'Landing section — CFP', path: '/events/:eventSlug#cfp-heading' },
      { key: 'events.section.scholarships', label: 'Landing section — Scholarships', path: '/events/:eventSlug#scholarships-heading' },
      { key: 'events.section.tracks', label: 'Landing section — Tracks', path: '/events/:eventSlug#tracks-heading' },
      { key: 'events.section.sizzle', label: 'Landing section — Sizzle reel', path: '/events/:eventSlug#sizzle-reel-heading' },
      { key: 'events.section.keynotes', label: 'Landing section — Featured keynotes', path: '/events/:eventSlug#keynotes-heading' },
      { key: 'events.section.reviews', label: 'Landing section — Reviews / testimonials', path: '/events/:eventSlug#testimonial-scroller-heading' },
      { key: 'events.section.recap', label: 'Landing section — Recap CTA', path: '/events/:eventSlug#recap-heading' },
      { key: 'events.access', label: 'Password / access gate', path: '/events/:eventSlug/access' },
      { key: 'events.faq', label: 'FAQ', path: '/events/:eventSlug/faq' },
      { key: 'events.venue', label: 'Venue', path: '/events/:eventSlug/venue' },
      { key: 'events.policies', label: 'Policies index', path: '/events/:eventSlug/policies' },
      { key: 'events.policies.detail', label: 'Policy detail', path: '/events/:eventSlug/policies/:policyKey' },
      { key: 'events.privacy', label: 'Event privacy controls', path: '/events/:eventSlug/privacy' },
      { key: 'events.save-the-date', label: 'Save the date', path: '/events/:eventSlug/save-the-date' },
      { key: 'events.convince', label: 'Convince your boss', path: '/events/:eventSlug/convince-your-boss' },
      { key: 'events.partners', label: 'Partners / community partners', path: '/events/:eventSlug/partners' },
      { key: 'events.offsite', label: 'Offsite events index', path: '/events/:eventSlug/offsite' },
      { key: 'events.offsite.detail', label: 'Offsite event detail', path: '/events/:eventSlug/offsite/:offsiteId' },
      { key: 'events.recap', label: 'Event recap', path: '/events/:eventSlug/recap' },
      { key: 'events.review', label: 'Conference review form', path: '/events/:eventSlug/review' },
    ],
  },
  {
    key: 'schedule',
    label: 'Schedule & sessions',
    children: [
      { key: 'events.schedule', label: 'Schedule (table + grid + mobile views)', path: '/events/:eventSlug/schedule' },
      { key: 'events.session', label: 'Session detail', path: '/events/:eventSlug/schedule/:sessionId' },
      { key: 'schedule.sessions-legacy', label: 'Sessions list (redirects to schedule, #719)', path: '/events/:eventSlug/sessions' },
      { key: 'events.tracks', label: 'Tracks index', path: '/events/:eventSlug/tracks' },
      { key: 'events.track', label: 'Track detail', path: '/events/:eventSlug/tracks/:trackId' },
      {
        key: 'schedule.virtual',
        label: 'Virtual session',
        path: '/events/:eventSlug/virtual/:sessionId',
        // Inverted default ON — controls link-only vs legacy in-app player, not route visibility.
        flagKey: 'virtual_link_only',
        flagScenarios: [
          {
            key: 'flags.virtual-link-only.public-on',
            label: 'Flag on (default): public virtual session link-only CTA',
            flagKey: 'virtual_link_only',
            expectedEnabled: true,
          },
          {
            key: 'flags.virtual-link-only.public-off',
            label: 'Flag off (explicit false): public virtual session legacy in-app surface',
            flagKey: 'virtual_link_only',
            expectedEnabled: false,
          },
        ],
      },
    ],
  },
  {
    key: 'program',
    label: 'Speakers & CFP',
    children: [
      { key: 'events.speakers', label: 'Event speakers', path: '/events/:eventSlug/speakers' },
      { key: 'events.speaker', label: 'Speaker detail', path: '/events/:eventSlug/speakers/:speakerId' },
      { key: 'program.speaker.share', label: 'Speaker share kit', path: '/events/:eventSlug/speakers/:speakerId/share' },
      { key: 'program.speakers.directory-legacy', label: 'Event speaker directory (redirects to /speakers)', path: '/events/:eventSlug/speakers/directory' },
      { key: 'events.cfp', label: 'CFP submission', path: '/events/:eventSlug/cfp' },
      { key: 'program.speak', label: 'Call for speakers / interest', path: '/events/:eventSlug/speak' },
      { key: 'program.reviewer', label: 'Event reviewer queue', path: '/events/:eventSlug/reviewer' },
      { key: 'program.reviewer-invite', label: 'Reviewer invite accept', path: '/events/:eventSlug/reviewer-invite/:token' },
    ],
  },
  {
    key: 'registration',
    label: 'Registration & checkout',
    children: [
      { key: 'events.register', label: 'Register / checkout', path: '/events/:eventSlug/register' },
      { key: 'registration.group', label: 'Group registration', path: '/events/:eventSlug/register/group' },
      { key: 'registration.group.claim', label: 'Group seat claim entry', path: '/events/:eventSlug/register/group/claim' },
      { key: 'registration.group.claim.token', label: 'Group seat claim', path: '/events/:eventSlug/register/group/claim/:claimToken' },
      { key: 'registration.transfer', label: 'Transfer ticket entry', path: '/events/:eventSlug/register/transfer' },
      { key: 'registration.transfer.token', label: 'Transfer ticket', path: '/events/:eventSlug/register/transfer/:token' },
      { key: 'registration.confirmation', label: 'Registration confirmation', path: '/events/:eventSlug/confirmation' },
      { key: 'registration.verify', label: 'Registration verify', path: '/events/:eventSlug/verify' },
      { key: 'registration.verify.email', label: 'Email verification', path: '/events/:eventSlug/verify/email' },
      { key: 'registration.invoice-pdf', label: 'Invoice PDF', path: '/api/invoices/:token/pdf' },
      { key: 'registration.invite', label: 'Invite claim', path: '/events/:eventSlug/invite/:claimToken' },
    ],
  },
  {
    key: 'scholarships',
    label: 'Scholarships & volunteers',
    children: [
      { key: 'events.scholarships', label: 'Scholarships', path: '/events/:eventSlug/scholarships' },
      { key: 'scholarships.apply', label: 'Scholarship apply', path: '/events/:eventSlug/scholarships/apply' },
      { key: 'scholarships.confirm', label: 'Scholarship confirmation', path: '/events/:eventSlug/scholarships/confirm' },
      { key: 'events.volunteers', label: 'Volunteers signup', path: '/events/:eventSlug/volunteers' },
    ],
  },
  {
    key: 'sponsors',
    label: 'Sponsors',
    children: [
      { key: 'events.sponsors', label: 'Sponsors list', path: '/events/:eventSlug/sponsors' },
      { key: 'sponsors.detail', label: 'Sponsor detail', path: '/events/:eventSlug/sponsors/:eventSponsorId' },
      { key: 'events.prospectus', label: 'Sponsor prospectus', path: '/events/:eventSlug/sponsors/prospectus' },
      { key: 'sponsors.prospectus-pdf', label: 'Sponsor prospectus PDF', path: '/events/:eventSlug/sponsors/prospectus/pdf' },
      { key: 'sponsors.claim', label: 'Sponsor claim entry', path: '/events/:eventSlug/sponsor-claim' },
      { key: 'sponsors.claim.token', label: 'Sponsor claim', path: '/events/:eventSlug/sponsor-claim/:claimToken' },
    ],
  },
  {
    key: 'media',
    label: 'Media & press',
    children: [
      { key: 'media.apply', label: 'Media accreditation apply', path: '/events/:eventSlug/media/apply' },
      { key: 'media.confirm', label: 'Media accreditation confirm', path: '/events/:eventSlug/media/confirm' },
      { key: 'media.resources', label: 'Media resources press kit', path: '/events/:eventSlug/media/resources/:accessToken' },
      { key: 'media.partners.apply', label: 'Media partner apply', path: '/events/:eventSlug/media-partners/apply' },
      { key: 'media.partners.confirm', label: 'Media partner confirm', path: '/events/:eventSlug/media-partners/confirm' },
    ],
  },
  {
    key: 'attendee',
    label: 'Attendee "me" surfaces',
    children: [
      { key: 'events.me', label: 'Attendee hub', path: '/events/:eventSlug/me' },
      { key: 'attendee.agenda', label: 'My agenda', path: '/events/:eventSlug/me/agenda' },
      { key: 'attendee.messages', label: 'Messages inbox', path: '/events/:eventSlug/me/messages' },
      { key: 'attendee.messages.thread', label: 'Message thread', path: '/events/:eventSlug/me/messages/:peerRegistrationId' },
      {
        key: 'attendee.directory-settings',
        label: 'My directory settings',
        path: '/events/:eventSlug/me/directory',
        flagKey: 'attendee_directory',
        flagScenarios: [
          {
            key: 'flags.attendee-directory.me-on',
            label: 'Flag on: attendee me/directory settings',
            flagKey: 'attendee_directory',
            expectedEnabled: true,
          },
          {
            key: 'flags.attendee-directory.me-off',
            label: 'Flag off: me/directory gated cleanly (404 / no teaser)',
            flagKey: 'attendee_directory',
            expectedEnabled: false,
          },
        ],
      },
      {
        key: 'events.directory',
        label: 'Public attendee directory',
        path: '/events/:eventSlug/directory',
        flagKey: 'attendee_directory',
        flagScenarios: [
          {
            key: 'flags.attendee-directory.public-on',
            label: 'Flag on: public attendee directory browse',
            flagKey: 'attendee_directory',
            expectedEnabled: true,
          },
          {
            key: 'flags.attendee-directory.public-off',
            label: 'Flag off: public attendee directory 404s cleanly',
            flagKey: 'attendee_directory',
            expectedEnabled: false,
          },
        ],
      },
      {
        key: 'attendee.connect',
        label: 'Directory connect / QR',
        path: '/events/:eventSlug/connect/:token',
        flagKey: 'attendee_directory',
        flagScenarios: [
          {
            key: 'flags.attendee-directory.connect-on',
            label: 'Flag on: directory connect token page',
            flagKey: 'attendee_directory',
            expectedEnabled: true,
          },
          {
            key: 'flags.attendee-directory.connect-off',
            label: 'Flag off: directory connect token page 404s cleanly',
            flagKey: 'attendee_directory',
            expectedEnabled: false,
          },
        ],
      },
    ],
  },
  {
    key: 'embed',
    label: 'Embed widget',
    children: [
      { key: 'embed.schedule', label: 'Embeddable schedule', path: '/embed/:token/schedule' },
    ],
  },
  {
    key: 'organizer-top',
    label: 'Organizer top-level',
    children: [
      { key: 'organizer.home', label: 'Organizer home', path: '/organizer' },
      { key: 'organizer.events', label: 'Events list', path: '/organizer/events' },
      { key: 'organizer.events-new', label: 'Create event', path: '/organizer/events/new' },
      { key: 'organizer.organization', label: 'Organization settings', path: '/organizer/organization' },
      { key: 'organizer.legal', label: 'Legal documents', path: '/organizer/legal' },
      { key: 'organizer.reviews', label: 'Reviews (site-wide)', path: '/organizer/reviews' },
      { key: 'organizer.search', label: 'Organizer search', path: '/organizer/search' },
      { key: 'organizer.health', label: 'Site health', path: '/organizer/health' },
      { key: 'organizer.docs', label: 'Docs / MCP tools', path: '/organizer/docs' },
      { key: 'organizer.bug-reports', label: 'Bug reports triage', path: '/organizer/bug-reports' },
      { key: 'organizer.compliance.data-requests', label: 'Compliance — data requests', path: '/organizer/compliance/data-requests' },
    ],
  },
  {
    key: 'organizer-event',
    label: 'Per-event organizer workspace',
    children: [
      // Core program / overview
      { key: 'organizer.event', label: 'Event overview', path: '/organizer/events/:slug' },
      { key: 'organizer.event.analytics', label: 'Analytics', path: '/organizer/events/:slug/analytics' },
      { key: 'organizer.schedule', label: 'Schedule builder', path: '/organizer/events/:slug/schedule' },
      { key: 'organizer.cfp', label: 'CFP management', path: '/organizer/events/:slug/cfp' },
      { key: 'organizer.event.cfp-review', label: 'CFP review', path: '/organizer/events/:slug/cfp/review' },
      { key: 'organizer.event.reviews', label: 'Session reviews', path: '/organizer/events/:slug/reviews' },

      // Ticketing / audience
      { key: 'organizer.tickets', label: 'Tickets', path: '/organizer/events/:slug/tickets' },
      { key: 'organizer.event.discount-codes', label: 'Discount codes', path: '/organizer/events/:slug/discount-codes' },
      { key: 'organizer.event.registrations', label: 'Registrations', path: '/organizer/events/:slug/registrations' },
      { key: 'organizer.event.attendance', label: 'Attendance', path: '/organizer/events/:slug/attendance' },
      { key: 'organizer.checkin', label: 'Check-in', path: '/organizer/events/:slug/checkin' },
      { key: 'organizer.event.scholarships', label: 'Scholarships', path: '/organizer/events/:slug/scholarships' },
      { key: 'organizer.event.volunteers', label: 'Volunteers', path: '/organizer/events/:slug/volunteers' },
      { key: 'organizer.event.segments', label: 'Segments', path: '/organizer/events/:slug/segments' },

      // CRM
      { key: 'organizer.event.crm', label: 'CRM — people', path: '/organizer/events/:slug/crm' },
      { key: 'organizer.event.crm-orgs', label: 'CRM — organizations', path: '/organizer/events/:slug/crm/orgs' },
      { key: 'organizer.event.crm-pipeline', label: 'CRM — pipeline', path: '/organizer/events/:slug/crm/pipeline' },
      { key: 'organizer.event.crm-import', label: 'CRM — import', path: '/organizer/events/:slug/crm/import' },
      { key: 'organizer.event.crm-person', label: 'CRM — person / subject detail', path: '/organizer/events/:slug/crm/people/:kind/:id' },

      // Partners & media
      { key: 'organizer.sponsors', label: 'Sponsorship', path: '/organizer/events/:slug/sponsorship' },
      { key: 'organizer.event.community-partners', label: 'Community partners', path: '/organizer/events/:slug/community-partners' },
      { key: 'organizer.event.media', label: 'Media', path: '/organizer/events/:slug/media' },
      { key: 'organizer.event.media-partners', label: 'Media partners', path: '/organizer/events/:slug/media-partners' },
      { key: 'organizer.event.vendors', label: 'Vendors', path: '/organizer/events/:slug/vendors' },

      // Finance
      { key: 'organizer.event.revenue', label: 'Revenue', path: '/organizer/events/:slug/revenue' },
      { key: 'organizer.event.expenses', label: 'Budget / expenses', path: '/organizer/events/:slug/expenses' },

      // Outreach & ops
      { key: 'organizer.event.messaging', label: 'Messaging', path: '/organizer/events/:slug/messaging' },
      { key: 'organizer.event.promotions', label: 'Promotions', path: '/organizer/events/:slug/promotions' },
      { key: 'organizer.event.traffic', label: 'Traffic', path: '/organizer/events/:slug/traffic' },
      { key: 'organizer.event.invites', label: 'Invites', path: '/organizer/events/:slug/invites' },
      { key: 'organizer.event.invite-list', label: 'Invite list detail', path: '/organizer/events/:slug/invites/:listId' },
      { key: 'organizer.event.lead-capture', label: 'Lead capture', path: '/organizer/events/:slug/lead-capture' },
      { key: 'organizer.event.moderation', label: 'Moderation', path: '/organizer/events/:slug/moderation' },
      { key: 'organizer.event.support', label: 'Support', path: '/organizer/events/:slug/support' },
      { key: 'organizer.event.support-case', label: 'Support case detail', path: '/organizer/events/:slug/support/cases/:caseId' },
      { key: 'organizer.event.support-settings', label: 'Support settings', path: '/organizer/events/:slug/support/settings' },
      { key: 'organizer.event.offsite-events', label: 'Offsite events', path: '/organizer/events/:slug/offsite-events' },
      {
        key: 'organizer.event.virtual',
        label: 'Virtual',
        path: '/organizer/events/:slug/virtual',
        // Lane C traced this as flag-gated (link-only vs legacy manager UI); lane B found
        // no flag-gated organizer routes. Discrepancy — verify manually before relying on it.
        flagKey: 'virtual_link_only',
        flagScenarios: [
          {
            key: 'flags.virtual-link-only.organizer-on',
            label: 'Flag on: organizer virtual manager (link-only mode UI)',
            flagKey: 'virtual_link_only',
            expectedEnabled: true,
          },
          {
            key: 'flags.virtual-link-only.organizer-off',
            label: 'Flag off: organizer virtual manager (legacy in-app mode UI)',
            flagKey: 'virtual_link_only',
            expectedEnabled: false,
          },
        ],
      },
      { key: 'organizer.event.esp', label: 'ESP integration (event)', path: '/organizer/events/:slug/esp' },
      { key: 'organizer.event.integrations', label: 'Integrations', path: '/organizer/events/:slug/integrations' },
      { key: 'organizer.event.reports', label: 'Reports', path: '/organizer/events/:slug/reports' },
      { key: 'organizer.event.reports-print', label: 'Reports print', path: '/organizer/events/:slug/reports/print' },
      { key: 'organizer.event.recap', label: 'Recap', path: '/organizer/events/:slug/recap' },
      { key: 'organizer.event.pull-quotes', label: 'Pull quotes', path: '/organizer/events/:slug/pull-quotes' },
      { key: 'organizer.event.speaker-cards', label: 'Speaker cards', path: '/organizer/events/:slug/speaker-cards' },
      { key: 'organizer.event.ce-readiness', label: 'CE readiness', path: '/organizer/events/:slug/ce-readiness' },
      { key: 'organizer.event.activity', label: 'Activity', path: '/organizer/events/:slug/activity' },
      { key: 'organizer.event.search', label: 'Event search', path: '/organizer/events/:slug/search' },
      { key: 'organizer.event.navigation', label: 'Navigation', path: '/organizer/events/:slug/navigation' },

      // Projects
      { key: 'organizer.event.projects', label: 'Projects list', path: '/organizer/events/:slug/projects' },
      { key: 'organizer.event.project', label: 'Project board (default view)', path: '/organizer/events/:slug/projects/:projectId' },
      { key: 'organizer.event.project-task', label: 'Project task drawer', path: '/organizer/events/:slug/projects/:projectId?taskId=:taskId' },
      { key: 'organizer.event.projects-team', label: 'Projects team', path: '/organizer/events/:slug/projects/team' },

      // Settings hub base + each ?tab= leaf (18 tabs; ESP / Demo Mode are not organizer tabs, see #728 / #741)
      { key: 'organizer.settings', label: 'Event settings (default tab)', path: '/organizer/events/:slug/settings' },
      { key: 'organizer.settings.event-details-tab', label: 'Settings — Event details', path: '/organizer/events/:slug/settings?tab=event-details' },
      { key: 'organizer.settings.visibility-tab', label: 'Settings — Visibility', path: '/organizer/events/:slug/settings?tab=visibility' },
      { key: 'organizer.settings.branding-tab', label: 'Settings — Branding & theme', path: '/organizer/events/:slug/settings?tab=branding' },
      { key: 'organizer.settings.public-page-tab', label: 'Settings — Public page', path: '/organizer/events/:slug/settings?tab=public-page' },
      { key: 'organizer.settings.convince-your-boss-tab', label: 'Settings — Convince your boss', path: '/organizer/events/:slug/settings?tab=convince-your-boss' },
      { key: 'organizer.settings.custom-domain-tab', label: 'Settings — Custom domain', path: '/organizer/events/:slug/settings?tab=custom-domain' },
      { key: 'organizer.settings.tracking-tab', label: 'Settings — Tracking & pixels', path: '/organizer/events/:slug/settings?tab=tracking' },
      { key: 'organizer.settings.venue-rooms-tab', label: 'Settings — Venue & rooms', path: '/organizer/events/:slug/settings?tab=venue-rooms' },
      { key: 'organizer.settings.tickets-tab', label: 'Settings — Tickets', path: '/organizer/events/:slug/settings?tab=tickets' },
      { key: 'organizer.settings.cfp-tab', label: 'Settings — CFP config', path: '/organizer/events/:slug/settings?tab=cfp' },
      { key: 'organizer.settings.policies-tab', label: 'Settings — Policies', path: '/organizer/events/:slug/settings?tab=policies' },
      { key: 'organizer.settings.slack-tab', label: 'Settings — Slack', path: '/organizer/events/:slug/settings?tab=slack' },
      { key: 'organizer.settings.embeds-tab', label: 'Settings — Embeds', path: '/organizer/events/:slug/settings?tab=embeds' },
      { key: 'organizer.settings.discord-tab', label: 'Settings — Discord', path: '/organizer/events/:slug/settings?tab=discord' },
      { key: 'organizer.settings.agent-tab', label: 'Settings — AI agent', path: '/organizer/events/:slug/settings?tab=agent' },
      { key: 'organizer.settings.knowledge-tab', label: 'Settings — Knowledge base', path: '/organizer/events/:slug/settings?tab=knowledge' },
      { key: 'organizer.settings.reviews-tab', label: 'Settings — Reviews', path: '/organizer/events/:slug/settings?tab=reviews' },
      { key: 'organizer.settings.danger-zone-tab', label: 'Settings — Danger zone', path: '/organizer/events/:slug/settings?tab=danger-zone' },
    ],
  },
  {
    key: 'admin',
    label: 'Admin / site settings',
    children: [
      { key: 'admin.site', label: 'Site administration landing', path: '/organizer/admin' },
      { key: 'admin.badges', label: 'Achievement badges', path: '/organizer/admin/badges' },
      { key: 'admin.demo-mode', label: 'Demo Mode hub', path: '/organizer/admin/demo-mode' },
      { key: 'admin.esp', label: 'ESP (email service providers)', path: '/organizer/admin/esp' },
      { key: 'admin.hardening', label: 'Site hardening', path: '/organizer/admin/hardening' },
      { key: 'admin.integrations', label: 'Integrations status hub', path: '/organizer/admin/integrations' },
      { key: 'admin.karma', label: 'Karma activities catalog', path: '/organizer/admin/karma' },
      { key: 'admin.mcp-access', label: 'MCP admin access', path: '/organizer/admin/mcp-access' },
      { key: 'admin.users', label: 'Users & roles', path: '/organizer/admin/users' },
      { key: 'admin.navigation', label: 'Site navigation editor', path: '/organizer/admin/navigation' },
      { key: 'admin.system', label: 'System / deployment identity', path: '/organizer/admin/system' },
      { key: 'admin.updates', label: 'Updates (pinned-install promote)', path: '/organizer/admin/updates' },
      // #742 persona-impersonation — distinct from QA walkthrough mode below.
      { key: 'admin.test-mode', label: 'Test Mode hub (persona impersonation, #742)', path: '/organizer/admin/test-mode' },
      // #1059 cos-qa-mode cookie / this walkthrough panel's own admin hub.
      { key: 'admin.qa-mode', label: 'QA walkthrough hub', path: '/organizer/admin/qa-mode' },
      { key: 'admin.venues', label: 'Venues & rooms', path: '/organizer/venues' },
    ],
  },
  {
    key: 'cross-cutting',
    label: 'Cross-cutting / regression',
    children: [
      // Legacy redirects (next.config.ts permanent: true → 308)
      { key: 'cross-cutting.legacy.redirect-admin', label: 'Legacy redirect: /admin → /organizer (308)', path: '/admin' },
      { key: 'cross-cutting.legacy.redirect-admin-nested', label: 'Legacy redirect: /admin/* → /organizer/* (308)', path: '/admin/system' },
      { key: 'cross-cutting.legacy.redirect-tickets', label: 'Legacy redirect: …/tickets → …/register (308)', path: '/events/:eventSlug/tickets' },
      { key: 'cross-cutting.legacy.redirect-ticket', label: 'Legacy redirect: …/ticket → …/register (308)', path: '/events/:eventSlug/ticket' },
      { key: 'cross-cutting.legacy.redirect-agenda', label: 'Legacy redirect: …/agenda → …/schedule (308)', path: '/events/:eventSlug/agenda' },
      { key: 'cross-cutting.legacy.redirect-talks', label: 'Legacy redirect: …/talks → …/schedule (308)', path: '/events/:eventSlug/talks' },
      { key: 'cross-cutting.legacy.redirect-speaker', label: 'Legacy redirect: …/speaker → …/speakers (308)', path: '/events/:eventSlug/speaker' },
      { key: 'cross-cutting.legacy.redirect-sponsor', label: 'Legacy redirect: …/sponsor → …/sponsors (308)', path: '/events/:eventSlug/sponsor' },
      { key: 'cross-cutting.legacy.redirect-volunteer', label: 'Legacy redirect: …/volunteer → …/volunteers (308)', path: '/events/:eventSlug/volunteer' },

      // Demo Mode — three distinct discovery / entry flows
      { key: 'cross-cutting.demo.discovery-query', label: 'Demo discovery flow 1: homepage ?demo modal', path: '/?demo=:value' },
      { key: 'cross-cutting.demo.preview-interstitial', label: 'Demo discovery flow 2: /demo-preview interstitial (#1068)', path: '/demo-preview' },
      { key: 'cross-cutting.demo.role-resolver', label: 'Demo discovery flow 3: /demo/role persona deep-link resolver', path: '/demo/role' },

      // Responsive / mobile nav
      { key: 'cross-cutting.nav.public-mobile', label: 'Responsive mobile nav (public home + event chrome)', path: '/' },
      { key: 'cross-cutting.nav.organizer-mobile', label: 'Responsive mobile nav (organizer / site-admin shell)', path: '/organizer' },

      // axe-core baseline — no dedicated route; re-check on key surfaces
      { key: 'cross-cutting.a11y.baseline-every-page', label: 'axe-core a11y baseline (no dedicated page — check on every leaf)', path: '/' },

      // Cross-event isolation (token scoped to path event; wrong event → fail/404)
      { key: 'cross-cutting.isolation.event-access-cookie', label: 'Cross-event isolation: event-access cookie wrong-slug fails', path: '/events/:eventSlug/access' },
      { key: 'cross-cutting.isolation.directory-connect-token', label: 'Cross-event isolation: directory connect token wrong event (404 / wrong_event)', path: '/events/:eventSlug/connect/:token' },
      { key: 'cross-cutting.isolation.invite-claim-token', label: 'Cross-event isolation: invite claim token expectedEventSlug mismatch', path: '/events/:eventSlug/invite/:claimToken' },

      // Branding scoped to event layout only
      { key: 'cross-cutting.branding.reset-on-leave-event', label: 'Branding reset on navigation (event theme drops outside /events/:slug)', path: '/events/:eventSlug' },
    ],
  },
] as const;

/** Flat list of every leaf in registry order. */
export function flattenQaPages(
  tree: readonly QaPageGroup[] = QA_PAGE_TREE
): QaPageLeaf[] {
  return tree.flatMap((group) => [...group.children]);
}

/** Total leaf count (for progress "N / M reviewed"). */
export function countQaPages(
  tree: readonly QaPageGroup[] = QA_PAGE_TREE
): number {
  return flattenQaPages(tree).length;
}

function patternToRegex(pathPattern: string): RegExp {
  const escaped = pathPattern
    .split('/')
    .map((segment) => {
      if (segment.startsWith(':')) return '[^/]+';
      return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return new RegExp(`^${escaped}/?$`);
}

type RouteReference = {
  pathname: string;
  searchParams: URLSearchParams;
  fragment: string;
};

function parseRouteReference(value: string): RouteReference {
  const hashIndex = value.indexOf('#');
  const fragment = hashIndex === -1 ? '' : value.slice(hashIndex + 1);
  const withoutFragment = hashIndex === -1 ? value : value.slice(0, hashIndex);
  const queryIndex = withoutFragment.indexOf('?');
  const pathname =
    queryIndex === -1
      ? withoutFragment || '/'
      : withoutFragment.slice(0, queryIndex) || '/';
  const search =
    queryIndex === -1 ? '' : withoutFragment.slice(queryIndex + 1);
  return {
    pathname,
    searchParams: new URLSearchParams(search),
    fragment,
  };
}

function matchesRequiredSearchParams(
  required: URLSearchParams,
  actual: URLSearchParams
): boolean {
  for (const [key, expected] of required) {
    const actualValues = actual.getAll(key);
    if (expected.startsWith(':')) {
      if (!actualValues.some(Boolean)) return false;
    } else if (!actualValues.includes(expected)) {
      return false;
    }
  }
  return true;
}

/**
 * Resolve a leaf's `:param` path pattern into a real, navigable URL using
 * the given substitutions (e.g. `:eventSlug` -> an event slug that
 * actually exists). Returns null when any segment's param has no
 * substitution — there's no safe guess to make for a token/id the caller
 * doesn't know, so that leaf is left unresolved rather than linking
 * somewhere wrong.
 */
export function resolveQaLeafHref(
  path: string,
  params: Record<string, string>
): string | null {
  const hashIndex = path.indexOf('#');
  const hash = hashIndex === -1 ? '' : path.slice(hashIndex);
  const beforeHash = hashIndex === -1 ? path : path.slice(0, hashIndex);

  const queryIndex = beforeHash.indexOf('?');
  const query = queryIndex === -1 ? '' : beforeHash.slice(queryIndex);
  const pathname = queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex);

  const segments = pathname.split('/').map((segment) => {
    if (!segment.startsWith(':')) return segment;
    const value = params[segment.slice(1)];
    return value ?? null;
  });
  if (segments.some((segment) => segment === null)) return null;

  // The query string can itself carry a `:param` value (e.g. `?taskId=:taskId`).
  // The fragment never does — anchor ids here are always static headings.
  let resolvedQuery = query;
  for (const match of query.match(/:[A-Za-z0-9_]+/g) ?? []) {
    const value = params[match.slice(1)];
    if (value === undefined) return null;
    resolvedQuery = resolvedQuery.replace(match, value);
  }

  return segments.join('/') + resolvedQuery + hash;
}

/**
 * Match a pathname or path-with-query/fragment to the most specific leaf.
 * Query and fragment requirements are compared separately, so `?tab=` and
 * section-anchor entries cannot shadow their base route. Returns null when
 * the path is outside the registry.
 */
export function findPageByPathname(
  pathname: string,
  tree: readonly QaPageGroup[] = QA_PAGE_TREE
): QaPageLeaf | null {
  const actual = parseRouteReference(pathname);
  const normalized =
    actual.pathname.length > 1 && actual.pathname.endsWith('/')
      ? actual.pathname.slice(0, -1)
      : actual.pathname;

  let best: QaPageLeaf | null = null;
  let bestScore: readonly number[] | null = null;

  const isBetterScore = (
    candidate: readonly number[],
    incumbent: readonly number[] | null
  ) => {
    if (!incumbent) return true;
    for (let index = 0; index < candidate.length; index += 1) {
      const delta = (candidate[index] ?? 0) - (incumbent[index] ?? 0);
      if (delta !== 0) return delta > 0;
    }
    return false;
  };

  for (const leaf of flattenQaPages(tree)) {
    const pattern = parseRouteReference(leaf.path);
    if (!patternToRegex(pattern.pathname).test(normalized)) continue;
    if (!matchesRequiredSearchParams(pattern.searchParams, actual.searchParams))
      continue;
    if (pattern.fragment && pattern.fragment !== actual.fragment) continue;

    const segments = pattern.pathname.split('/').filter(Boolean);
    const staticSegments = segments.filter(
      (segment) => !segment.startsWith(':')
    ).length;
    const parameterSegments = segments.length - staticSegments;
    const selectorRequirements =
      [...pattern.searchParams].length + (pattern.fragment ? 1 : 0);
    // Query/hash-qualified leaves are more specific than their base route.
    // Literal segments must beat params: `/events/new` is the static route,
    // never `/:eventSlug` merely because the parameter name is longer.
    const score = [
      staticSegments,
      selectorRequirements,
      -parameterSegments,
      segments.length,
      leaf.path.length,
    ] as const;

    if (isBetterScore(score, bestScore)) {
      best = leaf;
      bestScore = score;
    }
  }
  return best;
}

export function findPageByKey(
  key: string,
  tree: readonly QaPageGroup[] = QA_PAGE_TREE
): QaPageLeaf | null {
  return flattenQaPages(tree).find((leaf) => leaf.key === key) ?? null;
}
