/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

export type ContextualHelpGuide =
  | "organizer"
  | "event-setup"
  | "program-operations"
  | "audience-operations"
  | "crm-partners-support"
  | "outreach-reporting"
  | "operations-admin"
  | "attendee"
  | "speaker"
  | "past-event-records"
  | "sponsor"
  | "reviewer"
  | "promoter"
  | "staff"
  | "volunteer"
  | "self-hosting"
  | "using-agents"
  | "users-and-roles";

export interface ContextualHelpEntry {
  feature: string;
  title: string;
  guide: ContextualHelpGuide;
  section: string;
}

interface ContextualHelpRoute {
  entry: ContextualHelpEntry;
  matches: (pathname: string) => boolean;
}

function route(
  pattern: RegExp,
  entry: ContextualHelpEntry,
): ContextualHelpRoute {
  return {
    entry,
    matches: (pathname) => pattern.test(pathname),
  };
}

/** Keep the most-specific routes first so each page opens its own procedure. */
const CONTEXTUAL_HELP_ROUTES: readonly ContextualHelpRoute[] = [
  route(/^\/organizer\/events\/new$/, {
    feature: "organizer-setup",
    title: "Create an event help",
    guide: "event-setup",
    section: "create-an-event",
  }),
  route(/^\/organizer\/events$/, {
    feature: "organizer-events",
    title: "Event workspace help",
    guide: "event-setup",
    section: "create-an-event",
  }),
  route(/^\/organizer\/venues$/, {
    feature: "organizer-venues",
    title: "Venues and rooms help",
    guide: "event-setup",
    section: "manage-the-shared-venue-room-and-booth-layout-library",
  }),
  route(/^\/organizer\/events\/[^/]+\/settings(?:\/|$)/, {
    feature: "event-settings",
    title: "Event settings help",
    guide: "event-setup",
    section: "configure-event-details-and-visibility",
  }),
  route(/^\/organizer\/events\/[^/]+\/schedule(?:\/|$)/, {
    feature: "event-schedule",
    title: "Schedule help",
    guide: "program-operations",
    section: "build-the-schedule",
  }),
  route(/^\/organizer\/events\/[^/]+\/cfp\/review(?:\/|$)/, {
    feature: "event-cfp-review",
    title: "CFP review help",
    guide: "program-operations",
    section: "review-conflicts-of-interest-and-scores",
  }),
  route(/^\/organizer\/events\/[^/]+\/cfp(?:\/|$)/, {
    feature: "event-cfp",
    title: "CFP help",
    guide: "program-operations",
    section: "configure-and-open-the-cfp",
  }),
  route(/^\/organizer\/events\/[^/]+\/reviews(?:\/|$)/, {
    feature: "event-session-reviews",
    title: "Session reviews help",
    guide: "program-operations",
    section: "moderate-session-reviews-and-extract-pull-quotes",
  }),
  route(/^\/organizer\/events\/[^/]+\/offsite-events(?:\/|$)/, {
    feature: "event-offsite",
    title: "Offsite activities help",
    guide: "program-operations",
    section: "manage-offsite-activities",
  }),
  route(/^\/organizer\/events\/[^/]+\/pull-quotes(?:\/|$)/, {
    feature: "event-pull-quotes",
    title: "Pull quotes help",
    guide: "program-operations",
    section: "moderate-session-reviews-and-extract-pull-quotes",
  }),
  route(/^\/organizer\/events\/[^/]+\/speaker-cards(?:\/|$)/, {
    feature: "event-speaker-cards",
    title: "Speaker cards help",
    guide: "program-operations",
    section: "prepare-speaker-cards-and-published-speaker-information",
  }),
  route(/^\/organizer\/events\/[^/]+\/recap(?:\/|$)/, {
    feature: "event-recap",
    title: "Event recap help",
    guide: "program-operations",
    section: "build-and-publish-the-recap",
  }),
  route(/^\/organizer\/events\/[^/]+\/registrations(?:\/|$)/, {
    feature: "event-registrations",
    title: "Registration management help",
    guide: "audience-operations",
    section: "manage-registrations",
  }),
  route(/^\/organizer\/events\/[^/]+\/discount-codes(?:\/|$)/, {
    feature: "event-discount-codes",
    title: "Discount codes help",
    guide: "audience-operations",
    section: "create-and-use-discount-codes",
  }),
  route(/^\/organizer\/events\/[^/]+\/tickets(?:\/|$)/, {
    feature: "event-tickets",
    title: "Ticket inventory help",
    guide: "audience-operations",
    section: "create-and-verify-ticket-inventory",
  }),
  route(/^\/organizer\/events\/[^/]+\/invites(?:\/|$)/, {
    feature: "event-invites",
    title: "Invitations help",
    guide: "audience-operations",
    section: "send-and-manage-invitations",
  }),
  route(/^\/organizer\/events\/[^/]+\/segments(?:\/|$)/, {
    feature: "event-segments",
    title: "People and segments help",
    guide: "audience-operations",
    section: "build-people-segments",
  }),
  route(/^\/organizer\/events\/[^/]+\/checkin(?:\/|$)/, {
    feature: "event-checkin",
    title: "Event check-in help",
    guide: "audience-operations",
    section: "operate-check-in",
  }),
  route(/^\/organizer\/events\/[^/]+\/attendance(?:\/|$)/, {
    feature: "event-attendance",
    title: "Attendance help",
    guide: "audience-operations",
    section: "review-attendance-and-export-safely",
  }),
  route(/^\/organizer\/events\/[^/]+\/scholarships(?:\/|$)/, {
    feature: "event-scholarships",
    title: "Scholarship operations help",
    guide: "audience-operations",
    section: "run-scholarships",
  }),
  route(/^\/organizer\/events\/[^/]+\/volunteers(?:\/|$)/, {
    feature: "event-volunteers",
    title: "Volunteer operations help",
    guide: "audience-operations",
    section: "run-volunteer-opportunities",
  }),
  route(/^\/organizer\/events\/[^/]+\/media-partners(?:\/|$)/, {
    feature: "event-media-partners",
    title: "Media partners help",
    guide: "audience-operations",
    section: "manage-media-and-media-partners",
  }),
  route(/^\/organizer\/events\/[^/]+\/media(?:\/|$)/, {
    feature: "event-media",
    title: "Media registration help",
    guide: "audience-operations",
    section: "manage-media-and-media-partners",
  }),
  route(/^\/organizer\/events\/[^/]+\/crm\/import(?:\/|$)/, {
    feature: "event-crm-import",
    title: "CRM import help",
    guide: "crm-partners-support",
    section: "import-crm-prospects-from-csv",
  }),
  route(/^\/organizer\/events\/[^/]+\/crm\/collisions(?:\/|$)/, {
    feature: "event-crm-collisions",
    title: "CRM collision review help",
    guide: "crm-partners-support",
    section: "review-contact-collisions",
  }),
  route(/^\/organizer\/events\/[^/]+\/crm\/pipeline\/deals(?:\/|$)/, {
    feature: "event-crm-deal",
    title: "Sponsorship deal help",
    guide: "crm-partners-support",
    section: "create-and-fulfill-a-sponsorship",
  }),
  route(/^\/organizer\/events\/[^/]+\/crm\/pipeline(?:\/|$)/, {
    feature: "event-crm-pipeline",
    title: "Sponsorship pipeline help",
    guide: "crm-partners-support",
    section: "use-the-sponsorship-pipeline",
  }),
  route(/^\/organizer\/events\/[^/]+\/crm\/people(?:\/|$)/, {
    feature: "event-crm-subject",
    title: "CRM subject workspace help",
    guide: "crm-partners-support",
    section: "add-notes-tasks-and-tags",
  }),
  route(/^\/organizer\/events\/[^/]+\/crm(?:\/|$)/, {
    feature: "event-crm",
    title: "CRM help",
    guide: "crm-partners-support",
    section: "find-a-person-or-organization",
  }),
  route(/^\/organizer\/events\/[^/]+\/lead-capture(?:\/|$)/, {
    feature: "event-sponsor-leads",
    title: "Sponsor lead capture help",
    guide: "crm-partners-support",
    section: "track-sponsor-deliverables-and-attendee-leads",
  }),
  route(/^\/organizer\/events\/[^/]+\/sponsorship(?:\/|$)/, {
    feature: "event-sponsorship",
    title: "Sponsorship help",
    guide: "crm-partners-support",
    section: "create-and-fulfill-a-sponsorship",
  }),
  route(/^\/organizer\/events\/[^/]+\/community-partners(?:\/|$)/, {
    feature: "event-community-partners",
    title: "Community partners help",
    guide: "crm-partners-support",
    section: "manage-community-partners-and-vendors",
  }),
  route(/^\/organizer\/events\/[^/]+\/vendors(?:\/|$)/, {
    feature: "event-vendors",
    title: "Vendors help",
    guide: "crm-partners-support",
    section: "manage-community-partners-and-vendors",
  }),
  route(/^\/organizer\/events\/[^/]+\/support\/settings(?:\/|$)/, {
    feature: "event-support-settings",
    title: "Support routing help",
    guide: "crm-partners-support",
    section: "configure-support-queues-and-routing",
  }),
  route(/^\/organizer\/events\/[^/]+\/support\/cases(?:\/|$)/, {
    feature: "event-support-case",
    title: "Support case help",
    guide: "crm-partners-support",
    section: "triage-and-resolve-a-support-case",
  }),
  route(/^\/organizer\/events\/[^/]+\/support(?:\/|$)/, {
    feature: "event-support",
    title: "Support queue help",
    guide: "crm-partners-support",
    section: "triage-and-resolve-a-support-case",
  }),
  route(/^\/organizer\/events\/[^/]+\/virtual(?:\/|$)/, {
    feature: "event-virtual",
    title: "Virtual sessions help",
    guide: "program-operations",
    section: "run-link-only-virtual-sessions",
  }),
  route(/^\/organizer\/events\/[^/]+\/messaging(?:\/|$)/, {
    feature: "event-messaging",
    title: "Messaging help",
    guide: "outreach-reporting",
    section: "draft-an-email-or-sms-broadcast",
  }),
  route(/^\/organizer\/events\/[^/]+\/esp(?:\/|$)/, {
    feature: "event-esp",
    title: "ESP integration help",
    guide: "outreach-reporting",
    section: "connect-an-esp-or-campaign-status-integration",
  }),
  route(/^\/organizer\/events\/[^/]+\/moderation(?:\/|$)/, {
    feature: "event-moderation",
    title: "Moderation help",
    guide: "outreach-reporting",
    section: "moderate-public-content-and-conversations",
  }),
  route(/^\/organizer\/events\/[^/]+\/promotions(?:\/|$)/, {
    feature: "event-promotions",
    title: "Promotions help",
    guide: "outreach-reporting",
    section: "create-a-promotion-asset-package",
  }),
  route(/^\/organizer\/events\/[^/]+\/analytics(?:\/|$)/, {
    feature: "event-workspace",
    title: "Event overview and readiness help",
    guide: "operations-admin",
    section: "run-the-event-overview-and-readiness-checklist",
  }),
  route(/^\/organizer\/events\/[^/]+\/traffic(?:\/|$)/, {
    feature: "event-analytics",
    title: "Analytics and traffic help",
    guide: "outreach-reporting",
    section: "read-analytics-and-traffic",
  }),
  route(/^\/organizer\/events\/[^/]+\/(?:revenue|expenses)(?:\/|$)/, {
    feature: "event-finance",
    title: "Revenue and budget help",
    guide: "outreach-reporting",
    section: "read-revenue-and-budget-views",
  }),
  route(/^\/organizer\/events\/[^/]+\/reports(?:\/|$)/, {
    feature: "event-reports",
    title: "Reports help",
    guide: "outreach-reporting",
    section: "generate-and-export-a-report",
  }),
  route(/^\/organizer\/events\/[^/]+\/activity(?:\/|$)/, {
    feature: "event-activity",
    title: "Activity feed help",
    guide: "outreach-reporting",
    section: "use-the-activity-feed-for-operational-awareness",
  }),
  route(/^\/organizer\/events\/[^/]+\/projects(?:\/|$)/, {
    feature: "event-projects",
    title: "Event projects help",
    guide: "operations-admin",
    section: "manage-event-projects-and-team-assignments",
  }),
  route(/^\/organizer\/events\/[^/]+\/navigation(?:\/|$)/, {
    feature: "event-navigation",
    title: "Public navigation help",
    guide: "operations-admin",
    section: "configure-the-public-navigation",
  }),
  route(/^\/organizer\/events\/[^/]+\/integrations(?:\/|$)/, {
    feature: "event-provider-integrations",
    title: "Event integrations help",
    guide: "operations-admin",
    section: "configure-event-integrations",
  }),
  route(/^\/organizer\/events\/[^/]+\/ce-readiness(?:\/|$)/, {
    feature: "event-ce-readiness",
    title: "Continuing education readiness help",
    guide: "operations-admin",
    section: "operate-continuing-education-readiness",
  }),
  route(/^\/organizer\/events\/[^/]+\/search(?:\/|$)/, {
    feature: "event-search",
    title: "Event search help",
    guide: "operations-admin",
    section: "search-within-one-event",
  }),
  route(/^\/organizer\/events\/[^/]+$/, {
    feature: "event-workspace",
    title: "Event workspace help",
    guide: "operations-admin",
    section: "run-the-event-overview-and-readiness-checklist",
  }),
  route(/^\/organizer\/docs(?:\/|$)/, {
    feature: "organizer-api",
    title: "Agent and API help",
    guide: "using-agents",
    section: "scope-give-the-agent-the-least-it-needs",
  }),
  route(/^\/organizer\/compliance\/data-requests(?:\/|$)/, {
    feature: "site-data-requests",
    title: "Compliance data request help",
    guide: "operations-admin",
    section: "handle-compliance-data-requests",
  }),
  route(/^\/organizer\/reviews(?:\/|$)/, {
    feature: "site-reviews",
    title: "Cross-event reviews help",
    guide: "operations-admin",
    section: "moderate-reviews-across-events",
  }),
  route(/^\/organizer\/bug-reports(?:\/|$)/, {
    feature: "site-bug-reports",
    title: "Bug report triage help",
    guide: "operations-admin",
    section: "triage-submitted-bug-reports",
  }),
  route(/^\/organizer\/health(?:\/|$)/, {
    feature: "site-health",
    title: "Site health help",
    guide: "operations-admin",
    section: "monitor-site-health",
  }),
  route(/^\/organizer\/organization(?:\/|$)/, {
    feature: "site-organization",
    title: "Site settings help",
    guide: "operations-admin",
    section: "configure-site-identity-and-organization-settings",
  }),
  route(/^\/organizer\/search(?:\/|$)/, {
    feature: "site-search",
    title: "Organizer search help",
    guide: "operations-admin",
    section: "search-organizer-records-without-crossing-event-boundaries",
  }),
  route(/^\/organizer\/support\/sponsors(?:\/|$)/, {
    feature: "site-sponsors-inbox",
    title: "Cross-event Sponsors inbox help",
    guide: "crm-partners-support",
    section: "operate-the-cross-event-sponsors-inbox",
  }),
  route(/^\/organizer\/legal(?:\/|$)/, {
    feature: "site-legal-documents",
    title: "Legal documents help",
    guide: "operations-admin",
    section: "publish-counsel-approved-legal-documents",
  }),
  route(/^\/organizer\/admin\/(?:karma|badges)(?:\/|$)/, {
    feature: "site-rewards",
    title: "Karma and achievement badges help",
    guide: "operations-admin",
    section: "manage-karma-activities-and-achievement-badges",
  }),
  route(/^\/organizer\/admin\/hardening(?:\/|$)/, {
    feature: "site-hardening",
    title: "Site hardening help",
    guide: "operations-admin",
    section: "review-site-hardening",
  }),
  route(/^\/organizer\/admin\/integrations(?:\/|$)/, {
    feature: "site-integrations",
    title: "Site integrations help",
    guide: "operations-admin",
    section: "review-site-integration-status",
  }),
  route(/^\/organizer\/admin\/esp(?:\/|$)/, {
    feature: "site-esp",
    title: "Site ESP help",
    guide: "outreach-reporting",
    section: "connect-an-esp-or-campaign-status-integration",
  }),
  route(/^\/organizer\/admin\/navigation(?:\/|$)/, {
    feature: "site-navigation",
    title: "Site navigation help",
    guide: "operations-admin",
    section: "configure-sitewide-navigation",
  }),
  // Must stay above the broader /organizer/admin route below (first match wins).
  route(/^\/organizer\/admin\/users(?:\/|$)/, {
    feature: "site-users-and-roles",
    title: "Users and roles help",
    guide: "users-and-roles",
    section: "add-an-organizer",
  }),
  route(/^\/organizer\/admin\/mcp-access(?:\/|$)/, {
    feature: "site-mcp-access",
    title: "MCP access help",
    guide: "operations-admin",
    section: "connect-an-ai-agent-safely",
  }),
  route(/^\/organizer\/admin\/(?:demo-mode|test-mode|qa-mode)(?:\/|$)/, {
    feature: "site-demo-controls",
    title: "Demo and test controls help",
    guide: "operations-admin",
    section: "use-demo-mode-and-test-controls",
  }),
  route(/^\/organizer\/admin\/system(?:\/|$)/, {
    feature: "site-system",
    title: "System identity help",
    guide: "operations-admin",
    section: "inspect-system-identity",
  }),
  route(/^\/organizer\/admin\/updates(?:\/|$)/, {
    feature: "site-updates",
    title: "Controlled updates help",
    guide: "operations-admin",
    section: "apply-a-controlled-application-update",
  }),
  route(/^\/organizer\/admin(?:\/|$)/, {
    feature: "site-admin",
    title: "Site administration help",
    guide: "operations-admin",
    section: "manage-site-access-and-administration",
  }),
  route(/^\/organizer(?:\/|$)/, {
    feature: "organizer",
    title: "Organizer help",
    guide: "organizer",
    section: "start-an-event",
  }),
  route(/^\/checkin(?:\/|$)/, {
    feature: "staff-checkin",
    title: "Check-in staff help",
    guide: "staff",
    section: "check-in-an-attendee",
  }),
  route(/^\/events\/[^/]+\/cfp(?:\/|$)/, {
    feature: "public-cfp",
    title: "Proposal submission help",
    guide: "speaker",
    section: "submit-a-proposal",
  }),
  route(/^\/events\/[^/]+\/speakers(?:\/|$)/, {
    feature: "public-speakers",
    title: "Speaker information help",
    guide: "speaker",
    section: "published-sessions",
  }),
  route(/^\/events\/[^/]+\/sponsors(?:\/|$)/, {
    feature: "public-sponsors",
    title: "Sponsor information help",
    guide: "sponsor",
    section: "public-sponsor-information",
  }),
  route(/^\/events\/[^/]+\/reviewer-invite\/[^/]+(?:\/|$)/, {
    feature: "public-reviewer-invitation",
    title: "Reviewer invitation help",
    guide: "reviewer",
    section: "accept-an-invitation",
  }),
  route(/^\/events\/[^/]+\/reviewer(?:\/|$)/, {
    feature: "public-reviewer-queue",
    title: "CFP reviewer help",
    guide: "reviewer",
    section: "reviewer-overview",
  }),
  route(/^\/events\/[^/]+\/review(?:\/|$)/, {
    feature: "public-event-review",
    title: "Event review help",
    guide: "attendee",
    section: "reviews",
  }),
  route(/^\/events\/[^/]+\/(?:register|confirmation)(?:\/|$)/, {
    feature: "public-registration",
    title: "Registration help",
    guide: "attendee",
    section: "register",
  }),
  route(/^\/events\/[^/]+\/(?:schedule|sessions|tracks|virtual)(?:\/|$)/, {
    feature: "public-program",
    title: "Schedule and session help",
    guide: "attendee",
    section: "use-the-schedule",
  }),
  route(/^\/events\/[^/]+\/recap(?:\/|$)/, {
    feature: "public-recap",
    title: "Event recap help",
    guide: "attendee",
    section: "event-recap",
  }),
  route(/^\/events\/[^/]+\/scholarships(?:\/|$)/, {
    feature: "public-scholarships",
    title: "Scholarship application help",
    guide: "attendee",
    section: "scholarships",
  }),
  route(/^\/events\/[^/]+\/volunteers(?:\/|$)/, {
    feature: "public-volunteers",
    title: "Volunteer signup help",
    guide: "volunteer",
    section: "sign-up",
  }),
  route(/^\/events\/[^/]+\/policies(?:\/|$)/, {
    feature: "public-event-support",
    title: "Event support help",
    guide: "attendee",
    section: "get-help",
  }),
  route(/^\/events\/[^/]+(?:\/|$)/, {
    feature: "public-event",
    title: "Event information help",
    guide: "attendee",
    section: "find-event-information",
  }),
  route(/^\/speaker(?:\/|$)/, {
    feature: "speaker-portal",
    title: "Speaker portal help",
    guide: "speaker",
    section: "after-submission",
  }),
  route(/^\/sponsor(?:\/|$)/, {
    feature: "sponsor-portal",
    title: "Sponsor portal help",
    guide: "sponsor",
    section: "sponsor-access",
  }),
  route(/^\/reviewer$/, {
    feature: "reviewer-portal",
    title: "Reviewer portal help",
    guide: "reviewer",
    section: "reviewer-overview",
  }),
  route(/^\/promoter$/, {
    feature: "promoter-portal",
    title: "Promoter portal help",
    guide: "promoter",
    section: "promoter-overview",
  }),
  route(/^\/profile(?:\/|$)/, {
    // #2001: the profile is where past-event records link to an account.
    feature: "profile-past-event-records",
    title: "Past event records help",
    guide: "past-event-records",
    section: "we-added-you-from-a-past-event-how-to-update-your-details",
  }),
  route(/^\/reports\/[^/]+(?:\/|$)/, {
    feature: "attendee-report",
    title: "Shared report help",
    guide: "outreach-reporting",
    section: "share-a-tokenized-report-safely",
  }),
  route(/^\/(?:events|dashboard)(?:\/|$)/, {
    feature: "attendee-events",
    title: "Finding an event help",
    guide: "attendee",
    section: "find-event-information",
  }),
];

