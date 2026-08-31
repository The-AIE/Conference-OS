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
  | "sponsor"
  | "reviewer"
  | "promoter"
  | "staff"
  | "volunteer"
  | "self-hosting"
  | "using-agents";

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

/**
 * Keep the most-specific routes first. The registry intentionally covers the
 * shared feature families rather than individual event slugs or record IDs.
 */
const CONTEXTUAL_HELP_ROUTES: readonly ContextualHelpRoute[] = [
  route(/^\/organizer\/(?:events(?:\/new)?|venues)$/, {
    feature: "organizer-setup",
    title: "Event setup help",
    guide: "event-setup",
    section: "create-an-event",
  }),
  route(/^\/organizer\/events\/[^/]+\/settings(?:\/|$)/, {
    feature: "event-settings",
    title: "Event settings help",
    guide: "event-setup",
    section: "configure-event-details-and-visibility",
  }),
  route(/^\/organizer\/events\/[^/]+\/(?:schedule|cfp|reviews)(?:\/|$)/, {
    feature: "event-program",
    title: "Program and CFP help",
    guide: "program-operations",
    section: "understand-how-the-program-workflow-works",
  }),
  route(
    /^\/organizer\/events\/[^/]+\/(?:tickets|registrations|discount-codes|checkin|scholarships|attendance|invites|segments|volunteers|media|media-partners)(?:\/|$)/,
    {
      feature: "event-operations",
      title: "Registration and event-day help",
      guide: "audience-operations",
      section: "understand-the-audience-records",
    },
  ),
  route(/^\/organizer\/events\/[^/]+\/virtual(?:\/|$)/, {
    feature: "event-virtual",
    title: "Virtual sessions help",
    guide: "program-operations",
    section: "run-link-only-virtual-sessions",
  }),
  route(/^\/organizer\/events\/[^/]+\/(?:messaging|esp)(?:\/|$)/, {
    feature: "event-integrations",
    title: "Messaging and integrations help",
    guide: "outreach-reporting",
    section: "draft-an-email-or-sms-broadcast",
  }),
  route(
    /^\/organizer\/events\/[^/]+\/(?:sponsorship|crm|community-partners|vendors|lead-capture|support)(?:\/|$)/,
    {
      feature: "event-sponsorship",
      title: "CRM, partner, and support help",
      guide: "crm-partners-support",
      section: "understand-how-crm-composition-works",
    },
  ),
  route(
    /^\/organizer\/events\/[^/]+\/(?:analytics|traffic|revenue|expenses|promotions|moderation|reports)(?:\/|$)/,
    {
      feature: "event-readiness",
      title: "Outreach and reporting help",
      guide: "outreach-reporting",
      section: "understand-the-outreach-boundaries",
    },
  ),
  route(/^\/organizer\/events\/[^/]+\/activity(?:\/|$)/, {
    feature: "event-activity",
    title: "Activity feed help",
    guide: "outreach-reporting",
    section: "use-the-activity-feed-for-operational-awareness",
  }),
  route(
    /^\/organizer\/events\/[^/]+\/(?:projects|navigation|integrations|ce-readiness)(?:\/|$)/,
    {
      feature: "event-administration",
      title: "Event operations help",
      guide: "operations-admin",
      section: "understand-event-and-site-scope",
    },
  ),
  route(
    /^\/organizer\/events\/[^/]+\/(?:offsite-events|speaker-cards|pull-quotes|recap)(?:\/|$)/,
    {
      feature: "event-program-content",
      title: "Program content help",
      guide: "program-operations",
      section: "understand-how-the-program-workflow-works",
    },
  ),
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
    feature: "attendee-account",
    title: "Attendee account help",
    guide: "attendee",
    section: "profile-and-account",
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
    )?.entry ?? null
  );
}

/** Every unique contextual-help contract, exposed for completeness tests. */
export function listContextualHelpEntries(): readonly ContextualHelpEntry[] {
  return CONTEXTUAL_HELP_ROUTES.map(({ entry }) => entry);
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
