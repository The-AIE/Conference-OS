/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */
import "server-only";

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Canonical user-guide corpus for the in-app ConferenceOS manual (`/help`).
 *
 * Website sync (issue #275 / F-25): **out of scope as a pipeline in this
 * change.** When a future website publish step is built, use this export path:
 *
 * - **Source of truth:** `docs/user/*.md` files registered in `HELP_GUIDES`
 * - **Machine-readable index:** `GET /api/docs` (JSON guide list; `?guide=`
 *   for full markdown; `?feature=` for a contextual section)
 * - **Human manual:** `/help` (index + TOC) and `/help/[slug]` (rendered guide)
 *
 * Sync direction when implemented: **repo docs → ConferenceOS website**
 * (not the reverse). Do not invent a second copy of these guides on the site.
 */

export interface HelpGuideMetadata {
  slug: string;
  title: string;
  audience: string;
  summary: string;
  file: string;
}

export interface HelpGuide extends HelpGuideMetadata {
  content: string;
}

export const HELP_GUIDES = [
  {
    slug: "handbook",
    title: "User handbook",
    audience: "Everyone",
    summary:
      "Choose a role guide, understand event scope, and learn the common safety model.",
    file: "README.md",
  },
  {
    slug: "organizer",
    title: "Organizer guide",
    audience: "Event organizers",
    summary:
      "Create an event, publish its schedule, manage registrations, and operate event day.",
    file: "organizer.md",
  },
  {
    slug: "event-setup",
    title: "Event setup and publishing",
    audience: "Event organizers",
    summary:
      "Create an event, configure its public experience, tickets, policies, and signed-out launch checks.",
    file: "event-setup-how-to.md",
  },
  {
    slug: "program-operations",
    title: "Program, CFP, and content",
    audience: "Program teams",
    summary:
      "Run the CFP and review process, publish the schedule, and manage speaker, virtual, review, and recap content.",
    file: "program-how-to.md",
  },
  {
    slug: "audience-operations",
    title: "Audience, registration, and event day",
    audience: "Registration and event-day teams",
    summary:
      "Operate tickets, registration, segments, check-in, attendance, scholarships, volunteers, and media workflows.",
    file: "audience-operations-how-to.md",
  },
  {
    slug: "crm-partners-support",
    title: "CRM, partners, and support",
    audience: "Relationship and service teams",
    summary:
      "Use CRM, sponsorship, partner, vendor, and inbound support workflows without crossing event or consent boundaries.",
    file: "crm-partners-support-how-to.md",
  },
  {
    slug: "outreach-reporting",
    title: "Outreach, analytics, and reporting",
    audience: "Communications and reporting teams",
    summary:
      "Draft and verify outreach, create promotion assets, and interpret analytics, finance, traffic, and reports.",
    file: "outreach-reporting-how-to.md",
  },
  {
    slug: "operations-admin",
    title: "Operations and administration",
    audience: "Event and instance operators",
    summary:
      "Manage readiness, projects, integrations, access, data requests, Demo Mode, agents, and closeout.",
    file: "operations-admin-how-to.md",
  },
  {
    slug: "users-and-roles",
    title: "Users and roles",
    audience: "Site admins",
    summary:
      "See everyone with access, add organizers before they sign up, and change or remove site, event, and MCP access.",
    file: "users-and-roles.md",
  },
  {
    slug: "attendee",
    title: "Attendee guide",
    audience: "Attendees",
    summary:
      "Register, read event information, use the published schedule, and check in.",
    file: "attendee.md",
  },
  {
    slug: "speaker",
    title: "Speaker guide",
    audience: "Speakers and CFP submitters",
    summary: "Submit a proposal and understand the current speaker workflow.",
    file: "speaker.md",
  },
  {
    slug: "past-event-records",
    title: "We added you from a past event: how to update your details",
    audience: "Attendees and speakers",
    summary:
      "Sign in with the email we have, add and verify your other emails, and see which past records we link to your account.",
    file: "past-event-records.md",
  },
  {
    slug: "sponsor",
    title: "Sponsor guide",
    audience: "Sponsors",
    summary:
      "Review public sponsor information and use an organizer-provisioned sponsor portal.",
    file: "sponsor.md",
  },
  {
    slug: "reviewer",
    title: "CFP reviewer guide",
    audience: "CFP reviewers",
    summary:
      "Use the current reviewer entry point and score proposals without overstating the portal.",
    file: "reviewer.md",
  },
  {
    slug: "promoter",
    title: "Promoter guide",
    audience: "Event promoters",
    summary:
      "Use the current promoter entry point and handle shared event reports safely.",
    file: "promoter.md",
  },
  {
    slug: "staff",
    title: "Check-in staff guide",
    audience: "Onsite check-in staff",
    summary:
      "Use the narrow check-in surface and handle common onsite exceptions safely.",
    file: "staff.md",
  },
  {
    slug: "volunteer",
    title: "Volunteer guide",
    audience: "Event volunteers",
    summary:
      "Find an opportunity, submit a signup, and prepare for an assigned shift.",
    file: "volunteer.md",
  },
  {
    slug: "self-hosting",
    title: "Self-hosting guide",
    audience: "Deployment operators",
    summary:
      "Configure a safe installation and understand the current database and integration gates.",
    file: "self-hosting.md",
  },
  {
    slug: "using-agents",
    title: "Using AI agents",
    audience: "Event operators",
    summary:
      "Connect an event-scoped agent whose read and write tools are bounded by its role.",
    file: "using-agents.md",
  },
] as const satisfies readonly HelpGuideMetadata[];

export type HelpGuideSlug = (typeof HELP_GUIDES)[number]["slug"];

export function getHelpGuideMetadata(slug: string): HelpGuideMetadata | null {
  return HELP_GUIDES.find((guide) => guide.slug === slug) ?? null;
}

function userDocsDir(): string {
  return path.join(process.cwd(), "docs", "user");
}

export async function readHelpGuide(slug: string): Promise<HelpGuide | null> {
  const guide = getHelpGuideMetadata(slug);
  if (!guide) return null;

  const content = await readFile(path.join(userDocsDir(), guide.file), "utf8");
  return { ...guide, content };
}

/**
 * Files under `docs/user/*.md` that are not registered in `HELP_GUIDES`.
 * Used as a coverage guard so new guides stay linked from the central manual.
 */
export async function listUnregisteredUserGuideFiles(): Promise<string[]> {
  const registered = new Set<string>(HELP_GUIDES.map((guide) => guide.file));
  const entries = await readdir(userDocsDir());
  return entries
    .filter((name) => name.endsWith(".md"))
    .filter((name) => !registered.has(name))
    .sort();
}