/**
 * Stable family-level feature ids used by field-level “Learn more” links.
 * Route clicks use the page-specific entries above; these aliases preserve
 * existing field contracts while still opening a focused handbook section.
 */
const CONTEXTUAL_HELP_ALIASES: readonly ContextualHelpEntry[] = [
  {
    // Former /profile route entry; profile field "Learn more" links keep it.
    feature: "attendee-account",
    title: "Attendee account help",
    guide: "attendee",
    section: "profile-and-account",
  },
  {
    feature: "event-program",
    title: "Program and CFP help",
    guide: "program-operations",
    section: "understand-how-the-program-workflow-works",
  },
  {
    feature: "event-operations",
    title: "Registration and event-day help",
    guide: "audience-operations",
    section: "understand-the-audience-records",
  },
  {
    feature: "event-integrations",
    title: "Messaging and integrations help",
    guide: "outreach-reporting",
    section: "draft-an-email-or-sms-broadcast",
  },
  {
    feature: "event-readiness",
    title: "Event readiness help",
    guide: "operations-admin",
    section: "run-the-event-overview-and-readiness-checklist",
  },
  {
    feature: "event-administration",
    title: "Event operations help",
    guide: "operations-admin",
    section: "understand-event-and-site-scope",
  },
  {
    feature: "event-program-content",
    title: "Program content help",
    guide: "program-operations",
    section: "understand-how-the-program-workflow-works",
  },
  {
    // #2001: feature-only for now; add a route entry (above the /crm
    // catch-all) when the Possible duplicates view ships.
    feature: "organizer-duplicate-people-checks",
    title: "Duplicate people checks help",
    guide: "crm-partners-support",
    section: "duplicate-people-checks",
  },
];

function normalizePathname(pathname: string): string {
  const withoutQuery = pathname.split(/[?#]/, 1)[0] || "/";
  if (withoutQuery === "/") return withoutQuery;
  return withoutQuery.replace(/\/+$/, "");
}

export function getContextualHelp(
  pathname: string,
): ContextualHelpEntry | null {
  const normalized = normalizePathname(pathname);
  const match = CONTEXTUAL_HELP_ROUTES.find((entry) =>
    entry.matches(normalized),
  );
  return match?.entry ?? null;
}

export function getContextualHelpByFeature(
  feature: string,
): ContextualHelpEntry | null {
  return (
    CONTEXTUAL_HELP_ROUTES.find(
      (routeEntry) => routeEntry.entry.feature === feature,
    )?.entry ??
    CONTEXTUAL_HELP_ALIASES.find((entry) => entry.feature === feature) ??
    null
  );
}

/** Every unique contextual-help contract, exposed for completeness tests. */
export function listContextualHelpEntries(): readonly ContextualHelpEntry[] {
  return [
    ...CONTEXTUAL_HELP_ROUTES.map(({ entry }) => entry),
    ...CONTEXTUAL_HELP_ALIASES,
  ];
}

/**
 * Custom event name used by field-level "Learn more" to open the existing
 * contextual-help panel without duplicating it. Detail: `{ feature?: string }`.
 */
export const OPEN_CONTEXTUAL_HELP_EVENT = "conference-os:open-contextual-help";

export interface OpenContextualHelpDetail {
  /** Optional feature id from the route registry; falls back to the current path. */
  feature?: string;
}

/** Client-side request to open the contextual help panel (no-op on the server). */
export function requestOpenContextualHelp(feature?: string): void {
  if (typeof window === "undefined") return;
  const detail: OpenContextualHelpDetail = feature ? { feature } : {};
  window.dispatchEvent(new CustomEvent(OPEN_CONTEXTUAL_HELP_EVENT, { detail }));
}

export function helpHeadingId(heading: string): string {
  return heading
    .replace(/[`*_]/g, "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Deep-link into the central in-app manual for a contextual feature id. */
export function getManualHrefForFeature(feature: string): string | null {
  const entry = getContextualHelpByFeature(feature);
  if (!entry) return null;
  return `/help/${entry.guide}#${entry.section}`;
}

export interface HelpTocEntry {
  level: 1 | 2 | 3;
  /** Plain heading text (inline markdown markers stripped). */
  title: string;
  id: string;
}

/**
 * Build a table of contents from user-guide markdown headings (`#`–`###`).
 * Ids match `HelpDocument` anchors via `helpHeadingId`.
 */
export function extractHelpTableOfContents(markdown: string): HelpTocEntry[] {
  const entries: HelpTocEntry[] = [];
  for (const rawLine of markdown.trim().split("\n")) {
    const heading = /^(#{1,3})\s+(.+)$/.exec(rawLine.trim());
    if (!heading) continue;
    const level = heading[1].length as 1 | 2 | 3;
    const title = heading[2].replace(/[`*_]/g, "").trim();
    if (!title) continue;
    entries.push({
      level,
      title,
      id: helpHeadingId(heading[2]),
    });
  }
  return entries;
}

export function extractHelpSection(
  markdown: string,
  section: string,
): string | null {
  const lines = markdown.trim().split("\n");
  let start = -1;
  let headingLevel = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const heading = /^(#{1,3})\s+(.+)$/.exec(lines[index].trim());
    if (heading && helpHeadingId(heading[2]) === section) {
      start = index;
      headingLevel = heading[1].length;
      break;
    }
  }

  if (start === -1) return null;

  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    const heading = /^(#{1,3})\s+/.exec(lines[index].trim());
    if (heading && heading[1].length <= headingLevel) {
      end = index;
      break;
    }
  }

  return lines.slice(start, end).join("\n").trim();
}
