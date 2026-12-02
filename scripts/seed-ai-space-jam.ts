import { createPrismaClient } from "@/lib/prisma-factory";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Self-contained sample demo seeder: `AI Space Jam` (slug `ai-space-jam`).
 *
 * Creates the event if missing; if it already exists, clears ONLY that event's
 * children (scoped to its id) and repopulates. Money is integer cents.
 *
 * Theme: playful space vibe + the meta angle that AI and autonomous agents
 * are the best way to run an event (on-brand for ConferenceOS). All content
 * is original and fictional — no real brands, products, people, or trademarked
 * characters/franchises (including no Warner Bros / Looney Tunes imagery).
 *
 * Populates: tracks, sessions/speakers, tickets, iconic 14-sponsor lineup,
 * event-scoped BoothSpace expo-floor inventory (#1798), structured vendors
 * (#738 / #362) linked to expense items, expenses, registrations (including
 * one paid GroupOrder with mixed claimed/unclaimed seats), scholarships,
 * volunteers, session signups, CFP submissions (+ scores on UNDER_REVIEW),
 * session reviews, conference-level EventReview social proof, event-scoped
 * EventMember ACL (OWNER/ADMIN/REVIEWER), media credentials (#791) and
 * media-partner applications (#1248), a Sponsors-queue SupportCase plus the
 * shared UnroutedInboundEmail row for the cross-event Sponsors inbox
 * (#1798 / #1745), a Production Hub project generated from the single-track
 * Playbook plus a handful of live follow-up tasks (#1798), VirtualSession
 * rows on existing keynote/high-profile sessions, inert Broadcast /
 * BroadcastRecipient campaign examples, attendee directory profiles (#1798,
 * flag-gated), and a handful of OrgPartnerContact rows on existing sponsors.
 *
 * HARD SAFETY
 * ───────────
 * - Only ever creates/populates the event with slug `ai-space-jam`.
 * - Every deleteMany / create for event children is filtered to THAT event id.
 * - Never touches any event other than `ai-space-jam`.
 * - Never deletes global Sponsor or Venue rows used by other events.
 * - No unscoped deleteMany.
 * - Refuses every protected Production database host with no override.
 * - Requires DEMO_DATABASE_HOST_MARKER to match the dedicated demo endpoint,
 *   which prevents accidentally seeding the shared PR-preview database.
 *
 * Usage (operator-run only — agents must NOT execute this against a DB):
 *   DEMO_DATABASE_HOST_MARKER="ep-demo-fingerprint" \
 *     DATABASE_URL="..." npx tsx scripts/seed-ai-space-jam.ts
 */

import {
  Prisma,
  type PrismaClient,
  type CfpStatus,
  type DirectoryContactPolicy,
  type OrgPartnerContactRole,
  type ScholarshipCategory,
  type SessionType,
  type TalkFormat,
  type TalkLevel,
} from "@prisma/client";
import { mergeEventFeatures } from "../src/lib/event-features";
import { matchesProtectedDatabaseHost } from "../src/lib/protected-database-hosts";
import {
  assertSeedSpeakerCompanyAllowed,
  assertSeedTicketTypeAllowed,
} from "../src/lib/seed-fixture-guards";
import { applyDiscountCents } from "../src/lib/ticket-price";
import {
  anchorUtcMidnight,
  buildAnchoredPlaybookPlan,
  parseProjectTemplateItems,
} from "../src/lib/project-template-core";
import { ALL_CURATED_PROJECT_TEMPLATES } from "../src/lib/project-template-defaults";
import { makeSeedBatch } from "./seed-batch";
import { isMainModule } from "./lib/is-main.mjs";
import { seedAiSpaceJamSponsorsInbox } from "./lib/seed-sponsors-inbox";

/**
 * Non-secret endpoint fingerprint that must match the dedicated demo Neon
 * hostname before this destructive, event-scoped refresh may run.
 */
export const DEMO_DATABASE_HOST_MARKER_ENV =
  "DEMO_DATABASE_HOST_MARKER" as const;

/**
 * Validate the operator-selected database before Prisma is constructed.
 *
 * This seeder intentionally has no SEED_FORCE escape hatch: AI Space Jam is a
 * shop-window fixture, so there is never a valid reason to refresh it against
 * Production. Requiring the documented demo endpoint fingerprint also prevents
 * an accidental refresh of the shared PR-preview database.
 */
export function validateAiSpaceJamSeedTarget(
  databaseUrl: string | undefined,
  expectedDemoHostMarker: string | undefined,
): string | null {
  if (!databaseUrl?.trim()) {
    return "DATABASE_URL is not set";
  }

  let hostname: string;
  try {
    hostname = new URL(databaseUrl).hostname.toLowerCase();
  } catch {
    return "DATABASE_URL is not a valid URL";
  }

  if (matchesProtectedDatabaseHost(hostname)) {
    return `refuses protected Production database host (${hostname})`;
  }

  const marker = expectedDemoHostMarker?.trim().toLowerCase();
  if (!marker) {
    return `${DEMO_DATABASE_HOST_MARKER_ENV} is not set; use the dedicated demo endpoint fingerprint from docs/DEPLOYMENT.md`;
  }
  if (!/^ep-[a-z0-9-]+$/.test(marker)) {
    return `${DEMO_DATABASE_HOST_MARKER_ENV} must be an endpoint fingerprint such as ep-example (not a URL or connection string)`;
  }
  const endpointLabel = hostname.split(".")[0] ?? "";
  if (endpointLabel !== `${marker}-pooler`) {
    return `database host (${hostname}) is not the pooled dedicated demo endpoint (${marker}-pooler)`;
  }

  return null;
}

export function assertAiSpaceJamSeedTarget(
  databaseUrl: string | undefined = process.env.DATABASE_URL,
  expectedDemoHostMarker: string | undefined =
    process.env.DEMO_DATABASE_HOST_MARKER,
): void {
  const error = validateAiSpaceJamSeedTarget(
    databaseUrl,
    expectedDemoHostMarker,
  );
  if (error) {
    throw new Error(`AI Space Jam seed target refused: ${error}.`);
  }
}

const EVENT_SLUG = "ai-space-jam" as const;
// Slug stays `ai-space-jam` — it is linked from docs, tests and prod URLs, and
// the year belongs in the display name, not the permalink.
const EVENT_NAME = "AI Space Jam 2027";
// #918: event public surfaces use the standing brand lockup (not the
// generated /events/ai-space-jam/logo.svg route). Homepage cards read
// Event.bannerUrl as the per-event feature image.
const EVENT_LOGO_URL = "/brand/space-jam-lockup.svg";
const EVENT_FEATURE_IMAGE_URL = "/events/ai-space-jam/feature.webp";

// Jun 15–16 2027 (America/New_York; EDT = UTC-4)
const DAY1 = "2027-06-15";
const DAY2 = "2027-06-16";

function et(day: string, hhmm: string): Date {
  // hhmm like "09:00" or "14:30" — Eastern Daylight Time (UTC-4) for June 2027
  return new Date(`${day}T${hhmm}:00-04:00`);
}

function slugify(title: string): string {
  return `ai-space-jam-${title}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

/**
 * Hand-directed painted portraits under public/avatars/space-jam/, keyed by a
 * kebab-case slug of the person's full name. Briefs and the locked style spec
 * live in scripts/space-jam-portrait-briefs.json; scripts/
 * process-space-jam-portraits.mjs turns raw renders into the committed webp.
 *
 * Anyone added to the demo cast without a matching portrait FAILS THE SEED
 * (2026-07-27, Mark): the old DiceBear fallback was silent, so a slug typo
 * looked like "the art didn't work", and placeholder robots kept leaking
 * into demo databases and onto the homepage marquee. In-repo painted assets
 * are the only permitted source — paint the portrait (or fix the slug)
 * before growing the cast.
 *
 * Adding a cast member: docs/runbooks/space-jam-demo-assets.md
 */
function portraitSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

const PORTRAIT_SLUGS = new Set([
  // Speakers
  "dr-nebula-vex",
  "cmdr-quasar-lune",
  "prof-comet-ashford",
  "capt-solara-mink",
  "zeno-pulsar",
  "lyra-kest",
  "orion-vale",
  "dr-nova-helix",
  "atlas-rinn",
  "mira-quill",
  "juno-drift",
  "pax-ellara",
  "rio-celeste",
  "vex-andromeda",
  "iris-kalu",
  "titan-brooks",
  // Attendees
  "aria-kepler",
  "bo-tsiolkovsky",
  "cyra-valles",
  "dex-mare",
  "elara-sagan",
  "finn-apogee",
  "gia-rille",
  "hux-perigee",
  // Scholarship recipients
  "ivy-corona",
  "jules-transit",
  "kira-apsis",
  "lex-umbra",
  // Profile-testing registrant cohort
  "pip-nova",
  "jax-helix",
  "remy-drift",
  "sable-orbit",
  "tessa-quark",
  "odo-marsh",
  "wren-callisto",
  "bexx-torro",
  "sol-ferrier",
  "nia-ostrom",
  "kip-halberd",
  "vala-reyes",
  "grum-tock",
  "echo-lindqvist",
  "tam-osei",
]);

function speakerPhotoUrl(name: string): string {
  const slug = portraitSlug(name);
  if (PORTRAIT_SLUGS.has(slug)) {
    return `/avatars/space-jam/${slug}.webp`;
  }
  throw new Error(
    `No painted portrait for "${name}" (expected public/avatars/space-jam/${slug}.webp). ` +
      `DiceBear placeholders are banned from seeds — add the portrait per ` +
      `docs/runbooks/space-jam-demo-assets.md, or fix the slug.`
  );
}

/**
 * Lenient variant for casts that legitimately outgrow the portrait set —
 * CFP submitters include walk-on characters who never reach a public
 * surface. Unmapped names store null (the UI renders initials), never a
 * placeholder service URL.
 */
function speakerPhotoUrlOrNull(name: string): string | null {
  const slug = portraitSlug(name);
  return PORTRAIT_SLUGS.has(slug) ? `/avatars/space-jam/${slug}.webp` : null;
}

/**
 * Media + community partner lockups under public/partners/space-jam/ (#836).
 * Same rule as sponsors: committed asset or null, never a placeholder
 * service. Background-removed PNGs, so they sit on the light Partners page
 * and survive the homepage marquee's invert filter alike.
 */
const PARTNER_LOGO_SLUGS = new Set([
  "orbital-dispatch",
  "vacuum-weekly",
  "downlink-media",
  "low-earth-orbit-society",
  "women-in-orbital-systems",
  "cargo-ops-collective",
  "station-builders-guild",
]);

function partnerLogoUrl(companyName: string): string | null {
  const slug = companyName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return PARTNER_LOGO_SLUGS.has(slug)
    ? `/partners/space-jam/${slug}.png`
    : null;
}

/** Free partner tiers. The NAME is the kind — see PARTNER_TIER_NAME (#836). */
const PARTNER_TIERS: Array<{
  name: string;
  description: string;
  displayOrder: number;
}> = [
  {
    name: "Media Partner",
    description:
      "Publications and shows covering the event: logo placement on the public Partners page.",
    displayOrder: 900,
  },
  {
    name: "Community Partner",
    description:
      "Free community partnerships: logo on the public event site and a scholarship free-pass quota.",
    displayOrder: 910,
  },
];

const PARTNERS: Array<{
  companyName: string;
  tierName: string;
  description: string;
  website: string;
  contactName: string;
  contactEmail: string;
}> = [
  {
    companyName: "Orbital Dispatch",
    tierName: "Media Partner",
    description:
      "Daily newsletter covering orbital operations, launch cadence, and the people who run them.",
    website: "https://orbital-dispatch.example.invalid",
    contactName: "Nell Ferris",
    contactEmail: "desk@orbital-dispatch.example.invalid",
  },
  {
    companyName: "Vacuum Weekly",
    tierName: "Media Partner",
    description:
      "Engineering trade magazine for hard-vacuum systems, thermal design, and life support.",
    website: "https://vacuum-weekly.example.invalid",
    contactName: "Ira Solvang",
    contactEmail: "editors@vacuum-weekly.example.invalid",
  },
  {
    companyName: "Downlink Media",
    tierName: "Media Partner",
    description:
      "Podcast network recording long-form interviews with operators, on site, all week.",
    website: "https://downlink.example.invalid",
    contactName: "Rhea Okonkwo",
    contactEmail: "shows@downlink.example.invalid",
  },
  {
    companyName: "Low Earth Orbit Society",
    tierName: "Community Partner",
    description:
      "Volunteer society running local chapters, study groups, and public observation nights.",
    website: "https://leo-society.example.invalid",
    contactName: "Bo Aitken",
    contactEmail: "chapters@leo-society.example.invalid",
  },
  {
    companyName: "Women in Orbital Systems",
    tierName: "Community Partner",
    description:
      "Professional network with a mentorship track and a conference travel-grant fund.",
    website: "https://women-orbital.example.invalid",
    contactName: "Priya Sandoval",
    contactEmail: "mentors@women-orbital.example.invalid",
  },
  {
    companyName: "Cargo Ops Collective",
    tierName: "Community Partner",
    description:
      "Practitioner group for manifest, stowage, and late-kit sequencing — meets between missions.",
    website: "https://cargo-ops.example.invalid",
    contactName: "Dane Whitlock",
    contactEmail: "hello@cargo-ops.example.invalid",
  },
  {
    companyName: "Station Builders Guild",
    tierName: "Community Partner",
    description:
      "Maker guild teaching module fabrication and repair to anyone who turns up with a question.",
    website: "https://station-builders.example.invalid",
    contactName: "Yuki Ferrar",
    contactEmail: "guild@station-builders.example.invalid",
  },
];

/**
 * Hand-designed logo lockups under public/sponsors/space-jam/ (see
 * scripts/generate-space-jam-sponsor-logos.mjs), keyed by the same slug
 * as the SVG filename. Unknown sponsors store null — public surfaces use
 * resolvePublicSponsorLogoUrl (#718) for hand marks / company-name wordmarks.
 * Never seed DiceBear geometric placeholders into logoUrl.
 */
const HAND_DESIGNED_SPONSOR_LOGO_SLUGS = new Set([
  "mars-colonization-project",
  "helios-dynamics",
  "kepler-intelligence",
  "zenith-aerospace",
  "nova-foundry",
  "parsec-ventures",
  "cygnus-robotics",
  "aether-compute",
  "redshift-research",
  "meridian-space-systems",
  "orbital-freight-co",
  "andromeda-galaxy-chamber-of-commerce",
  "the-europa-institute",
  "starbound-collective",
]);

function sponsorLogoSlug(companyName: string): string {
  return companyName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function sponsorLogoUrl(companyName: string): string | null {
  const slug = sponsorLogoSlug(companyName);
  if (HAND_DESIGNED_SPONSOR_LOGO_SLUGS.has(slug)) {
    return `/sponsors/space-jam/${slug}.svg`;
  }
  return null;
}

// ─── Track catalog ─────────────────────────────────────────

const TRACKS: Array<{
  name: string;
  description: string;
  color: string;
}> = [
  {
    name: "Agentic Operations",
    description:
      "Autonomous agents that run check-in, scheduling, and day-of ops without the chaos tax.",
    color: "#307FE2",
  },
  {
    name: "Autonomous Logistics",
    description:
      "Badge lines, booth freight, room flips, and catering timing — orchestrated by agent swarms.",
    color: "#7C3AED",
  },
  {
    name: "Robo-Concierge",
    description:
      "Attendee-facing agents: recommendations, wayfinding, VIP care, and the polite escalation path.",
    color: "#EF8B39",
  },
  {
    name: "Mission Control (Ops)",
    description:
      "How organizers actually supervise agent fleets: dashboards, veto points, and incident response.",
    color: "#F59E0B",
  },
  {
    name: "Launchpad (Startups)",
    description:
      "Early-stage tools for agent-run events: pitches, traction stories, and hard lessons from the floor.",
    color: "#10B981",
  },
  {
    name: "Astro-Ethics",
    description:
      "Consent, bias, and accountability when autonomous systems make event decisions at scale.",
    color: "#EC4899",
  },
];

// ─── Speakers (fictional — original names only) ────────────

type Speaker = {
  name: string;
  title: string;
  company: string;
  bio: string;
  xHandle?: string;
  linkedinUrl?: string;
};

const SPEAKERS: Record<string, Speaker> = {
  nebula: {
    name: "Dr. Nebula Vex",
    title: "Chief Agent Architect",
    company: "Orbit Desk Systems",
    bio: "Designs multi-agent stacks that check people in faster than a coffee line and still know when to page a human. Former ops lead who got tired of radios.",
    xHandle: "@NebulaVex",
    linkedinUrl: "https://example.org/profiles/nebula-vex-demo",
  },
  quasar: {
    name: "Cmdr. Quasar Lune",
    title: "Mission Ops Director (ret.)",
    company: "Horizon Event Corps",
    bio: "Ran three mega-conferences with radios, spreadsheets, and grit. Now teaches agent swarms to do the boring half so humans keep the judgment calls.",
    xHandle: "@CmdrQuasarLune",
    linkedinUrl: "https://example.org/profiles/quasar-lune-demo",
  },
  comet: {
    name: "Prof. Comet Ashford",
    title: "Chair of Autonomous Systems",
    company: "Kepler Institute of Coordination",
    bio: "Wrote the playbook on bounded autonomy for logistics. Insists every agent needs a kill switch and a paper trail.",
    xHandle: "@CometAshford",
  },
  solara: {
    name: "Capt. Solara Mink",
    title: "Flight Director, Live Events",
    company: "Mission Control Events",
    bio: "Runs day-of sims where every room flips late and the keynote mic dies. Cheerfully ruthless about escalation trees.",
    xHandle: "@FlightSolara",
    linkedinUrl: "https://example.org/profiles/solara-mink-demo",
  },
  zeno: {
    name: "Zeno Pulsar",
    title: "Founder & CEO",
    company: "Stellar Dynamics",
    bio: "Built an agent that booked 400 speakers from a messy CRM and a polite email voice. Still apologizes to the humans it looped.",
    xHandle: "@ZenoPulsar",
    linkedinUrl: "https://example.org/profiles/zeno-pulsar-demo",
  },
  lyra: {
    name: "Lyra Kest",
    title: "VP of Guest Experience",
    company: "Robo-Concierge Labs",
    bio: "Ships concierge agents that answer 'where is lunch' without sounding like a FAQ PDF. Soft tone, hard SLAs.",
    xHandle: "@LyraKest",
  },
  orion: {
    name: "Orion Vale",
    title: "Principal Engineer, Logistics Mesh",
    company: "Orbital Freight Co",
    bio: "Turns booth crates, badge stock, and late trucks into a plan agents can renegotiate when the loading dock lies.",
    linkedinUrl: "https://example.org/profiles/orion-vale-demo",
  },
  nova: {
    name: "Dr. Nova Helix",
    title: "Ethics & Policy Lead",
    company: "Outer Commons Institute",
    bio: "Writes the rules for event agents that remember attendee preferences without becoming surveillance cosplay.",
    xHandle: "@NovaHelix",
  },
  atlas: {
    name: "Atlas Rinn",
    title: "General Partner",
    company: "Apollo Ventures",
    bio: "Funds the unsexy glue layer of event AI: inventory, check-in, and the ops tools that never make keynotes.",
    xHandle: "@AtlasRinn",
    linkedinUrl: "https://example.org/profiles/atlas-rinn-demo",
  },
  mira: {
    name: "Mira Quill",
    title: "Head of Scheduling Agents",
    company: "Nebula Compute",
    bio: "Zero-touch room assignment for people who still fight over 2 p.m. slots. Humans approve; agents do the sudoku.",
    linkedinUrl: "https://example.org/profiles/mira-quill-demo",
  },
  juno: {
    name: "Juno Drift",
    title: "CTO",
    company: "Cosmos Cloud",
    bio: "Telemetry for live events: session heat, queue depth, and agent decision logs that ops can actually read.",
    xHandle: "@JunoDrift",
  },
  pax: {
    name: "Pax Ellara",
    title: "Founder",
    company: "Launchpad Nine",
    bio: "Two event-tech startups, one spectacular badge-printer fire drill, endless demos of agents that almost worked.",
    xHandle: "@PaxEllara",
  },
  rio: {
    name: "Rio Celeste",
    title: "Director of Reliability",
    company: "Aether Ops",
    bio: "Believes every conference is a distributed system with stage fright and a catering dependency.",
    linkedinUrl: "https://example.org/profiles/rio-celeste-demo",
  },
  vex: {
    name: "Vex Andromeda",
    title: "Staff Research Engineer",
    company: "Mission Control Events",
    bio: "Trains agentic planners that renegotiate the run-of-show when the universe refuses the Gantt chart.",
    xHandle: "@VexAndromeda",
  },
  iris: {
    name: "Iris Kalu",
    title: "Product Lead, Attendee Agents",
    company: "Orbit Desk Systems",
    bio: "Designs chat UIs for people in a hurry, on Wi-Fi that is lying, and slightly lost between ballrooms.",
    linkedinUrl: "https://example.org/profiles/iris-kalu-demo",
  },
  titan: {
    name: "Titan Brooks",
    title: "CEO",
    company: "Ringside Analytics",
    bio: "Turns post-event retrospectives into decision intelligence without the blame theater.",
    xHandle: "@TitanBrooks",
  },
};

// ─── Session blueprints ────────────────────────────────────

type SessionBlueprint = {
  track: string;
  title: string;
  description: string;
  speakerKey: keyof typeof SPEAKERS;
  coSpeakers?: Array<keyof typeof SPEAKERS>;
  sessionType: SessionType;
  day: typeof DAY1 | typeof DAY2;
  start: string;
  end: string;
  tags?: string[];
  /**
   * Pin this session to a room by name instead of letting the round-robin
   * assign one. Used for the offsite reception, which is the only thing in the
   * demo that happens at a venue other than the event's own — worth having,
   * because a schedule where every session shares one venue never exercises
   * the cross-venue path.
   */
  roomName?: string;
};

/**
 * Room the day-one reception is held in, over at the offsite venue. Declared
 * here rather than beside resolveOffsiteVenue() because SESSIONS references it
 * at module-eval time.
 */
const OFFSITE_RECEPTION_ROOM = "The Improbability Lounge";

const SESSIONS: SessionBlueprint[] = [
  // ── Agentic Operations ──
  {
    track: "Agentic Operations",
    title: "Opening Keynote: Let the Agents Run Check-In",
    description:
      "Dr. Nebula Vex maps a two-day event run by bounded agents — badge print, queue balance, and VIP exceptions — with humans keeping the judgment calls. Expect trade-offs, not sci-fi varnish.",
    speakerKey: "nebula",
    sessionType: "KEYNOTE",
    day: DAY1,
    start: "09:00",
    end: "10:00",
    tags: ["keynote", "check-in", "agents"],
  },
  {
    track: "Agentic Operations",
    title: "Zero-Touch Scheduling with Autonomous Agents",
    description:
      "Mira Quill walks through room assignment, speaker constraints, and conflict resolution when agents draft the grid and organizers only approve the deltas.",
    speakerKey: "mira",
    sessionType: "TALK",
    day: DAY1,
    start: "10:30",
    end: "11:15",
    tags: ["scheduling", "agents"],
  },
  {
    track: "Agentic Operations",
    title: "My AI Co-Pilot Booked 400 Speakers",
    description:
      "Zeno Pulsar on CRM chaos, polite outreach loops, and the guardrails that kept an agent from emailing the same keynote twelve times.",
    speakerKey: "zeno",
    sessionType: "TALK",
    day: DAY1,
    start: "13:30",
    end: "14:15",
    tags: ["speakers", "outreach"],
  },
  {
    track: "Agentic Operations",
    title: "Lightning: Kill Switches for Day-Of Agents",
    description:
      "Ten minutes on emergency stops, freeze modes, and how to pause a swarm without freezing the whole show.",
    speakerKey: "comet",
    sessionType: "LIGHTNING",
    day: DAY1,
    start: "14:30",
    end: "14:40",
    tags: ["lightning", "safety"],
  },
  {
    track: "Agentic Operations",
    title: "Panel: Who Approves When the Agent Is Faster?",
    description:
      "Ops directors and architects debate authority, latency, and when a human must still tap Approve on a schedule change mid-keynote.",
    speakerKey: "solara",
    coSpeakers: ["nebula", "mira", "nova"],
    sessionType: "PANEL",
    day: DAY2,
    start: "10:30",
    end: "11:30",
    tags: ["panel", "ops", "governance"],
  },
  {
    track: "Agentic Operations",
    title: "Attendee Agents That Survive Bad Wi-Fi",
    description:
      "Interface patterns for chat and voice agents when the venue network is a rumor and people are late for panels.",
    speakerKey: "iris",
    sessionType: "TALK",
    day: DAY2,
    start: "13:30",
    end: "14:15",
    tags: ["ux", "attendees"],
  },

  // ── Autonomous Logistics ──
  {
    track: "Autonomous Logistics",
    title: "Dock-to-Booth: Agents That Move the Freight",
    description:
      "Orion Vale on loading-dock truth, crate telemetry, and agents that re-sequence booth build when a truck is three hours late.",
    speakerKey: "orion",
    sessionType: "TALK",
    day: DAY1,
    start: "10:30",
    end: "11:15",
    tags: ["logistics", "expo"],
  },
  {
    track: "Autonomous Logistics",
    title: "Room Flips Without the Radio Panic",
    description:
      "How agent crews coordinate chairs, AV resets, and catering handoffs between back-to-back sessions.",
    speakerKey: "rio",
    sessionType: "TALK",
    day: DAY1,
    start: "11:30",
    end: "12:15",
    tags: ["ops", "rooms"],
  },
  {
    track: "Autonomous Logistics",
    title: "Lightning: Badge Stock That Forecasts Itself",
    description:
      "A rapid model for predicting printer jams, lanyard shortages, and the moment you need another roll of PVC.",
    speakerKey: "titan",
    sessionType: "LIGHTNING",
    day: DAY1,
    start: "14:30",
    end: "14:40",
    tags: ["lightning", "check-in"],
  },
  {
    track: "Autonomous Logistics",
    title: "Panel: Ground Truth When Sensors Lie",
    description:
      "Operators wrestle with bad occupancy sensors, phantom queues, and whose dashboard is source of truth on the floor.",
    speakerKey: "orion",
    coSpeakers: ["rio", "solara", "juno"],
    sessionType: "PANEL",
    day: DAY2,
    start: "09:00",
    end: "10:00",
    tags: ["panel", "data-quality"],
  },
  {
    track: "Autonomous Logistics",
    title: "Retrospectives as Logistics Intelligence",
    description:
      "How to mine post-event notes for patterns without turning every late truck into a blame spreadsheet.",
    speakerKey: "titan",
    sessionType: "TALK",
    day: DAY2,
    start: "11:30",
    end: "12:15",
    tags: ["analytics", "ops"],
  },

  // ── Robo-Concierge ──
  {
    track: "Robo-Concierge",
    title: "The Robo-Concierge",
    description:
      "Lyra Kest demos an attendee-facing agent that handles wayfinding, meal prefs, and VIP care — with a human handoff that does not feel like a ticket queue.",
    speakerKey: "lyra",
    sessionType: "TALK",
    day: DAY1,
    start: "10:30",
    end: "11:15",
    tags: ["concierge", "attendees"],
  },
  {
    track: "Robo-Concierge",
    title: "Recommendations Without Creepy Personalization",
    description:
      "Session suggestions that respect privacy, consent, and the fact that not every attendee wants a stalker bot.",
    speakerKey: "iris",
    coSpeakers: ["nova"],
    sessionType: "TALK",
    day: DAY1,
    start: "13:30",
    end: "14:15",
    tags: ["personalization", "privacy"],
  },
  {
    track: "Robo-Concierge",
    title: "Keynote: Polite Agents, Hard SLAs",
    description:
      "Cmdr. Quasar Lune on training, tone, and why the best guest-experience agent is the one staff can override without a PhD.",
    speakerKey: "quasar",
    sessionType: "KEYNOTE",
    day: DAY2,
    start: "09:00",
    end: "10:00",
    tags: ["keynote", "guest-experience"],
  },
  {
    track: "Robo-Concierge",
    title: "Lightning: Five Phrases Agents Should Never Say",
    description:
      "A rapid-fire list of robotic apologies that make attendees angrier — and what to say instead.",
    speakerKey: "lyra",
    sessionType: "LIGHTNING",
    day: DAY2,
    start: "14:30",
    end: "14:40",
    tags: ["lightning", "ux"],
  },
  {
    track: "Robo-Concierge",
    title: "Panel: When the Concierge Agent Is Wrong",
    description:
      "Liability, logging, and cultural norms when a guest agent sends someone to the wrong ballroom — or worse.",
    speakerKey: "lyra",
    coSpeakers: ["nova", "quasar", "iris"],
    sessionType: "PANEL",
    day: DAY2,
    start: "13:30",
    end: "14:15",
    tags: ["panel", "ethics", "concierge"],
  },

  // ── Mission Control (Ops) ──
  {
    track: "Mission Control (Ops)",
    title: "Mission Control: an Agent Swarm for Event Ops",
    description:
      "Capt. Solara Mink runs a live walkthrough of multi-fault day-of scenarios and how agent fleets should escalate — not narrate — under pressure.",
    speakerKey: "solara",
    sessionType: "TALK",
    day: DAY1,
    start: "10:30",
    end: "11:15",
    tags: ["ops", "swarm", "mission-control"],
  },
  {
    track: "Mission Control (Ops)",
    title: "Reliability for Events with Stage Fright",
    description:
      "Rio Celeste on SRE culture applied to live programs: error budgets, on-call, and the myth of a perfect run-of-show.",
    speakerKey: "rio",
    sessionType: "TALK",
    day: DAY1,
    start: "13:30",
    end: "14:15",
    tags: ["sre", "reliability"],
  },
  {
    track: "Mission Control (Ops)",
    title: "Lightning: The 3 a.m. Dashboard That Lies Politely",
    description:
      "How to design ops consoles that surface uncertainty instead of false confidence during load-in.",
    speakerKey: "solara",
    sessionType: "LIGHTNING",
    day: DAY1,
    start: "14:45",
    end: "14:55",
    tags: ["lightning", "ux"],
  },
  {
    track: "Mission Control (Ops)",
    title: "Agentic Planners vs. the Gantt Chart Universe",
    description:
      "Vex Andromeda shows planners that renegotiate timelines when the universe refuses the original plan — with humans still in the approval loop.",
    speakerKey: "vex",
    sessionType: "TALK",
    day: DAY2,
    start: "10:30",
    end: "11:15",
    tags: ["planning", "agents"],
  },
  {
    track: "Mission Control (Ops)",
    title: "Panel: Cost Curves, Chaos, and Crew Rest",
    description:
      "How programs balance schedule pressure, budget, and human factors when AI promises 'efficiency' on the ops floor.",
    speakerKey: "rio",
    coSpeakers: ["solara", "quasar", "atlas"],
    sessionType: "PANEL",
    day: DAY2,
    start: "13:30",
    end: "14:15",
    tags: ["panel", "ops", "cost"],
  },

  // ── Launchpad (Startups) ──
  {
    track: "Launchpad (Startups)",
    title: "Pitching Event Agents Without the Rocket Emoji",
    description:
      "Pax Ellara on narrative discipline: how to sell hard ops infrastructure when investors want a fully autonomous conference by Q3.",
    speakerKey: "pax",
    sessionType: "TALK",
    day: DAY1,
    start: "10:30",
    end: "11:15",
    tags: ["startups", "fundraising"],
  },
  {
    track: "Launchpad (Startups)",
    title: "What VCs Fund When the Demo Is a Spreadsheet",
    description:
      "Atlas Rinn on unsexy inventory, check-in, and glue startups that never make keynote slides — but win the organizer contracts.",
    speakerKey: "atlas",
    sessionType: "TALK",
    day: DAY1,
    start: "11:30",
    end: "12:15",
    tags: ["vc", "infrastructure"],
  },
  {
    track: "Launchpad (Startups)",
    title: "Lightning: Two Exits, One Badge Fire Drill",
    description:
      "A five-minute autopsy of a spectacular day-of failure and what the next company did differently.",
    speakerKey: "pax",
    sessionType: "LIGHTNING",
    day: DAY1,
    start: "14:30",
    end: "14:40",
    tags: ["lightning", "lessons"],
  },
  {
    track: "Launchpad (Startups)",
    title: "Panel: Build, Buy, or Partner for Ops Heritage",
    description:
      "Founders and operators debate the fastest honest path to credibility when you have never run a 2,000-person floor.",
    speakerKey: "atlas",
    coSpeakers: ["pax", "zeno", "orion"],
    sessionType: "PANEL",
    day: DAY2,
    start: "10:30",
    end: "11:30",
    tags: ["panel", "startups"],
  },
  {
    track: "Launchpad (Startups)",
    title: "From Garage Agent to Floor Unit",
    description:
      "Juno Drift on shipping telemetry products that survive venue Wi-Fi, last-minute room changes, and real organizer stress tests.",
    speakerKey: "juno",
    sessionType: "TALK",
    day: DAY2,
    start: "11:30",
    end: "12:15",
    tags: ["product", "startups"],
  },

  // ── Astro-Ethics ──
  {
    track: "Astro-Ethics",
    title: "Do Not Invent the Preference You Want",
    description:
      "Dr. Nova Helix on attendee profiling, confirmation bias, and training recommendation agents that are humble about sparse data.",
    speakerKey: "nova",
    sessionType: "TALK",
    day: DAY1,
    start: "10:30",
    end: "11:15",
    tags: ["ethics", "ml"],
  },
  {
    track: "Astro-Ethics",
    title: "Consent for Agents That Outlive the Event",
    description:
      "How long may an event agent remember you? Policy patterns for deletion, retention, and dual-use data after the badges recycle.",
    speakerKey: "comet",
    sessionType: "TALK",
    day: DAY1,
    start: "11:30",
    end: "12:15",
    tags: ["policy", "privacy"],
  },
  {
    track: "Astro-Ethics",
    title: "Lightning: Soft-Spoken Hard Red Lines",
    description:
      "Five non-negotiables for autonomous event systems that will outlive their authors.",
    speakerKey: "nova",
    sessionType: "LIGHTNING",
    day: DAY1,
    start: "14:30",
    end: "14:40",
    tags: ["lightning", "ethics"],
  },
  {
    track: "Astro-Ethics",
    title: "Panel: Who Speaks for the Attendee in the Loop?",
    description:
      "Accessibility, culture, and community voices when agents schedule, recommend, and gate access at scale.",
    speakerKey: "nova",
    coSpeakers: ["quasar", "lyra", "atlas"],
    sessionType: "PANEL",
    day: DAY2,
    start: "10:30",
    end: "11:30",
    tags: ["panel", "ethics"],
  },
  {
    track: "Astro-Ethics",
    title: "Teaching Models to Say 'We Do Not Know Yet'",
    description:
      "Calibration, abstention, and staff communication when the agent is uncertain about a VIP request or a medical accessibility need.",
    speakerKey: "comet",
    coSpeakers: ["iris"],
    sessionType: "TALK",
    day: DAY2,
    start: "13:30",
    end: "14:15",
    tags: ["uncertainty", "ops"],
  },

  // ── Exactly 3 workshops (no room double-bookings — see #390) ──
  // Day 1 workshops share a time slot but must land in distinct rooms.
  {
    track: "Agentic Operations",
    title: "Workshop: Build a Check-In Agent Loop (Simulated)",
    description:
      "Hands-on lab: wire a constrained agent loop for badge print, queue balance, and VIP exceptions in a safe simulation. Bring a laptop; leave with a scaffold and a healthy fear of unbounded tool use.",
    speakerKey: "nebula",
    coSpeakers: ["vex"],
    sessionType: "WORKSHOP",
    day: DAY1,
    start: "15:15",
    end: "17:15",
    tags: ["workshop", "check-in", "agents"],
  },
  {
    track: "Autonomous Logistics",
    title: "Workshop: Day-Of Logistics Anomaly Hunting",
    description:
      "Two hours with real-ish synthetic floor telemetry. Learn feature views, delay-tolerant labeling, and how to explain an anomaly to a show caller who has three minutes.",
    speakerKey: "orion",
    coSpeakers: ["titan"],
    sessionType: "WORKSHOP",
    day: DAY1,
    start: "15:15",
    end: "17:15",
    tags: ["workshop", "logistics"],
  },
  {
    track: "Robo-Concierge",
    title: "Workshop: Design a Robo-Concierge Handoff",
    description:
      "Design and simulate guest intents (wayfinding, meal access, accessibility) with escalation paths and human veto points. Headphones optional; empathy required.",
    speakerKey: "lyra",
    coSpeakers: ["iris"],
    sessionType: "WORKSHOP",
    day: DAY2,
    start: "15:15",
    end: "17:15",
    tags: ["workshop", "concierge", "ux"],
  },

  // ── Offsite ──
  // The only session held away from the event venue. Keeps an offsite room on
  // the demo schedule so venue-aware views have something to disagree about.
  {
    track: "Agentic Operations",
    title: "Welcome Reception at the Heart of Gold",
    description:
      "Day one closes offsite at the Heart of Gold, a waterfront restaurant whose seating chart is recalculated on arrival and whose management insists this is a feature, not a fault. Drinks, small plates, and the full speaker roster in one room. The menu is confident. The bill has occasionally arrived first. Bring a towel — the staff will explain, at length, if you let them.",
    speakerKey: "quasar",
    coSpeakers: ["solara"],
    sessionType: "NETWORKING",
    day: DAY1,
    start: "18:30",
    end: "20:30",
    tags: ["reception", "offsite", "networking"],
    roomName: OFFSITE_RECEPTION_ROOM,
  },
];

// ─── Sponsors / tiers ──────────────────────────────────────

type TierSeed = {
  name: string;
  description: string;
  price: number; // cents
  maxSponsors: number;
  logoSize: string;
  boothIncluded: boolean;
  boothSizeOptions: string[];
  ticketsIncluded: number;
  emailMailings: number;
  displayOrder: number;
  benefits: Array<{ name: string; description: string; quantity?: number }>;
};

/**
 * Shared benefit vocabulary across tiers so the prospectus matrix has
 * comparable rows (Yes / qty / -) instead of one-off names per card.
 * Tier names here are the single source of truth for homepage badges,
 * listing, prospectus, and PDF (Presenting / Gold / Silver / Community).
 */
const TIERS: TierSeed[] = [
  {
    name: "Presenting",
    description:
      "Title-level association with AI Space Jam — keynote co-branding, top billing, priority expo placement.",
    price: 7_500_000, // $75,000
    maxSponsors: 2,
    logoSize: "large",
    boothIncluded: true,
    boothSizeOptions: ["20x10"],
    ticketsIncluded: 12,
    emailMailings: 3,
    displayOrder: 0,
    benefits: [
      {
        name: "Named association",
        description: "Presenting sponsor named on event branding and stage screens.",
      },
      {
        name: "Speaking",
        description: "Opening or closing keynote on the main stage.",
        quantity: 1,
      },
      {
        name: "Physical booth",
        description: "20x10 priority placement on the expo floor.",
        quantity: 1,
      },
      {
        name: "Virtual tradeshow booth",
        description: "Published booth page with assets, video, and offers.",
      },
      {
        name: "Conference passes",
        description: "All-access passes for both days.",
        quantity: 12,
      },
      {
        name: "Logo placement",
        description: "Top logo on the site, stage screens, and printed signage.",
      },
      {
        name: "Dedicated email",
        description: "Dedicated mailings to the attendee / community list.",
        quantity: 3,
      },
    ],
  },
  {
    name: "Gold",
    description: "Premium visibility, keynote or featured talk, large booth package.",
    price: 4_000_000, // $40,000
    maxSponsors: 4,
    logoSize: "medium",
    boothIncluded: true,
    boothSizeOptions: ["20x10", "10x10"],
    ticketsIncluded: 6,
    emailMailings: 2,
    displayOrder: 1,
    benefits: [
      {
        name: "Speaking",
        description: "Featured session slot on the agenda.",
        quantity: 1,
      },
      {
        name: "Physical booth",
        description: "20x10 or 10x10 booth based on availability.",
        quantity: 1,
      },
      {
        name: "Virtual tradeshow booth",
        description: "Published booth page with assets, video, and offers.",
      },
      {
        name: "Conference passes",
        description: "All-access passes for both days.",
        quantity: 6,
      },
      {
        name: "Logo placement",
        description: "Prominent logo on the site, stage screens, and signage.",
      },
      {
        name: "Dedicated email",
        description: "Dedicated mailings to the community list.",
        quantity: 2,
      },
    ],
  },
  {
    name: "Silver",
    description: "Breakout visibility, booth presence, and solid digital package.",
    price: 1_000_000, // $10,000
    maxSponsors: 10,
    logoSize: "small",
    boothIncluded: true,
    boothSizeOptions: ["10x10"],
    ticketsIncluded: 3,
    emailMailings: 1,
    displayOrder: 2,
    benefits: [
      {
        name: "Speaking",
        description: "Sponsored talk or lightning slot on the agenda.",
        quantity: 1,
      },
      {
        name: "Physical booth",
        description: "Standard 10x10 expo booth.",
        quantity: 1,
      },
      {
        name: "Virtual tradeshow booth",
        description: "Published booth page with assets, video, and offers.",
      },
      {
        name: "Conference passes",
        description: "All-access passes for both days.",
        quantity: 3,
      },
      {
        name: "Logo placement",
        description: "Logo on the event site and onsite signage.",
      },
      {
        name: "Dedicated email",
        description: "One dedicated mailing to the community list.",
        quantity: 1,
      },
    ],
  },
  {
    name: "Community",
    description:
      "For nonprofits, open communities, and education partners — logo and passes, no booth required.",
    price: 250_000, // $2,500
    maxSponsors: 20,
    logoSize: "small",
    boothIncluded: false,
    boothSizeOptions: [],
    ticketsIncluded: 2,
    emailMailings: 0,
    displayOrder: 3,
    benefits: [
      {
        name: "Logo placement",
        description: "Logo listed on the community partners page and signage.",
      },
      {
        name: "Virtual tradeshow booth",
        description: "Community partner listing page on the event site.",
      },
      {
        name: "Conference passes",
        description: "All-access passes for both days.",
        quantity: 2,
      },
    ],
  },
];

type SponsorSeed = {
  companyName: string;
  website: string;
  description: string;
  contactName: string;
  contactEmail: string;
  xHandle?: string;
  tierName: string;
  paid: boolean;
  /**
   * #735: explicit CRM pipeline stage so the organizer deal board shows a
   * realistic spread (PROSPECT / COMMITTED / PAID) across tiers. Keep `paid`
   * aligned with stage (PAID ↔ paid true).
   */
  pipelineStage?: "PROSPECT" | "COMMITTED" | "PAID";
  boothNumber?: string;
};

/**
 * Iconic 14-sponsor demo lineup (fictional / copyright-safe).
 * #735 pipeline spread: PAID + COMMITTED across Presenting/Gold/Silver/Community,
 * plus ≥1 PROSPECT (organizer-only until commit).
 */
const SPONSORS: SponsorSeed[] = [
  // Presenting (2) — one PAID, one COMMITTED
  {
    companyName: "Mars Colonization Project",
    website: "https://mars-colonization.example.invalid",
    description:
      "Habitat ops for the long haul — agent swarms that keep colonies (and conferences) on the clock when gravity is optional.",
    contactName: "Cmdr. Quasar Lune",
    contactEmail: "quasar@mars-colonization.example.invalid",
    xHandle: "@MarsColonyDemo",
    tierName: "Presenting",
    paid: true,
    pipelineStage: "PAID",
    boothNumber: "P1",
  },
  {
    companyName: "Helios Dynamics",
    website: "https://helios-dynamics.example.invalid",
    description:
      "Power systems and solar-grade reliability for live stages that cannot go dark mid-keynote.",
    contactName: "Sol Helios",
    contactEmail: "sol@helios-dynamics.example.invalid",
    xHandle: "@HeliosDynamics",
    tierName: "Presenting",
    paid: false,
    pipelineStage: "COMMITTED",
    boothNumber: "P2",
  },
  // Gold (4) — PAID, COMMITTED, PAID, PROSPECT
  {
    companyName: "Kepler Intelligence",
    website: "https://kepler-intelligence.example.invalid",
    description:
      "Decision intelligence for operators who need answers before the queue turns into a black hole.",
    contactName: "Kira Kepler",
    contactEmail: "kira@kepler-intelligence.example.invalid",
    xHandle: "@KeplerIntel",
    tierName: "Gold",
    paid: true,
    pipelineStage: "PAID",
    boothNumber: "G1",
  },
  {
    companyName: "Zenith Aerospace",
    website: "https://zenith-aerospace.example.invalid",
    description:
      "Aerospace-grade telemetry stacks that treat venue Wi-Fi like deep space: delayed, lossy, and still mission-critical.",
    contactName: "Zed Apex",
    contactEmail: "zed@zenith-aerospace.example.invalid",
    xHandle: "@ZenithAero",
    tierName: "Gold",
    paid: false,
    pipelineStage: "COMMITTED",
    boothNumber: "G2",
  },
  {
    companyName: "Nova Foundry",
    website: "https://nova-foundry.example.invalid",
    description:
      "Prototype-to-floor foundry for event agents — weld the demo to something that survives day-of heat.",
    contactName: "Nia Forge",
    contactEmail: "nia@nova-foundry.example.invalid",
    xHandle: "@NovaFoundry",
    tierName: "Gold",
    paid: true,
    pipelineStage: "PAID",
    boothNumber: "G3",
  },
  {
    companyName: "Parsec Ventures",
    website: "https://parsec-ventures.example.invalid",
    description:
      "Early capital for the unsexy glue of agent-run events: inventory, check-in, and ops tools that never make keynotes.",
    contactName: "Atlas Rinn",
    contactEmail: "atlas@parsec-ventures.example.invalid",
    xHandle: "@ParsecVentures",
    tierName: "Gold",
    paid: false,
    pipelineStage: "PROSPECT",
    boothNumber: "G4",
  },
  // Silver (5) — mix of PAID / COMMITTED / PROSPECT
  {
    companyName: "Cygnus Robotics",
    website: "https://cygnus-robotics.example.invalid",
    description:
      "Friendly floor robots that move crates, not conversations — and know when to freeze for a human.",
    contactName: "Cyra Swan",
    contactEmail: "cyra@cygnus-robotics.example.invalid",
    xHandle: "@CygnusRobotics",
    tierName: "Silver",
    paid: true,
    pipelineStage: "PAID",
    boothNumber: "S1",
  },
  {
    companyName: "Aether Compute",
    website: "https://aether-compute.example.invalid",
    description:
      "Edge compute for venues where the cloud is a rumor and the keynote starts in four minutes.",
    contactName: "Aeon Drift",
    contactEmail: "aeon@aether-compute.example.invalid",
    xHandle: "@AetherCompute",
    tierName: "Silver",
    paid: false,
    pipelineStage: "COMMITTED",
    boothNumber: "S2",
  },
  {
    companyName: "Redshift Research",
    website: "https://redshift-research.example.invalid",
    description:
      "Applied research lab studying agent coordination under time pressure, stage lights, and catering delays.",
    contactName: "Rex Shift",
    contactEmail: "rex@redshift-research.example.invalid",
    tierName: "Silver",
    paid: true,
    pipelineStage: "PAID",
    boothNumber: "S3",
  },
  {
    companyName: "Meridian Space Systems",
    website: "https://meridian-space-systems.example.invalid",
    description:
      "Navigation and wayfinding systems for campuses that feel like small moons — and expo halls that feel bigger.",
    contactName: "Mira Meridian",
    contactEmail: "mira@meridian-space.example.invalid",
    xHandle: "@MeridianSpace",
    tierName: "Silver",
    paid: false,
    pipelineStage: "COMMITTED",
    boothNumber: "S4",
  },
  {
    companyName: "Orbital Freight Co",
    website: "https://orbital-freight.example.invalid",
    description:
      "Booth crates, badge stock, and logistics agents that renegotiate when the loading dock lies.",
    contactName: "Orion Vale",
    contactEmail: "orion@orbital-freight.example.invalid",
    xHandle: "@OrbitalFreight",
    tierName: "Silver",
    paid: false,
    pipelineStage: "PROSPECT",
    boothNumber: "S5",
  },
  // Community (3) — PAID, COMMITTED, PROSPECT
  {
    companyName: "Andromeda Galaxy Chamber of Commerce",
    website: "https://andromeda-chamber.example.invalid",
    description:
      "Community partners who believe agents should still say please — and small businesses deserve a booth on the main drag.",
    contactName: "Dr. Nova Helix",
    contactEmail: "nova@andromeda-chamber.example.invalid",
    tierName: "Community",
    paid: true,
    pipelineStage: "PAID",
  },
  {
    companyName: "The Europa Institute",
    website: "https://europa-institute.example.invalid",
    description:
      "Ice-moon ethics and education nonprofit bringing consent curricula for autonomous guest systems.",
    contactName: "Prof. Comet Ashford",
    contactEmail: "comet@europa-institute.example.invalid",
    tierName: "Community",
    paid: false,
    pipelineStage: "COMMITTED",
  },
  {
    companyName: "Starbound Collective",
    website: "https://starbound-collective.example.invalid",
    description:
      "Open community of builders shipping polite agents for meetups, workshops, and neighborhood science nights.",
    contactName: "Lyra Kest",
    contactEmail: "lyra@starbound-collective.example.invalid",
    xHandle: "@StarboundCollab",
    tierName: "Community",
    paid: false,
    pipelineStage: "PROSPECT",
  },
];

/**
 * #1798 — OrgPartnerContact rows on a subset of already-seeded sponsors.
 * Exactly one isPrimary per parent (sponsorPrimaryFor holds the unique
 * slot). Second contact is a different role.
 */
const PARTNER_CONTACTS: Array<{
  companyName: string;
  contacts: Array<{
    name: string;
    email: string;
    role: OrgPartnerContactRole;
    isPrimary: boolean;
  }>;
}> = [
  {
    companyName: "Mars Colonization Project",
    contacts: [
      {
        name: "Cmdr. Quasar Lune",
        email: "quasar@mars-colonization.example.invalid",
        role: "SIGNATORY",
        isPrimary: true,
      },
      {
        name: "Vesper Caldera",
        email: "vesper.caldera@mars-colonization.example.invalid",
        role: "BILLING",
        isPrimary: false,
      },
    ],
  },
  {
    companyName: "Kepler Intelligence",
    contacts: [
      {
        name: "Kira Kepler",
        email: "kira@kepler-intelligence.example.invalid",
        role: "MARKETING",
        isPrimary: true,
      },
      {
        name: "Bode Tessera",
        email: "bode.tessera@kepler-intelligence.example.invalid",
        role: "ONSITE",
        isPrimary: false,
      },
    ],
  },
  {
    companyName: "Nova Foundry",
    contacts: [
      {
        name: "Nia Forge",
        email: "nia@nova-foundry.example.invalid",
        role: "SIGNATORY",
        isPrimary: true,
      },
      {
        name: "Cal Rourke",
        email: "cal.rourke@nova-foundry.example.invalid",
        role: "BILLING",
        isPrimary: false,
      },
    ],
  },
  {
    companyName: "Cygnus Robotics",
    contacts: [
      {
        name: "Cyra Swan",
        email: "cyra@cygnus-robotics.example.invalid",
        role: "MARKETING",
        isPrimary: true,
      },
      {
        name: "Pike Helion",
        email: "pike.helion@cygnus-robotics.example.invalid",
        role: "ONSITE",
        isPrimary: false,
      },
    ],
  },
];

// ─── Expo floor (BoothSpace inventory) ─────────────────────

type BoothFloorGeometry = { x: number; y: number; w: number; h: number };

type BoothFloorSeed = {
  boothNumber: string;
  sizeLabel: string;
  geometry: BoothFloorGeometry;
  status: "AVAILABLE" | "HELD" | "ASSIGNED";
  /**
   * Company name of an already-seeded EventSponsor on this event. Required
   * for ASSIGNED (and used for HELD mid-negotiation holds). Looked up after
   * the sponsor insert — never a hardcoded EventSponsor id.
   */
  sponsorCompanyName?: string;
  /** Days from seed-run now; only consumed when status is HELD. */
  heldUntilDays?: number;
  price?: number;
  notes?: string;
};

/**
 * Fictional Mission Assembly Hall expo floor for AI Space Jam (#1798).
 *
 * Geometry is percentage coords of a notional floor plan ({x,y,w,h}, 0–100).
 * The organizer Booths tab and the sponsor BoothPicker render inventory as a
 * CSS grid of status cards and never paint `BoothSpace.mapUrl` or `geometry`,
 * so this seed stores `mapUrl: null`. The venue maps are illustrative SVGs;
 * this inventory uses its own notional geometry and does not overlay them.
 *
 * Premium / stage-adjacent row sits closer to y:0; standard aisle and back
 * row follow. ASSIGNED/HELD booth numbers match EventSponsor.boothNumber.
 */
const BOOTH_FLOOR_SPACES: BoothFloorSeed[] = [
  // Premium row — stage-adjacent (y ≈ 8)
  {
    boothNumber: "P1",
    sizeLabel: "20x10",
    geometry: { x: 4, y: 8, w: 16, h: 8 },
    status: "ASSIGNED",
    sponsorCompanyName: "Mars Colonization Project",
    notes: "Stage-adjacent presenting island",
  },
  {
    boothNumber: "P2",
    sizeLabel: "20x10",
    geometry: { x: 22, y: 8, w: 16, h: 8 },
    status: "ASSIGNED",
    sponsorCompanyName: "Helios Dynamics",
    notes: "Stage-adjacent presenting island",
  },
  {
    boothNumber: "G1",
    sizeLabel: "20x10",
    geometry: { x: 40, y: 8, w: 16, h: 8 },
    status: "ASSIGNED",
    sponsorCompanyName: "Kepler Intelligence",
    notes: "Premium gold island, main-stage sightline",
  },
  {
    boothNumber: "G3",
    sizeLabel: "10x10",
    geometry: { x: 58, y: 8, w: 8, h: 8 },
    status: "ASSIGNED",
    sponsorCompanyName: "Nova Foundry",
    notes: "Premium gold inline",
  },
  {
    boothNumber: "G4",
    sizeLabel: "10x10",
    geometry: { x: 68, y: 8, w: 8, h: 8 },
    status: "HELD",
    sponsorCompanyName: "Parsec Ventures",
    heldUntilDays: 4,
    notes: "Hold while Parsec Ventures finalizes Gold paperwork",
  },
  {
    boothNumber: "101",
    sizeLabel: "10x12",
    geometry: { x: 78, y: 6, w: 8, h: 10 },
    status: "AVAILABLE",
    price: 150_000,
    notes: "End-cap island, 10x12 upcharge",
  },
  // Standard aisle — mid hall (y ≈ 28)
  {
    boothNumber: "S1",
    sizeLabel: "10x10",
    geometry: { x: 4, y: 28, w: 8, h: 8 },
    status: "ASSIGNED",
    sponsorCompanyName: "Cygnus Robotics",
  },
  {
    boothNumber: "S3",
    sizeLabel: "10x10",
    geometry: { x: 14, y: 28, w: 8, h: 8 },
    status: "ASSIGNED",
    sponsorCompanyName: "Redshift Research",
  },
  {
    boothNumber: "S5",
    sizeLabel: "10x10",
    geometry: { x: 24, y: 28, w: 8, h: 8 },
    status: "HELD",
    sponsorCompanyName: "Orbital Freight Co",
    heldUntilDays: 6,
    notes: "Hold while Orbital Freight Co confirms Silver",
  },
  {
    boothNumber: "201",
    sizeLabel: "10x10",
    geometry: { x: 34, y: 28, w: 8, h: 8 },
    status: "AVAILABLE",
  },
  {
    boothNumber: "202",
    sizeLabel: "10x10",
    geometry: { x: 44, y: 28, w: 8, h: 8 },
    status: "AVAILABLE",
  },
  {
    boothNumber: "203",
    sizeLabel: "10x10",
    geometry: { x: 54, y: 28, w: 8, h: 8 },
    status: "AVAILABLE",
  },
  {
    boothNumber: "204",
    sizeLabel: "10x10",
    geometry: { x: 64, y: 28, w: 8, h: 8 },
    status: "AVAILABLE",
  },
  {
    boothNumber: "205",
    sizeLabel: "10x10",
    geometry: { x: 74, y: 28, w: 8, h: 8 },
    status: "AVAILABLE",
  },
  // Back row (y ≈ 48)
  {
    boothNumber: "301",
    sizeLabel: "10x10",
    geometry: { x: 4, y: 48, w: 8, h: 8 },
    status: "AVAILABLE",
  },
  {
    boothNumber: "302",
    sizeLabel: "10x10",
    geometry: { x: 14, y: 48, w: 8, h: 8 },
    status: "AVAILABLE",
  },
  {
    boothNumber: "303",
    sizeLabel: "10x10",
    geometry: { x: 24, y: 48, w: 8, h: 8 },
    status: "AVAILABLE",
  },
  {
    boothNumber: "304",
    sizeLabel: "10x10",
    geometry: { x: 34, y: 48, w: 8, h: 8 },
    status: "AVAILABLE",
  },
];

// ─── CFP submissions (fictional alien proposers) ───────────

type CfpSeed = {
  firstName: string;
  lastName: string;
  email: string;
  bio: string;
  organization: string;
  jobTitle: string;
  talkTitle: string;
  talkAbstract: string;
  talkFormat: TalkFormat;
  talkLevel: TalkLevel;
  trackPreference?: string;
  status: CfpStatus;
  /** When true, link to a unique real session (ACCEPTED/CONFIRMED only). */
  linkSession?: boolean;
};

const CFP_SUBMISSIONS: CfpSeed[] = [
  // SUBMITTED (3)
  {
    firstName: "Zyx",
    lastName: "Of-Proximal-Centauri",
    email: "zyx.ofpc@demo.space",
    bio: "Former docking-bay dispatcher who taught agents to apologize in seven dialects of queue-speak.",
    organization: "Proximal Transit Guild",
    jobTitle: "Chief Queue Whisperer",
    talkTitle: "Queue Physics for Agents That Hate Waiting",
    talkAbstract:
      "A practical tour of badge lines, virtual waitlists, and how bounded agents keep fairness without inventing new physics mid-check-in.",
    talkFormat: "SESSION",
    talkLevel: "INTERMEDIATE",
    trackPreference: "Agentic Operations",
    status: "SUBMITTED",
  },
  {
    firstName: "Blip",
    lastName: "Vorr",
    email: "blip.vorr@demo.space",
    bio: "Built three concierge bots that only ever said 'interesting' until a human rewrote the tone sheet.",
    organization: "Soft Signal Labs",
    jobTitle: "Tone Systems Lead",
    talkTitle: "When Your Concierge Agent Sounds Like a FAQ PDF",
    talkAbstract:
      "Tone, latency, and escalation: designing guest-facing agents that stay useful when the venue Wi-Fi is a rumor.",
    talkFormat: "SESSION",
    talkLevel: "BEGINNER",
    trackPreference: "Robo-Concierge",
    status: "SUBMITTED",
  },
  {
    firstName: "Krell",
    lastName: "Motes",
    email: "krell.motes@demo.space",
    bio: "Logistics researcher from the dust rings; specializes in crate telemetry that does not lie about truck ETAs.",
    organization: "Ring Dust Analytics",
    jobTitle: "Principal Logistics Scientist",
    talkTitle: "Crate Telemetry Lies and How Agents Cope",
    talkAbstract:
      "How to train logistics agents on noisy dock data without freezing the expo floor when a sensor goes theatrical.",
    talkFormat: "LIGHTNING",
    talkLevel: "ADVANCED",
    trackPreference: "Autonomous Logistics",
    status: "SUBMITTED",
  },
  // UNDER_REVIEW (3) — each gets 2 CfpScore rows
  {
    firstName: "Plix",
    lastName: "Andari",
    email: "plix.andari@demo.space",
    bio: "Ethics officer for a swarm that once booked the same keynote twelve times and still thinks it was helpful.",
    organization: "Outer Commons Institute",
    jobTitle: "Swarm Ethics Officer",
    talkTitle: "Consent Windows for Agents That Outlive the Badge",
    talkAbstract:
      "Retention, deletion, and dual-use data after the conference ends — with patterns that organizers can actually ship.",
    talkFormat: "SESSION",
    talkLevel: "INTERMEDIATE",
    trackPreference: "Astro-Ethics",
    status: "UNDER_REVIEW",
  },
  {
    firstName: "Glib",
    lastName: "Tesser",
    email: "glib.tesser@demo.space",
    bio: "Startup founder who shipped a scheduling agent that solved conflicts by inventing rooms that did not exist.",
    organization: "Foldspace Startups",
    jobTitle: "Founder",
    talkTitle: "Pitching Event Agents Without the Rocket Emoji (Again)",
    talkAbstract:
      "Narrative discipline for founders: how to sell hard ops infrastructure when investors want full autonomy by Q3.",
    talkFormat: "SESSION",
    talkLevel: "BEGINNER",
    trackPreference: "Launchpad (Startups)",
    status: "UNDER_REVIEW",
  },
  {
    firstName: "Nyx",
    lastName: "Orbital",
    email: "nyx.orbital@demo.space",
    bio: "Mission-control UI designer who believes every dashboard should admit when it is guessing.",
    organization: "Signal Glass Co",
    jobTitle: "Principal UX for Ops",
    talkTitle: "Dashboards That Admit Uncertainty at 3 a.m.",
    talkAbstract:
      "Design patterns for ops consoles that surface confidence intervals instead of false certainty during load-in.",
    talkFormat: "LIGHTNING",
    talkLevel: "ALL_LEVELS",
    trackPreference: "Mission Control (Ops)",
    status: "UNDER_REVIEW",
  },
  // ACCEPTED (3) — linked to real sessions
  {
    firstName: "Vrum",
    lastName: "Skell",
    email: "vrum.skell@demo.space",
    bio: "Ran multi-agent check-in for a moonbase summit; still carries a paper kill switch on a lanyard.",
    organization: "Orbit Desk Systems",
    jobTitle: "Agent Fleet Lead",
    talkTitle: "Kill Switches That Humans Can Actually Reach",
    talkAbstract:
      "Emergency stops, freeze modes, and authority design so staff can pause a swarm without freezing the whole show.",
    talkFormat: "LIGHTNING",
    talkLevel: "INTERMEDIATE",
    trackPreference: "Agentic Operations",
    status: "ACCEPTED",
    linkSession: true,
  },
  {
    firstName: "Sela",
    lastName: "Quorr",
    email: "sela.quorr@demo.space",
    bio: "Workshop facilitator from the ice belt; teaches freight anomaly hunting with synthetic floor data.",
    organization: "Meridian Space Systems",
    jobTitle: "Logistics Workshop Lead",
    talkTitle: "Day-Of Logistics Anomaly Hunting Lab",
    talkAbstract:
      "Hands-on anomaly features, delay-tolerant labels, and how to brief a show caller with three minutes of air.",
    talkFormat: "WORKSHOP",
    talkLevel: "ADVANCED",
    trackPreference: "Autonomous Logistics",
    status: "ACCEPTED",
    linkSession: true,
  },
  {
    firstName: "Tov",
    lastName: "Lumen",
    email: "tov.lumen@demo.space",
    bio: "Panelist-for-hire who debates authority latency when agents outrun the Approve button.",
    organization: "Horizon Event Corps",
    jobTitle: "Ops Debate Host",
    talkTitle: "Who Approves When the Agent Is Faster?",
    talkAbstract:
      "A structured panel brief on authority, latency, and when a human must still tap Approve mid-keynote.",
    talkFormat: "PANEL",
    talkLevel: "ALL_LEVELS",
    trackPreference: "Agentic Operations",
    status: "ACCEPTED",
    linkSession: true,
  },
  // DECLINED (2)
  {
    firstName: "Bloop",
    lastName: "Farr",
    email: "bloop.farr@demo.space",
    bio: "Claims to have invented fully autonomous conferences; evidence is mostly concept art.",
    organization: "Hyperclaim Ventures",
    jobTitle: "Visionary-in-Residence",
    talkTitle: "Fully Autonomous Conferences by Next Tuesday",
    talkAbstract:
      "A speculative roadmap that skips kill switches, consent, and the catering dependency graph. Declined for scientific reasons.",
    talkFormat: "KEYNOTE",
    talkLevel: "BEGINNER",
    trackPreference: "Launchpad (Startups)",
    status: "DECLINED",
  },
  {
    firstName: "Mox",
    lastName: "Greeble",
    email: "mox.greeble@demo.space",
    bio: "Sells surveillance cosplay as personalization; repeatedly uninvited from polite agent forums.",
    organization: "Shadow Badge Inc",
    jobTitle: "Growth Hacker",
    talkTitle: "Track Every Attendee Forever (For Their Own Good)",
    talkAbstract:
      "Proposal rejected: attendee profiling without consent windows or deletion paths.",
    talkFormat: "SESSION",
    talkLevel: "INTERMEDIATE",
    trackPreference: "Astro-Ethics",
    status: "DECLINED",
  },
  // WAITLISTED (2)
  {
    firstName: "Iri",
    lastName: "Nimbus",
    email: "iri.nimbus@demo.space",
    bio: "Solid intermediate talk on badge-stock forecasting; waitlisted pending a slot.",
    organization: "Ringside Analytics",
    jobTitle: "Inventory Modeling Lead",
    talkTitle: "Badge Stock That Forecasts Itself",
    talkAbstract:
      "Predicting printer jams, lanyard shortages, and the moment you need another roll of PVC — without panic buying.",
    talkFormat: "LIGHTNING",
    talkLevel: "INTERMEDIATE",
    trackPreference: "Autonomous Logistics",
    status: "WAITLISTED",
  },
  {
    firstName: "Paxx",
    lastName: "Corona",
    email: "paxx.corona@demo.space",
    bio: "Strong workshop outline on concierge handoffs; waitlisted for Day 2 capacity.",
    organization: "Robo-Concierge Labs",
    jobTitle: "Experience Systems PM",
    talkTitle: "Design a Robo-Concierge Handoff (Waitlisted)",
    talkAbstract:
      "Guest intents, escalation trees, and human veto points — solid fit, limited workshop slots.",
    talkFormat: "WORKSHOP",
    talkLevel: "ALL_LEVELS",
    trackPreference: "Robo-Concierge",
    status: "WAITLISTED",
  },
  // CONFIRMED (3) — linked to real sessions
  {
    firstName: "Hel",
    lastName: "Vanta",
    email: "hel.vanta@demo.space",
    bio: "Confirmed keynote opener; designs multi-agent stacks that still page humans for judgment calls.",
    organization: "Orbit Desk Systems",
    jobTitle: "Chief Agent Architect",
    talkTitle: "Let the Agents Run Check-In (Confirmed)",
    talkAbstract:
      "Bounded agents for badge print, queue balance, and VIP exceptions — trade-offs, not sci-fi varnish.",
    talkFormat: "KEYNOTE",
    talkLevel: "ALL_LEVELS",
    trackPreference: "Agentic Operations",
    status: "CONFIRMED",
    linkSession: true,
  },
  {
    firstName: "Rin",
    lastName: "Solari",
    email: "rin.solari@demo.space",
    bio: "Confirmed day-two guest-experience keynote; insists every agent needs an override staff can find in the dark.",
    organization: "Mission Control Events",
    jobTitle: "Flight Director, Live Events",
    talkTitle: "Polite Agents, Hard SLAs (Confirmed)",
    talkAbstract:
      "Training, tone, and override design so guest-experience agents stay useful under pressure.",
    talkFormat: "KEYNOTE",
    talkLevel: "ALL_LEVELS",
    trackPreference: "Robo-Concierge",
    status: "CONFIRMED",
    linkSession: true,
  },
  {
    firstName: "Quill",
    lastName: "Apex",
    email: "quill.apex@demo.space",
    bio: "Confirmed ops talk on swarm supervision; formerly three radios and a spreadsheet.",
    organization: "Mission Control Events",
    jobTitle: "Swarm Ops Lead",
    talkTitle: "Mission Control for Agent Swarms (Confirmed)",
    talkAbstract:
      "Multi-fault day-of scenarios and how agent fleets should escalate — not narrate — under pressure.",
    talkFormat: "SESSION",
    talkLevel: "ADVANCED",
    trackPreference: "Mission Control (Ops)",
    status: "CONFIRMED",
    linkSession: true,
  },
];

/** Attendee-style comments for session reviews (demo). */
const REVIEW_COMMENTS = [
  "Packed room, clear demos, and practical takeaways I can use on Monday.",
  "Best ops talk I've heard — honest about failure modes, not just slides.",
  "Loved the kill-switch section. Finally, AI content with adult supervision.",
  "Panel was sharp; moderators kept the sci-fi under control.",
  "Workshop pace was perfect. Left with a scaffold and a healthier fear of unbounded tools.",
  "Speaker made complex agent coordination feel like good event production.",
  "Would attend a longer version. The Wi-Fi horror stories alone were worth it.",
  "Highlights: consent windows and deletion paths. Ethics that ships.",
];

const REVIEW_ATTENDEES = [
  "Aria Kepler",
  "Finn Apogee",
  "Cyra Valles",
  "Pip Nova",
  "Jax Helix",
  "Remy Drift",
  "Sable Orbit",
  "Tessa Quark",
];

/**
 * Conference-level reviews for the recap page and public social proof.
 *
 * Ratings run 5 down to 2 on purpose. Seeding all fives would leave the
 * average, the sort, the filter, and the moderation queue untested, and it
 * would make the public rollup read as fabricated. The low scores complain
 * about capacity, queueing, and an overrunning workshop — the things that
 * actually go wrong at a sold-out event — rather than being hostile.
 *
 * One entry is left PENDING so the organizer moderation queue has something
 * in it on first run.
 */
type EventReviewBlueprint = {
  rating: number;
  npsScore?: number;
  comment: string;
  attendeeName: string;
  isHighlighted?: boolean;
  status?: "PENDING" | "APPROVED" | "REJECTED";
};

const EVENT_REVIEWS: EventReviewBlueprint[] = [
  {
    rating: 5,
    npsScore: 10,
    comment:
      "Best-run conference I have attended in years. Check-in took under a minute, every room started on time, and nobody tried to sell me a platform. Whatever the ops crew bottled, I want it.",
    attendeeName: "Nova Brightwater",
    isHighlighted: true,
  },
  {
    rating: 5,
    npsScore: 10,
    comment:
      "I came skeptical about agents running an event and left convinced. Mission Control for Agent Swarms was the first ops talk that treated kill switches as a feature, not a footnote.",
    attendeeName: "Emin Castellan",
    isHighlighted: true,
  },
  {
    rating: 5,
    npsScore: 9,
    comment:
      "The concierge recommendations actually matched my interests. I met three people I will keep working with, which has never happened at a conference this size.",
    attendeeName: "Priya Solavant",
  },
  {
    rating: 5,
    npsScore: 9,
    comment:
      "Two days that respected my time. Deep content, an electric hallway track, and I left with a concrete plan instead of a tote bag of flyers.",
    attendeeName: "Dario Fenn",
  },
  {
    rating: 4,
    npsScore: 9,
    comment:
      "Fantastic speakers and a genuinely useful workshop track. Only wish there were more seats in the popular labs — a good problem to have, but still a problem if you flew in for one of them.",
    attendeeName: "Yuki Marlowe",
  },
  {
    rating: 4,
    npsScore: 8,
    comment:
      "Really strong overall. Venue was easy to navigate and the food lines moved fast. A couple of sessions ran dense, and ten minutes in a single-file corridor is not a break.",
    attendeeName: "Grace Odiambo",
  },
  {
    rating: 4,
    npsScore: 8,
    comment:
      "Loved the depth of the Mission Control track. Practical, honest about failure modes, no hype. Docking a point because the schedule app lagged a room swap until after it had already happened.",
    attendeeName: "Tomas Vireo",
  },
  {
    rating: 4,
    npsScore: 8,
    comment:
      "Excellent value. Hard engineering talks and strategy sessions were well balanced. Would love an even bigger expo floor next time — the community-partner row felt squeezed.",
    attendeeName: "Selin Aritz",
  },
  {
    rating: 4,
    npsScore: 7,
    comment:
      "Good event with real substance. The swarm-ops pre-read went out late, so a chunk of the first lab hour was environment setup instead of the actual material.",
    attendeeName: "Ravi Chandrasar",
  },
  {
    rating: 3,
    npsScore: 6,
    comment:
      "Content was strong but logistics were rough. Registration backed into the room people were trying to leave. Worth fixing before you sell this many tickets again.",
    attendeeName: "Hale Bergström",
  },
  {
    rating: 3,
    npsScore: 6,
    comment:
      "Solid talks, but calling that breakout a keynote hall is a stretch. I watched the opening from a corridor on a phone screen.",
    attendeeName: "Bruno Kessler",
  },
  {
    rating: 3,
    npsScore: 7,
    comment:
      "Enjoyed it overall. Wifi dropped during the afternoon block on day one, which was awkward for a workshop that needed package installs.",
    attendeeName: "Aiko Tanager",
  },
  {
    rating: 2,
    npsScore: 4,
    comment:
      "The agent-coordination workshop ran forty minutes over and I missed the session I actually flew in for. If a lab is ninety minutes, end it at ninety minutes — some of us cannot simply catch the next one.",
    attendeeName: "Cormac Wren",
  },
  {
    rating: 2,
    npsScore: 3,
    comment:
      "Sold out means sold out. Selling standing room for a lab that seats thirty is not a capacity strategy, it is an apology in advance. The content deserved a better room.",
    attendeeName: "Lucia Fernandes",
  },
  {
    rating: 5,
    npsScore: 10,
    comment:
      "The scholarship program got me in the door and the experience exceeded every expectation. Inclusive, well-run, and I am already planning to bring my team next year.",
    attendeeName: "Imani Okafor",
    status: "PENDING",
  },
];

/**
 * Organizer-workspace ACL grants for the demo event. EventMemberRole is
 * OWNER | ADMIN | REVIEWER — not a public-facing job title. userId stays
 * null: assignment may predate sign-in (schema comment on EventMember).
 */
type EventMemberBlueprint = {
  email: string;
  role: "OWNER" | "ADMIN" | "REVIEWER";
};

const EVENT_MEMBERS: EventMemberBlueprint[] = [
  { email: "mira.helm@demo.space", role: "OWNER" },
  { email: "cade.ops@demo.space", role: "ADMIN" },
  { email: "lina.panel@demo.space", role: "REVIEWER" },
];

/**
 * Curated Playbook that fits a one-room ~200-attendee conference. Matches
 * `ensureAndListProjectTemplates()`'s stable id — we upsert via the seed
 * Prisma client rather than calling that helper, which imports `server-only`
 * `@/lib/db`.
 */
const PRODUCTION_HUB_PLAYBOOK_ID = "playbook-single-track-200" as const;
const PRODUCTION_HUB_PROJECT_NAME = "AI Space Jam 2027 Production Plan";
const PRODUCTION_HUB_PROJECT_COLOR = "#307FE2";
/** Venue is locked and the event is already on sale — that phase is done. */
const PRODUCTION_HUB_DONE_MILESTONE = "Venue & ops";

/**
 * ProjectTaskNote.authorClerkId is required and is resolved as a Clerk id
 * against EventMember.userId (`resolveMemberDisplay` → "Former member").
 * This fixture's EventMembers all have userId: null, so there is no
 * seed-safe author identity. Do not stuff an email into the Clerk-id
 * field, and do not invent a fake `user_*` id. Task notes are omitted
 * from this seed for that reason; wipe still deletes leftover note rows
 * so a re-run after a previous seed stays clean. createdByClerkId /
 * assigneeClerkId on Project/Task stay null (those fields are optional).
 */

type ExtraProductionTaskStatus =
  | "TODO"
  | "IN_PROGRESS"
  | "BLOCKED"
  | "DONE";
type ExtraProductionTaskPriority = "LOW" | "MEDIUM" | "HIGH";

type ExtraProductionTask = {
  title: string;
  description: string;
  /** Playbook milestone name, or null for the backlog column. */
  milestone: string | null;
  status: ExtraProductionTaskStatus;
  priority: ExtraProductionTaskPriority;
  startAt?: Date;
  dueAt?: Date;
  completedAt?: Date;
  blockedReason?: string;
  tags?: string[];
};

/** Playbook task titles whose demo status should not stay the default TODO. */
const PLAYBOOK_TASK_STATUS_OVERRIDES: Record<
  string,
  { status: ExtraProductionTaskStatus; completedAt: Date }
> = {
  "Lock venue contract": {
    status: "DONE",
    completedAt: et("2026-07-20", "15:00"),
  },
  "Publish CFP": {
    status: "DONE",
    completedAt: et("2026-08-12", "14:00"),
  },
  "Open early-bird registration": {
    status: "DONE",
    completedAt: et("2026-09-01", "00:00"),
  },
  "Confirm AV / livestream vendor": {
    status: "DONE",
    completedAt: et("2026-08-22", "16:30"),
  },
};

const EXTRA_PRODUCTION_TASKS: ExtraProductionTask[] = [
  {
    title: "Walk Mission Assembly Hall load-in path with venue ops",
    description:
      "Confirm dock hours, freight elevator, and the badge-print staging alcove before the room block is released.",
    milestone: "Venue & ops",
    status: "DONE",
    priority: "MEDIUM",
    startAt: et("2026-07-01", "09:00"),
    dueAt: et("2026-07-08", "17:00"),
    completedAt: et("2026-07-08", "16:00"),
    tags: ["venue"],
  },
  {
    title: "Lock Dr. Nebula Vex keynote hold",
    description:
      "Verbal hold is in; get the rider and travel window in writing so Program can publish the CFP with a named closer.",
    milestone: "Program",
    status: "DONE",
    priority: "HIGH",
    startAt: et("2026-07-15", "09:00"),
    dueAt: et("2026-08-04", "17:00"),
    completedAt: et("2026-08-04", "11:30"),
    tags: ["program", "keynote"],
  },
  {
    title: "Draft speaker travel packet",
    description:
      "Hotel, ground transport, and rehearsal-slot template for accepted speakers. CFP is still open; packet ships with acceptances.",
    milestone: "Program",
    status: "IN_PROGRESS",
    priority: "HIGH",
    startAt: et("2026-08-20", "09:00"),
    dueAt: et("2026-10-15", "17:00"),
    tags: ["program"],
  },
  {
    title: "Stand up scholarship scoring sheet",
    description:
      "Rubric + reviewer assignments for the next scoring round. Early-bird is already on sale; scholarship decisions need a published date.",
    milestone: "Registration",
    status: "IN_PROGRESS",
    priority: "MEDIUM",
    startAt: et("2026-08-25", "09:00"),
    dueAt: et("2026-09-30", "17:00"),
    tags: ["registration"],
  },
  {
    title: "Livestream encoder firmware RMA",
    description:
      "Backup encoder failed the August dry-run. Launchpad AV opened an RMA; show-week livestream still has a single point of failure until the loaner lands.",
    milestone: null,
    status: "BLOCKED",
    priority: "HIGH",
    startAt: et("2026-08-18", "09:00"),
    dueAt: et("2026-10-15", "17:00"),
    blockedReason:
      "Launchpad AV is waiting on a manufacturer RMA for the backup encoder; no loaner ETA before 2026-10-15.",
    tags: ["av", "blocked"],
  },
  {
    title: "Sponsor prospectus v2 legal review",
    description:
      "Helios Dynamics wants category exclusivity language in the prospectus. Parked until counsel returns the clause.",
    milestone: null,
    status: "BLOCKED",
    priority: "MEDIUM",
    startAt: et("2026-08-01", "09:00"),
    dueAt: et("2026-09-15", "17:00"),
    blockedReason:
      "Outside counsel still holding the Helios Dynamics exclusivity clause redlines.",
    tags: ["sponsors", "legal"],
  },
  {
    title: "Order volunteer t-shirts + lanyards",
    description:
      "Perigee Design has last year's sizes. Confirm volunteer-need headcount before the April print slot.",
    milestone: "Show week",
    status: "TODO",
    priority: "LOW",
    startAt: et("2027-04-01", "09:00"),
    dueAt: et("2027-05-15", "17:00"),
    tags: ["show-week"],
  },
  {
    title: "Confirm ADA seating hold with venue",
    description:
      "Wheelchair plus companion seats for the main room, and a quiet-room hold off the lobby.",
    milestone: "Registration",
    status: "TODO",
    priority: "HIGH",
    startAt: et("2026-11-01", "09:00"),
    dueAt: et("2026-12-01", "17:00"),
    tags: ["registration", "access"],
  },
  {
    title: "Record Aiden agent greeting VO",
    description:
      "Backlog: 20-second lobby greeter line that matches the public agentGreeting copy. No milestone until we pick a voice actor.",
    milestone: null,
    status: "TODO",
    priority: "LOW",
    tags: ["backlog"],
  },
  {
    title: "Print speaker room-drop sheets",
    description:
      "One-pager per speaker with session time, room, and run-of-show contact. Print the week of show.",
    milestone: "Show week",
    status: "TODO",
    priority: "MEDIUM",
    startAt: et("2027-06-08", "09:00"),
    dueAt: et("2027-06-14", "17:00"),
    tags: ["show-week"],
  },
];

const MEDIA_REVIEWER_EMAIL = EVENT_MEMBERS[1]!.email;

/**
 * #1248 in-kind MEDIA-kind tier. Distinct from the LEVEL "Media Partner"
 * row in PARTNER_TIERS (that one groups logos on the public Partners page).
 * Shape matches the PARTNER_TIERS / TIERS create payload in this file.
 */
const MEDIA_KIND_TIER: {
  name: string;
  description: string;
  price: number;
  maxSponsors: number | null;
  logoSize: string;
  boothIncluded: boolean;
  boothSizeOptions: string[];
  ticketsIncluded: number;
  emailMailings: number;
  displayOrder: number;
  benefits: Array<{ name: string; description: string; quantity?: number }>;
} = {
  name: "Media Partner — Logo",
  description:
    "In-kind media partnership: logo, description, and CTA on the public media-partner page; included in the post-event thank-you email.",
  price: 0,
  maxSponsors: null,
  logoSize: "small",
  boothIncluded: false,
  boothSizeOptions: [],
  ticketsIncluded: 0,
  emailMailings: 0,
  displayOrder: 920,
  benefits: [
    {
      name: "Logo placement",
      description: "Logo and description on the public media-partner page.",
    },
    {
      name: "Complimentary tickets",
      description:
        "Complimentary attendee tickets the partner can claim via secure link.",
      quantity: 2,
    },
    {
      name: "Sponsored press credentials",
      description:
        "Sponsored press-credential slots for the partner's staff (links into MediaRegistration).",
      quantity: 2,
    },
  ],
};

/**
 * Independent journalist applications (#791). Outlets are fictional and
 * distinct from PARTNERS company names. accessToken is DB-generated — never
 * set here. sponsoringEventSponsorId stays null (independent, not sponsored).
 */
const MEDIA_REGISTRATIONS: Array<{
  firstName: string;
  lastName: string;
  email: string;
  outlet: string;
  roleTitle: string;
  portfolioUrl?: string;
  coverageIntent: string;
  datesAttending: string;
  status: "SUBMITTED" | "APPROVED" | "DENIED";
  reviewedBy?: string;
  reviewNotes?: string;
}> = [
  {
    firstName: "Tess",
    lastName: "Perigee",
    email: "tess.perigee@helios-brief.example.invalid",
    outlet: "Helios Brief",
    roleTitle: "Staff reporter",
    portfolioUrl: "https://helios-brief.example.invalid/authors/tess-perigee",
    coverageIntent:
      "Day-of ops desk: how check-in agents, badge print, and VIP exceptions actually fail, and what the kill-switch looks like when they do.",
    datesAttending: "Both days — June 15–16, 2027",
    status: "SUBMITTED",
  },
  {
    firstName: "Kai",
    lastName: "Lagrange",
    email: "kai.lagrange@lagrange-letter.example.invalid",
    outlet: "Lagrange Letter",
    roleTitle: "Editor",
    portfolioUrl: "https://lagrange-letter.example.invalid/masthead",
    coverageIntent:
      "A reported feature on the Mission Control track — swarm supervision, override design, and whether operators still trust a radio when the dashboard goes dark.",
    datesAttending: "June 15 keynotes plus the full June 16 workshop block",
    status: "APPROVED",
    reviewedBy: MEDIA_REVIEWER_EMAIL,
    reviewNotes: "Known trade editor; coverage plan matches the ops track. Approve.",
  },
  {
    firstName: "Wren",
    lastName: "Apsides",
    email: "wren.apsides@circadian-broadcast.example.invalid",
    outlet: "Circadian Broadcast",
    roleTitle: "Producer",
    coverageIntent:
      "A livestream recap of hallway conversations and a highlight reel for our weekly show; no planned session sit-downs.",
    datesAttending: "Day 1 only (June 15)",
    status: "DENIED",
    reviewedBy: MEDIA_REVIEWER_EMAIL,
    reviewNotes:
      "Outlet is a highlights-clip shop with no editorial desk. We do not credential recap-reel producers; happy to revisit with a reported assignment.",
  },
  {
    firstName: "Soren",
    lastName: "Vela",
    email: "soren.vela@transit-beacon.example.invalid",
    outlet: "Transit Beacon",
    roleTitle: "Freelance correspondent",
    portfolioUrl: "https://transit-beacon.example.invalid/byline/soren-vela",
    coverageIntent:
      "A reported piece on autonomous logistics on the expo floor — late-kit sequencing, stowage agents, and what still needs a human with a clipboard.",
    datesAttending: "June 16 only — expo floor and closing keynote",
    status: "SUBMITTED",
  },
  {
    firstName: "Nia",
    lastName: "Kestrel",
    email: "nia.kestrel@libration-ledger.example.invalid",
    outlet: "Libration Ledger",
    roleTitle: "Senior correspondent",
    portfolioUrl: "https://libration-ledger.example.invalid/staff/nia-kestrel",
    coverageIntent:
      "A long interview with the Robo-Concierge speakers on guest-experience agents, consent windows, and the override staff can find in the dark.",
    datesAttending: "June 15–16, arriving late morning on the 15th",
    status: "APPROVED",
    reviewedBy: MEDIA_REVIEWER_EMAIL,
    reviewNotes: "Strong clips; assignment is a reported interview, not a recap reel. Approve.",
  },
];

/**
 * Org-level media-partner applications (#1248) against the MEDIA-kind tier.
 * Company names are fictional in the same space-industry register as PARTNERS.
 */
const MEDIA_PARTNER_APPLICATIONS: Array<{
  orgName: string;
  website: string;
  description: string;
  contactName: string;
  contactEmail: string;
  ctaTitle?: string;
  ctaDescription?: string;
  ctaUrl?: string;
  ctaLabel?: string;
  status: "SUBMITTED" | "APPROVED" | "DENIED";
  reviewedBy?: string;
  reviewNotes?: string;
}> = [
  {
    orgName: "Nightside Wire",
    website: "https://nightside-wire.example.invalid",
    description:
      "Late-shift trade desk covering orbital night ops, anomaly reports, and the people who stay on console after the launch window closes.",
    contactName: "Rook Calder",
    contactEmail: "partnerships@nightside-wire.example.invalid",
    ctaTitle: "Read the night desk",
    ctaDescription: "Daily briefing on overnight orbital operations.",
    ctaUrl: "https://nightside-wire.example.invalid/subscribe",
    ctaLabel: "Subscribe",
    status: "SUBMITTED",
  },
  {
    orgName: "Apogee Signal",
    website: "https://apogee-signal.example.invalid",
    description:
      "Weekly engineering newsletter on guidance, navigation, and the software that keeps a stack from becoming a headline.",
    contactName: "Lumen Iyer",
    contactEmail: "hello@apogee-signal.example.invalid",
    ctaTitle: "This week in GNC",
    ctaDescription: "One engineering brief, once a week, no launch hype.",
    ctaUrl: "https://apogee-signal.example.invalid",
    ctaLabel: "Read Apogee Signal",
    status: "APPROVED",
    reviewedBy: MEDIA_REVIEWER_EMAIL,
    reviewNotes: "Audience matches the ops/engineering tracks. In-kind logo partnership approved.",
  },
  {
    orgName: "Docking Bay Dispatch",
    website: "https://docking-bay-dispatch.example.invalid",
    description:
      "A clip-aggregation feed that recuts other outlets’ conference coverage into short verticals.",
    contactName: "Pax Helion",
    contactEmail: "desk@docking-bay-dispatch.example.invalid",
    status: "DENIED",
    reviewedBy: MEDIA_REVIEWER_EMAIL,
    reviewNotes:
      "Aggregator with no original reporting desk. Media-partner slots are for outlets that assign their own coverage.",
  },
];

// ─── Tickets ───────────────────────────────────────────────

const TICKET_TYPES: Array<{
  name: string;
  description: string;
  price: number;
  quantity: number;
  sold: number;
  isScholarship?: boolean;
  /**
   * Defaults to ATTENDEE in the schema. Set explicitly so the demo event has at
   * least one ticket type — and one real registration — behind every
   * TicketRoleKind, which role-scoped views and badge printing need to exercise.
   */
  roleKind?: "ATTENDEE" | "VENDOR" | "VOLUNTEER" | "SPEAKER_GUEST";
  saleStartsAt: Date;
  saleEndsAt: Date;
}> = [
  {
    name: "Early Bird",
    description:
      "Limited early pricing — full access to both days, expo floor, and networking.",
    price: 29_900,
    quantity: 150,
    sold: 42,
    saleStartsAt: new Date("2026-09-01T00:00:00-04:00"),
    saleEndsAt: new Date("2027-02-28T23:59:59-05:00"),
  },
  {
    name: "General Admission",
    description:
      "Full conference access — keynotes, tracks, expo, and included meals.",
    price: 49_900,
    quantity: 400,
    sold: 96,
    saleStartsAt: new Date("2027-03-01T00:00:00-05:00"),
    saleEndsAt: new Date("2027-06-14T23:59:59-04:00"),
  },
  {
    name: "VIP",
    description:
      "Front-row keynote seating, speaker reception, VIP lounge, and swag upgrade.",
    price: 99_900,
    quantity: 60,
    sold: 14,
    saleStartsAt: new Date("2026-09-01T00:00:00-04:00"),
    saleEndsAt: new Date("2027-06-14T23:59:59-04:00"),
  },
  {
    name: "Student",
    description:
      "Full access for students with a valid .edu or student ID at check-in.",
    price: 9_900,
    quantity: 100,
    sold: 28,
    saleStartsAt: new Date("2026-09-01T00:00:00-04:00"),
    saleEndsAt: new Date("2027-06-14T23:59:59-04:00"),
  },
  {
    name: "Workshop Pass",
    description:
      "Hands-on workshop access (pick one of three labs) plus general sessions both days.",
    price: 14_900,
    quantity: 90,
    sold: 22,
    saleStartsAt: new Date("2026-11-01T00:00:00-04:00"),
    saleEndsAt: new Date("2027-06-12T23:59:59-04:00"),
  },
  {
    name: "Scholarship Comp",
    description: "Comped ticket for approved scholarship recipients.",
    price: 0,
    quantity: 40,
    sold: 0,
    isScholarship: true,
    saleStartsAt: new Date("2026-09-01T00:00:00-04:00"),
    saleEndsAt: new Date("2027-06-14T23:59:59-04:00"),
  },
  {
    name: "Vendor Pass",
    description:
      "Booth staff credential — expo floor access, load-in windows, and the vendor lounge.",
    price: 19_900,
    quantity: 80,
    sold: 11,
    roleKind: "VENDOR",
    saleStartsAt: new Date("2026-10-01T00:00:00-04:00"),
    saleEndsAt: new Date("2027-06-10T23:59:59-04:00"),
  },
  {
    name: "Volunteer Pass",
    description:
      "Comped credential for confirmed volunteers — includes shift meals and the crew shirt.",
    price: 0,
    quantity: 60,
    sold: 9,
    roleKind: "VOLUNTEER",
    saleStartsAt: new Date("2026-10-01T00:00:00-04:00"),
    saleEndsAt: new Date("2027-06-12T23:59:59-04:00"),
  },
  {
    name: "Speaker Guest",
    description:
      "Comped guest credential issued to confirmed speakers for a plus-one.",
    price: 0,
    quantity: 40,
    sold: 6,
    roleKind: "SPEAKER_GUEST",
    saleStartsAt: new Date("2026-10-01T00:00:00-04:00"),
    saleEndsAt: new Date("2027-06-12T23:59:59-04:00"),
  },
];

// ─── Vendors (#738 / #362) ─────────────────────────────────
// Structured Vendor rows for the organizer vendors page. Names that also
// appear as free-text `vendor` on EXPENSES items are linked via vendorId
// when those items are created (exercises the #362 relationship). Extra
// vendors without expense rows still appear on the directory so demos show
// a realistic mix (freight, staffing, etc.).

const VENDORS: Array<{
  name: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  website?: string;
  quoteAmountCents: number;
  quoteReference: string;
  notes?: string;
}> = [
  {
    name: "Mission Assembly Hall",
    contactName: "Mara Holt",
    contactEmail: "mara.holt@mission-hall.example.invalid",
    contactPhone: "+1 202 555 0101",
    website: "https://mission-hall.example.invalid",
    // Main hall + breakouts package quote (matches Venue expense budget sum)
    quoteAmountCents: 7_300_000,
    quoteReference: "Q-MISSION-ASJ-27-014",
    notes: "Facility master agreement; includes load-in windows and house power.",
  },
  {
    name: "Signal Harbor Networks",
    contactName: "Dev Patel",
    contactEmail: "dev.patel@signal-harbor.example.invalid",
    contactPhone: "+1 202 555 0102",
    website: "https://signal-harbor.example.invalid",
    quoteAmountCents: 450_000,
    quoteReference: "Q-SIGNALHARBOR-8821",
    notes: "Dedicated uplink + spare last-mile path for livestream.",
  },
  {
    name: "Comet Watch Security",
    contactName: "Jules Ortega",
    contactEmail: "jules.ortega@comet-watch.example.invalid",
    contactPhone: "+1 202 555 0103",
    quoteAmountCents: 320_000,
    quoteReference: "Q-COMETWATCH-4410",
    notes: "Overnight lockup + badge-door coverage both nights.",
  },
  {
    name: "Orbit Catering Co.",
    contactName: "Sable Quinn",
    contactEmail: "sable.quinn@orbit-catering.example.invalid",
    contactPhone: "+1 202 555 0110",
    website: "https://orbit-catering.example.invalid",
    // Coffee + lunch service combined quote
    quoteAmountCents: 6_000_000,
    quoteReference: "Q-ORBIT-ASJ-2027",
    notes: "Allergen-labeled stations; crew meal window built into Day 2 lunch.",
  },
  {
    name: "Downtown Skyline Events",
    contactName: "Noah Reyes",
    contactEmail: "noah.reyes@skyline-events.example.invalid",
    contactPhone: "+1 202 555 0111",
    website: "https://skyline-events.example.invalid",
    quoteAmountCents: 1_500_000,
    quoteReference: "Q-SKY-REC-09",
    notes: "Speaker & sponsor reception — outdoor terrace weather backup included.",
  },
  {
    name: "Launchpad AV",
    contactName: "Ivy Chen",
    contactEmail: "ivy.chen@launchpad-av.example.invalid",
    contactPhone: "+1 202 555 0120",
    website: "https://launchpad-av.example.invalid",
    // Main stage + breakout AV package
    quoteAmountCents: 4_300_000,
    quoteReference: "Q-LPAV-7781",
    notes: "LED wall, FOH mix, breakout kits; tech scout two weeks prior.",
  },
  {
    name: "Signal Relay Media",
    contactName: "Theo Marsh",
    contactEmail: "theo.marsh@signal-relay.example.invalid",
    contactPhone: "+1 202 555 0121",
    website: "https://signal-relay.example.invalid",
    quoteAmountCents: 1_800_000,
    quoteReference: "Q-SRM-LIVE-33",
    notes: "Livestream + multi-cam record; 48h turnaround on session cuts.",
  },
  {
    name: "Nebula Ads Desk",
    contactName: "Priya Nadir",
    contactEmail: "priya.nadir@nebula-ads.example.invalid",
    contactPhone: "+1 202 555 0130",
    website: "https://nebula-ads.example.invalid",
    quoteAmountCents: 2_700_000,
    quoteReference: "Q-NAD-SOC-2027",
    notes: "Paid social + retargeting pool; weekly spend report to ops.",
  },
  {
    name: "Perigee Design",
    contactName: "Ellis Quinn",
    contactEmail: "ellis.quinn@perigee-design.example.invalid",
    contactPhone: "+1 202 555 0131",
    website: "https://perigee-design.example.invalid",
    quoteAmountCents: 900_000,
    quoteReference: "Q-PDG-SIGN-12",
    notes: "Design system, wayfinding, and onsite signage art package.",
  },
  {
    name: "Thread Orbit",
    contactName: "Mira Solis",
    contactEmail: "mira.solis@thread-orbit.example.invalid",
    contactPhone: "+1 202 555 0140",
    website: "https://thread-orbit.example.invalid",
    quoteAmountCents: 1_200_000,
    quoteReference: "Q-TO-TEE-440",
    notes: "Agent-edition conference tees; size curve from prior demo year.",
  },
  {
    name: "Real-Time Events",
    contactName: "Kip Halberd",
    contactEmail: "kip.halberd@realtime-events.example.invalid",
    contactPhone: "+1 202 555 0141",
    website: "https://realtime-events.example.invalid",
    quoteAmountCents: 350_000,
    quoteReference: "Q-RTE-BADGE-07",
    notes: "Badge stock, lanyards, and onsite print spare kit.",
  },
  // Directory-only vendors (no expense rows yet) — freight + floor staffing
  // so the vendors page shows a full production mix beyond the expense sheet.
  {
    name: "Apogee Freight Collective",
    contactName: "Reed Calder",
    contactEmail: "reed.calder@apogee-freight.example.invalid",
    contactPhone: "+1 202 555 0150",
    website: "https://apogee-freight.example.invalid",
    quoteAmountCents: 875_000,
    quoteReference: "Q-AFC-INBOUND-19",
    notes: "Inbound/outbound exhibitor freight + empty storage during show.",
  },
  {
    name: "Stellar Floor Staffing",
    contactName: "Noor Hale",
    contactEmail: "noor.hale@stellar-floor.example.invalid",
    contactPhone: "+1 202 555 0151",
    website: "https://stellar-floor.example.invalid",
    quoteAmountCents: 640_000,
    quoteReference: "Q-SFS-CREW-2027",
    notes: "Badge checkers, room monitors, and overnight floor leads.",
  },
  {
    name: "Lumen Print & Signage",
    contactName: "Anya Cruz",
    contactEmail: "anya.cruz@lumen-print.example.invalid",
    contactPhone: "+1 202 555 0152",
    website: "https://lumen-print.example.invalid",
    quoteAmountCents: 420_000,
    quoteReference: "Q-LPS-PRINT-55",
    notes: "Rigid foam boards, stage headers, and last-mile reprint window.",
  },
  {
    name: "Helios Captioning Co.",
    contactName: "Len Voss",
    contactEmail: "len.voss@helios-caption.example.invalid",
    contactPhone: "+1 202 555 0153",
    website: "https://helios-caption.example.invalid",
    quoteAmountCents: 280_000,
    quoteReference: "Q-HCC-CART-2027",
    notes: "Live CART on keynotes plus two captioned breakout rooms.",
  },
  {
    name: "Aperture Drift Studio",
    contactName: "Cora Baines",
    contactEmail: "cora.baines@aperture-drift.example.invalid",
    contactPhone: "+1 202 555 0154",
    website: "https://aperture-drift.example.invalid",
    quoteAmountCents: 510_000,
    quoteReference: "Q-ADS-PHOTO-08",
    notes: "Two-day stills + highlight reel; speaker headshots on load-in day.",
  },
];

// ─── Expenses ──────────────────────────────────────────────

const EXPENSES: Array<{
  name: string;
  description: string;
  items: Array<{
    description: string;
    vendor?: string;
    budgetedCents: number;
    actualCents?: number;
    paid?: boolean;
    notes?: string;
  }>;
}> = [
  {
    name: "Venue",
    description: "Facility rental, deposits, and onsite services.",
    items: [
      {
        description: "Main hall + breakout package (2 days)",
        vendor: "Mission Assembly Hall",
        budgetedCents: 5_500_000,
        actualCents: 5_200_000,
        paid: true,
      },
      {
        description: "Meeting rooms (breakouts + workshop lab)",
        vendor: "Mission Assembly Hall",
        budgetedCents: 1_800_000,
        actualCents: 1_750_000,
        paid: true,
      },
      {
        description: "Internet / dedicated uplink",
        vendor: "Signal Harbor Networks",
        budgetedCents: 450_000,
        actualCents: 480_000,
        paid: false,
      },
      {
        description: "Security & overnight lockup",
        vendor: "Comet Watch Security",
        budgetedCents: 320_000,
      },
    ],
  },
  {
    name: "Catering",
    description: "Meals, coffee, receptions, and crew feed.",
    items: [
      {
        description: "Day 1 coffee + light breakfast",
        vendor: "Orbit Catering Co.",
        budgetedCents: 1_200_000,
        actualCents: 1_150_000,
        paid: true,
      },
      {
        description: "Day 2 lunch service",
        vendor: "Orbit Catering Co.",
        budgetedCents: 4_800_000,
        actualCents: 4_650_000,
        paid: false,
      },
      {
        description: "Speaker & sponsor reception",
        vendor: "Downtown Skyline Events",
        budgetedCents: 1_500_000,
      },
      {
        description: "Staff / volunteer meals",
        budgetedCents: 600_000,
        notes: "Includes green room snacks.",
      },
    ],
  },
  {
    name: "AV/Production",
    description: "Stage, recording, livestream, and breakout AV.",
    items: [
      {
        description: "Main stage LED + audio package",
        vendor: "Launchpad AV",
        budgetedCents: 3_200_000,
        actualCents: 3_100_000,
        paid: true,
      },
      {
        description: "Breakout room projectors & mics",
        vendor: "Launchpad AV",
        budgetedCents: 1_100_000,
        actualCents: 1_050_000,
        paid: true,
      },
      {
        description: "Livestream + recording crew",
        vendor: "Signal Relay Media",
        budgetedCents: 1_800_000,
      },
      {
        description: "Simulcast backup uplink",
        budgetedCents: 400_000,
        notes: "Contingency line; may not fire.",
      },
    ],
  },
  {
    name: "Marketing",
    description: "Ads, design, and community promotion.",
    items: [
      {
        description: "Social ad placement",
        vendor: "Nebula Ads Desk",
        budgetedCents: 2_700_000,
        actualCents: 2_400_000,
        paid: true,
      },
      {
        description: "Design system + onsite signage art",
        vendor: "Perigee Design",
        budgetedCents: 900_000,
        actualCents: 920_000,
        paid: true,
      },
      {
        description: "Influencer / community amplification",
        budgetedCents: 500_000,
      },
      {
        description: "Email ESP incremental sends",
        budgetedCents: 250_000,
      },
    ],
  },
  {
    name: "Speaker Travel",
    description: "Travel stipends and lodging support for invited speakers.",
    items: [
      {
        description: "Keynote travel — Dr. Nebula Vex",
        budgetedCents: 180_000,
        actualCents: 165_000,
        paid: true,
      },
      {
        description: "Keynote travel — Cmdr. Quasar Lune",
        budgetedCents: 220_000,
        actualCents: 210_000,
        paid: true,
      },
      {
        description: "Workshop facilitators (3)",
        budgetedCents: 450_000,
      },
      {
        description: "General speaker stipend pool",
        budgetedCents: 1_200_000,
        notes: "Allocated by need; not all will draw.",
      },
    ],
  },
  {
    name: "Swag",
    description: "Attendee gifts, badges, and booth giveaways.",
    items: [
      {
        description: "Conference tees (agent edition)",
        vendor: "Thread Orbit",
        budgetedCents: 1_200_000,
        actualCents: 1_180_000,
        paid: true,
      },
      {
        description: "Badge stock + lanyards",
        vendor: "Real-Time Events",
        budgetedCents: 350_000,
        actualCents: 340_000,
        paid: true,
      },
      {
        description: "Sticker packs & patch set",
        budgetedCents: 180_000,
      },
      {
        description: "VIP gift kits",
        budgetedCents: 400_000,
      },
    ],
  },
];

// ─── Registrations / scholarships ──────────────────────────

const REGISTRATIONS: Array<{
  firstName: string;
  lastName: string;
  email: string;
  organization: string;
  jobTitle: string;
  ticketName: string;
  xHandle?: string;
  /**
   * Every RegistrationStatus is represented across this list on purpose, so
   * status-filtered organizer views and check-in flows all have demo data.
   */
  status?:
    | "CONFIRMED"
    | "CHECKED_IN"
    | "PENDING"
    | "GROUP_RESERVED"
    | "CANCELLED";
  paidAmountCents?: number;
  /**
   * When set, the registration create writes Registration.discountCodeId.
   * The organizer "completed" count is derived from those links (not from
   * DiscountCode.uses), so uses must equal the linked counting-status rows.
   */
  discountCode?: "COMMUNITY15" | "TEAMORBIT75" | "CREWLIMIT10";
}> = [
  {
    firstName: "Aria",
    lastName: "Kepler",
    email: "aria.kepler@demo.space",
    organization: "Mission Control Events",
    jobTitle: "Show Caller",
    ticketName: "VIP",
    xHandle: "@AriaKepler",
    status: "CONFIRMED",
    paidAmountCents: 99_900,
    discountCode: "TEAMORBIT75",
  },
  {
    firstName: "Bo",
    lastName: "Tsiolkovsky",
    email: "bo.t@demo.space",
    organization: "Launchpad Nine",
    jobTitle: "Founder",
    ticketName: "Early Bird",
    status: "CONFIRMED",
    paidAmountCents: 29_900,
    discountCode: "COMMUNITY15",
  },
  {
    firstName: "Cyra",
    lastName: "Valles",
    email: "cyra.valles@demo.space",
    organization: "Kepler Institute of Coordination",
    jobTitle: "PhD Candidate",
    ticketName: "Student",
    status: "CONFIRMED",
    paidAmountCents: 9_900,
    discountCode: "COMMUNITY15",
  },
  {
    firstName: "Dex",
    lastName: "Mare",
    email: "dex.mare@demo.space",
    organization: "Cosmos Cloud",
    jobTitle: "Data Platform Lead",
    ticketName: "General Admission",
    status: "CHECKED_IN",
    paidAmountCents: 49_900,
    discountCode: "TEAMORBIT75",
  },
  {
    firstName: "Elara",
    lastName: "Sagan",
    email: "elara.sagan@demo.space",
    organization: "Outer Commons Institute",
    jobTitle: "Policy Fellow",
    ticketName: "General Admission",
    status: "CONFIRMED",
    paidAmountCents: 49_900,
    discountCode: "COMMUNITY15",
  },
  {
    firstName: "Finn",
    lastName: "Apogee",
    email: "finn.apogee@demo.space",
    organization: "Robo-Concierge Labs",
    jobTitle: "Product Engineer",
    ticketName: "Workshop Pass",
    status: "PENDING",
    paidAmountCents: 14_900,
  },
  {
    firstName: "Gia",
    lastName: "Rille",
    email: "gia.rille@demo.space",
    organization: "Independent",
    jobTitle: "Community Organizer",
    ticketName: "Early Bird",
    status: "CONFIRMED",
    paidAmountCents: 29_900,
    discountCode: "COMMUNITY15",
  },
  {
    firstName: "Hux",
    lastName: "Perigee",
    email: "hux.perigee@demo.space",
    organization: "Nebula Compute",
    jobTitle: "Agent Platform Architect",
    ticketName: "VIP",
    status: "CONFIRMED",
    paidAmountCents: 99_900,
    discountCode: "TEAMORBIT75",
  },

  // Profile-testing cohort. Between these and the eight above, every ticket
  // type has at least one registration, every TicketRoleKind is represented,
  // and every RegistrationStatus appears at least once.
  {
    firstName: "Pip",
    lastName: "Nova",
    email: "pip.nova@demo.space",
    organization: "Proximal Transit Guild",
    jobTitle: "Queue Analyst",
    ticketName: "General Admission",
    xHandle: "@PipNova",
    status: "CHECKED_IN",
    paidAmountCents: 49_900,
    discountCode: "COMMUNITY15",
  },
  {
    firstName: "Jax",
    lastName: "Helix",
    email: "jax.helix@demo.space",
    organization: "Stellar Dynamics",
    jobTitle: "Solutions Engineer",
    ticketName: "Early Bird",
    status: "CHECKED_IN",
    paidAmountCents: 29_900,
    discountCode: "TEAMORBIT75",
  },
  {
    firstName: "Remy",
    lastName: "Drift",
    email: "remy.drift@demo.space",
    organization: "Ring Dust Analytics",
    jobTitle: "Principal Researcher",
    ticketName: "VIP",
    status: "CONFIRMED",
    paidAmountCents: 99_900,
    discountCode: "TEAMORBIT75",
  },
  {
    firstName: "Sable",
    lastName: "Orbit",
    email: "sable.orbit@demo.space",
    organization: "Orbit Desk Systems",
    jobTitle: "Field Reliability Engineer",
    ticketName: "Workshop Pass",
    xHandle: "@SableOrbit",
    status: "CONFIRMED",
    paidAmountCents: 14_900,
    discountCode: "CREWLIMIT10",
  },
  {
    firstName: "Tessa",
    lastName: "Quark",
    email: "tessa.quark@demo.space",
    organization: "Cosmos Cloud",
    jobTitle: "Staff Data Engineer",
    ticketName: "General Admission",
    status: "PENDING",
  },
  {
    firstName: "Odo",
    lastName: "Marsh",
    email: "odo.marsh@demo.space",
    organization: "Orbital Freight Co",
    jobTitle: "Dock Supervisor",
    ticketName: "Vendor Pass",
    status: "CONFIRMED",
    paidAmountCents: 19_900,
    discountCode: "CREWLIMIT10",
  },
  {
    firstName: "Wren",
    lastName: "Callisto",
    email: "wren.callisto@demo.space",
    organization: "Rural makerspace network",
    jobTitle: "Program Lead",
    ticketName: "Student",
    status: "CONFIRMED",
    paidAmountCents: 9_900,
    discountCode: "COMMUNITY15",
  },
  {
    firstName: "Bexx",
    lastName: "Torro",
    email: "bexx.torro@demo.space",
    organization: "Outer Commons Institute",
    jobTitle: "Standards Liaison",
    ticketName: "Speaker Guest",
    status: "CONFIRMED",
  },
  {
    firstName: "Sol",
    lastName: "Ferrier",
    email: "sol.ferrier@demo.space",
    organization: "Robo-Concierge Labs",
    jobTitle: "Concierge Systems Tech",
    ticketName: "Volunteer Pass",
    status: "CHECKED_IN",
  },
  {
    firstName: "Nia",
    lastName: "Ostrom",
    email: "nia.ostrom@demo.space",
    organization: "Horizon Event Corps",
    jobTitle: "Head of Operations",
    ticketName: "Vendor Pass",
    xHandle: "@NiaOstrom",
    status: "GROUP_RESERVED",
    discountCode: "CREWLIMIT10",
  },
  {
    firstName: "Kip",
    lastName: "Halberd",
    email: "kip.halberd@demo.space",
    organization: "Foldspace Startups",
    jobTitle: "Shop Foreman",
    ticketName: "Volunteer Pass",
    status: "GROUP_RESERVED",
  },
  {
    firstName: "Vala",
    lastName: "Reyes",
    email: "vala.reyes@demo.space",
    organization: "Signal Glass Co",
    jobTitle: "Interaction Designer",
    ticketName: "General Admission",
    status: "CANCELLED",
  },
  {
    firstName: "Grum",
    lastName: "Tock",
    email: "grum.tock@demo.space",
    organization: "Ringside Analytics",
    jobTitle: "Inventory Modeler",
    ticketName: "Scholarship Comp",
    status: "CONFIRMED",
  },
  {
    firstName: "Echo",
    lastName: "Lindqvist",
    email: "echo.lindqvist@demo.space",
    organization: "Aether Ops",
    jobTitle: "Site Reliability Lead",
    ticketName: "Speaker Guest",
    status: "PENDING",
  },
  {
    firstName: "Tam",
    lastName: "Osei",
    email: "tam.osei@demo.space",
    organization: "Kepler Institute of Coordination",
    jobTitle: "Postdoctoral Fellow",
    ticketName: "Student",
    status: "CONFIRMED",
    paidAmountCents: 9_900,
    discountCode: "COMMUNITY15",
  },

  // The four approved scholarship recipients, registered against the comped
  // ticket their award grants. ScholarshipApplication has no avatar column, so
  // this registration is also what gives each recipient a face in the UI.
  {
    firstName: "Ivy",
    lastName: "Corona",
    email: "ivy.corona@demo.space",
    organization: "Community College of the Outer Banks",
    jobTitle: "Student",
    ticketName: "Scholarship Comp",
    status: "CONFIRMED",
  },
  {
    firstName: "Jules",
    lastName: "Transit",
    email: "jules.transit@demo.space",
    organization: "Career switcher (ex-hospitality)",
    jobTitle: "Career Switcher",
    ticketName: "Scholarship Comp",
    status: "CONFIRMED",
  },
  {
    firstName: "Kira",
    lastName: "Apsis",
    email: "kira.apsis@demo.space",
    organization: "Veterans in Orbit nonprofit",
    jobTitle: "Program Coordinator",
    ticketName: "Scholarship Comp",
    status: "CHECKED_IN",
  },
  {
    firstName: "Lex",
    lastName: "Umbra",
    email: "lex.umbra@demo.space",
    organization: "Rural makerspace network",
    jobTitle: "Makerspace Organizer",
    ticketName: "Scholarship Comp",
    status: "PENDING",
  },
];

/**
 * Organizer "completed" usage counts Registration rows in these statuses
 * that have discountCodeId set (`src/lib/ticketing-data.ts`). PENDING and
 * CANCELLED do not increment that count.
 */
const DISCOUNT_COMPLETED_STATUSES = new Set([
  "CONFIRMED",
  "CHECKED_IN",
  "GROUP_RESERVED",
]);

function countingRedemptions(
  code: NonNullable<(typeof REGISTRATIONS)[number]["discountCode"]>,
): number {
  return REGISTRATIONS.filter((r) => r.discountCode === code).length;
}

for (const r of REGISTRATIONS) {
  if (!r.discountCode) continue;
  const status = r.status ?? "CONFIRMED";
  if (!DISCOUNT_COMPLETED_STATUSES.has(status)) {
    throw new Error(
      `Seed discount ${r.discountCode} is on ${r.firstName} ${r.lastName} with status ${status}; organizer completed counts only CONFIRMED / CHECKED_IN / GROUP_RESERVED`,
    );
  }
}

/** Public directory cards show only fields opted on; missing keys are hidden. */
const DIRECTORY_FIELDS_SHOWN: Record<
  "name" | "photo" | "company" | "title" | "bio" | "interests" | "socials",
  boolean
> = {
  name: true,
  photo: true,
  company: true,
  title: true,
  bio: true,
  interests: true,
  socials: true,
};

/**
 * #1798 — DirectoryProfile rows for a subset of already-seeded registrations.
 * 10 opted-in attendees (not every registrant). Bios match the existing
 * role/company on REGISTRATIONS. Contact policy covers all three enum values.
 */
const DIRECTORY_PROFILES: Array<{
  email: string;
  contactPolicy: DirectoryContactPolicy;
  bio: string;
  interests: string[];
  xHandle?: string;
  linkedinUrl?: string;
  websiteUrl?: string;
  githubUrl?: string;
  fieldVisibility?: Partial<typeof DIRECTORY_FIELDS_SHOWN>;
}> = [
  {
    email: "aria.kepler@demo.space",
    contactPolicy: "EVERYONE",
    bio: "Calls the two-day run-of-show for Mission Control Events. At Space Jam to steal bounded-agent patterns for the minute the keynote mic dies and the lobby is already a black hole.",
    interests: ["run-of-show", "check-in agents", "live ops"],
    xHandle: "@AriaKepler",
    linkedinUrl: "https://example.org/profiles/aria-kepler-demo",
  },
  {
    email: "bo.t@demo.space",
    contactPolicy: "MUTUAL_ONLY",
    bio: "Second-time founder at Launchpad Nine, still recovering from a badge-printer fire drill. Looking for operators who have shipped check-in agents that survive day-of heat.",
    interests: ["early-stage event tech", "badge printing", "founder war stories"],
    websiteUrl: "https://launchpad-nine.example.invalid",
  },
  {
    email: "cyra.valles@demo.space",
    contactPolicy: "EVERYONE",
    bio: "PhD candidate at the Kepler Institute of Coordination studying agent handoffs under time pressure. Here for Astro-Ethics and anyone willing to argue about kill switches over coffee.",
    interests: ["agent coordination", "astro-ethics", "kill switches"],
    githubUrl: "https://example.org/code/cyra-valles",
  },
  {
    email: "dex.mare@demo.space",
    contactPolicy: "MUTUAL_ONLY",
    bio: "Keeps Cosmos Cloud's live-event telemetry readable when session heat and queue depth disagree. Hunting for decision logs that ops will actually open.",
    interests: ["telemetry", "session heat", "decision logs"],
    linkedinUrl: "https://example.org/profiles/dex-mare-demo",
  },
  {
    email: "elara.sagan@demo.space",
    contactPolicy: "NOBODY",
    bio: "Policy fellow at Outer Commons Institute writing consent rules for guest systems. Happy to be found in the directory; not taking cold messages — find me at the ethics sessions instead.",
    interests: ["consent", "guest systems", "event-agent policy"],
    fieldVisibility: { ...DIRECTORY_FIELDS_SHOWN, socials: false },
  },
  {
    email: "gia.rille@demo.space",
    contactPolicy: "EVERYONE",
    bio: "Independent community organizer who still believes agents should say please. Building a meetup circuit and looking for polite concierge patterns, not vendor pitches.",
    interests: ["community organizing", "polite agents", "meetups"],
    websiteUrl: "https://gia-rille.example.invalid",
  },
  {
    email: "hux.perigee@demo.space",
    contactPolicy: "MUTUAL_ONLY",
    bio: "Architects scheduling agents at Nebula Compute — the ones that draft the grid so humans only approve the deltas. Mutuals only; the inbox is a load-bearing wall.",
    interests: ["scheduling agents", "room assignment", "approval deltas"],
    linkedinUrl: "https://example.org/profiles/hux-perigee-demo",
  },
  {
    email: "pip.nova@demo.space",
    contactPolicy: "EVERYONE",
    bio: "Measures lobby queues for the Proximal Transit Guild and volunteers on badge print when the agents need a human override. Always down to talk flow, never down to talk synergy.",
    interests: ["queue theory", "volunteer ops", "badge print"],
    xHandle: "@PipNova",
  },
  {
    email: "jax.helix@demo.space",
    contactPolicy: "MUTUAL_ONLY",
    bio: "Implements speaker-booking agents at Stellar Dynamics. Collecting war stories from people who have had to apologize to humans their agents looped.",
    interests: ["speaker CRM", "solutions engineering", "agent apologies"],
    linkedinUrl: "https://example.org/profiles/jax-helix-demo",
  },
  {
    email: "sable.orbit@demo.space",
    contactPolicy: "EVERYONE",
    bio: "On-call for attendee-agent UIs at Orbit Desk Systems — the chat that has to work on lying Wi-Fi between ballrooms. Bring a failed demo, not a slide deck.",
    interests: ["reliability", "attendee chat", "venue wifi"],
    xHandle: "@SableOrbit",
    githubUrl: "https://example.org/code/sable-orbit",
  },
];

/**
 * One paid company group block (#1798). Mirrors createGroupOrder +
 * claimGroupSeat: every seat has a Registration, claimed seats are
 * CONFIRMED with real names, unclaimed paid seats stay PENDING
 * placeholders ("Unclaimed" / "Seat N") with inventory held until
 * claimExpiresAt. TicketType.sold is incremented by quantity to match
 * this file's denormalized sold accounting.
 */
const GROUP_BLOCK_TICKET_NAME = "General Admission";
const GROUP_BLOCK_QUANTITY = 5;
const GROUP_BLOCK_PURCHASER = {
  firstName: "Lumen",
  lastName: "Voss",
  email: "lumen.voss@demo.space",
  organization: "Horizon Event Corps",
} as const;
const GROUP_BLOCK_CLAIM_EXPIRES_AT = new Date("2027-06-14T23:59:59-04:00");
const GROUP_BLOCK_PAID_AT = new Date("2026-08-20T11:00:00-04:00");
const GROUP_BLOCK_REQUEST_KEY = "seed:ai-space-jam:group:horizon-event-corps";
const GROUP_BLOCK_ACCESS_TOKEN = "seed-ai-space-jam-horizon-group";

type GroupBlockSeat = {
  seatNumber: number;
  claimed: boolean;
  firstName: string;
  lastName: string;
  email: string;
  jobTitle: string | null;
  inviteEmail: string | null;
  claimedAt: Date | null;
};

const GROUP_BLOCK_SEATS: GroupBlockSeat[] = [
  {
    seatNumber: 1,
    claimed: true,
    firstName: "Rhea",
    lastName: "Solstice",
    email: "rhea.solstice@demo.space",
    jobTitle: "Program Manager",
    inviteEmail: "rhea.solstice@demo.space",
    claimedAt: new Date("2026-08-22T15:10:00-04:00"),
  },
  {
    seatNumber: 2,
    claimed: true,
    firstName: "Kai",
    lastName: "Deneb",
    email: "kai.deneb@demo.space",
    jobTitle: "Event Producer",
    inviteEmail: "kai.deneb@demo.space",
    claimedAt: new Date("2026-08-25T09:42:00-04:00"),
  },
  {
    seatNumber: 3,
    claimed: true,
    firstName: "Maren",
    lastName: "Helios",
    email: "maren.helios@demo.space",
    jobTitle: "Ops Analyst",
    inviteEmail: "maren.helios@demo.space",
    claimedAt: new Date("2026-08-28T16:05:00-04:00"),
  },
  {
    seatNumber: 4,
    claimed: false,
    firstName: "Unclaimed",
    lastName: "Seat 4",
    email: GROUP_BLOCK_PURCHASER.email,
    jobTitle: null,
    inviteEmail: "nico.apsis@demo.space",
    claimedAt: null,
  },
  {
    seatNumber: 5,
    claimed: false,
    firstName: "Unclaimed",
    lastName: "Seat 5",
    email: GROUP_BLOCK_PURCHASER.email,
    jobTitle: null,
    inviteEmail: "yara.zenith@demo.space",
    claimedAt: null,
  },
];

/**
 * Attach VirtualSession rows to EXISTING high-profile sessions — never
 * create new Session rows for this. URLs are clearly fictional `.demo`
 * hosts, matching this file's sponsor/venue URL convention rather than
 * the real YouTube recordings used by seed-demo-virtual-replays.ts.
 */
const HYBRID_SESSIONS: Array<{
  title: string;
  provider: "YOUTUBE_LIVE" | "ZOOM";
  joinUrl: string;
  hostUrl?: string;
  registrationUrl: string;
  externalId?: string;
}> = [
  {
    title: "Opening Keynote: Let the Agents Run Check-In",
    provider: "YOUTUBE_LIVE",
    joinUrl: "https://youtube.example.invalid/live/ai-space-jam-opening",
    registrationUrl: "https://youtube.example.invalid/live/ai-space-jam-opening?signup=1",
  },
  {
    title: "Keynote: Polite Agents, Hard SLAs",
    provider: "ZOOM",
    joinUrl: "https://zoom.example.invalid/j/ai-space-jam-polite-agents",
    hostUrl: "https://zoom.example.invalid/s/ai-space-jam-polite-agents",
    registrationUrl: "https://zoom.example.invalid/j/ai-space-jam-polite-agents/register",
    externalId: "zj-spacejam-day2-keynote",
  },
  {
    title: "The Robo-Concierge",
    provider: "YOUTUBE_LIVE",
    joinUrl: "https://youtube.example.invalid/live/ai-space-jam-robo-concierge",
    registrationUrl:
      "https://youtube.example.invalid/live/ai-space-jam-robo-concierge?signup=1",
  },
];

const HYBRID_SESSION_TITLES = new Set(HYBRID_SESSIONS.map((h) => h.title));

/**
 * Inert campaign rows (#1798). Creating Broadcast / BroadcastRecipient
 * via Prisma never enqueues Inngest or Resend — do not import either.
 */
const BROADCAST_CREATED_BY = "mira.helm@demo.space";
const BROADCAST_CONFIRMED_AUDIENCE = {
  mode: "segment",
  groups: ["attendees"],
  ticketTypeIds: [] as string[],
  statuses: ["CONFIRMED", "CHECKED_IN"],
  checkedIn: "all",
  individualIds: [] as string[],
  savedSegmentId: null,
  sponsorTierIds: [] as string[],
  volunteerStatuses: [] as string[],
};

const SCHOLARSHIPS: Array<{
  firstName: string;
  lastName: string;
  email: string;
  organization: string;
  category: ScholarshipCategory;
  careerSituation: string;
  whyAttending: string;
  status: "PENDING" | "APPROVED" | "DENIED";
}> = [
  {
    firstName: "Ivy",
    lastName: "Corona",
    email: "ivy.corona@demo.space",
    organization: "Community College of the Outer Banks",
    category: "STUDENT",
    careerSituation:
      "Second-year CS student building check-in agent demos for a campus hackathon club.",
    whyAttending:
      "I want to learn from operators and bring practical agent patterns back to our student events team.",
    status: "APPROVED",
  },
  {
    firstName: "Jules",
    lastName: "Transit",
    email: "jules.transit@demo.space",
    organization: "Career switcher (ex-hospitality)",
    category: "CAREER_TRANSITION",
    careerSituation:
      "Leaving hotel ops for event-tech tooling; self-taught agent frameworks over the last 18 months.",
    whyAttending:
      "Need exposure to real day-of workflows and mentors who have made a similar jump.",
    status: "PENDING",
  },
  {
    firstName: "Kira",
    lastName: "Apsis",
    email: "kira.apsis@demo.space",
    organization: "Veterans in Orbit nonprofit",
    category: "VETERAN",
    careerSituation:
      "Former logistics NCO; now volunteering to train other vets in ops automation skills.",
    whyAttending:
      "To connect our cohort with hiring teams and learn modern agent tooling for live events.",
    status: "PENDING",
  },
  {
    firstName: "Lex",
    lastName: "Umbra",
    email: "lex.umbra@demo.space",
    organization: "Rural makerspace network",
    category: "UNDERREPRESENTED_IN_TECH",
    careerSituation:
      "Runs a rural makerspace teaching teens robotics; limited travel budget.",
    whyAttending:
      "Bring agent-run event curriculum ideas home and show students real career paths.",
    status: "DENIED",
  },
];

// ─── Volunteer needs ───────────────────────────────────────

// ─── FAQ (organizer-editable knowledge base) ───────────────

/**
 * Seeds the same FaqItem rows organizers maintain under
 * Event → Settings → Knowledge Base, so the public /faq page has real content
 * to render. Categories are deliberately used here — the page groups by them
 * when present and falls back to a flat list when absent, and the demo should
 * exercise the grouped path.
 *
 * #740: exactly 10 published FAQs covering attendee staples (attendance,
 * tickets, schedule, venue/parking, code of conduct, accessibility,
 * refunds/transfers, sponsors, CFP, virtual access), plus one unpublished
 * draft that must never appear on the public page.
 */
const FAQ_ITEMS: Array<{
  question: string;
  answer: string;
  category: string;
  isPublished?: boolean;
}> = [
  {
    category: "Tickets & registration",
    question: "Who should attend AI Space Jam?",
    answer:
      "Builders, operators, and curious product people who ship agentic systems — or want to. Engineers, PMs, founders, researcher-adjacent folks, and students are all welcome. You do not need a security clearance or a rocket; you do need an interest in agents that do real work.",
  },
  {
    category: "Tickets & registration",
    question: "What is included with a General Admission ticket?",
    answer:
      "Both days of keynotes and track sessions, the expo floor, lunch on both days, and the evening reception at the Heart of Gold. Workshops are a separate pass because seats are capped at 40 per lab.",
  },
  {
    category: "Tickets & registration",
    question: "Can I transfer or refund my ticket?",
    answer:
      "Transfers are free up to 48 hours before doors open — open your registration confirmation and choose Transfer so your colleague gets a fresh badge and you keep the receipt. Refunds are available through the same cutoff minus a processing fee; after the badge is printed we can still reassign on-site at the registration desk but cannot refund.",
  },
  {
    category: "Schedule",
    question: "Where do I find the schedule, and will it change?",
    answer:
      "The live schedule lives under Schedule in the event nav — filter by day, track, or speaker there. We freeze the published grid one week out; last-minute room swaps and speaker substitutions land as banner notices on the schedule page and in the morning brief email. Workshops stay waitlist-aware, so check your confirmation the night before.",
  },
  {
    category: "Getting here",
    question: "Where is the conference, and where do I park?",
    answer:
      "Mission Assembly Hall, 1 Agent Concourse. The pier garage underneath is the reliable option and validates for the full two days at the registration desk. Street parking on Improbability Drive exists but rarely stays where you left it.",
  },
  {
    category: "Getting here",
    question: "Is the venue accessible?",
    answer:
      "Step-free entry at all main doors, elevators to every breakout level, reserved seating at the front and back of each room, and a quiet room on level 3. ASL interpreters and captioning can be arranged if you note the need on registration at least two weeks out. Service animals are welcome.",
  },
  {
    category: "During the event",
    question: "What is the code of conduct?",
    answer:
      "Be the kind of colleague people want to sit next to. Harassment gets you removed without a refund. Reports go to the ops crew in person or through the incident form, and they are read by a human within minutes, not triaged by an agent.",
  },
  {
    category: "Sponsors & partners",
    question: "How do I become a sponsor or partner?",
    answer:
      "Start on the Sponsors page for the public tier matrix, then email partners@aispacejam.example with your goals (booth, workshop, scholarship underwrite, or brand film). We still have a few Community Partner logo slots and one remaining workshop lab underwrite for this year.",
  },
  {
    category: "CFP & speaking",
    question: "How do I submit a talk or workshop?",
    answer:
      "Open Participate → Submit a Talk and pitch a 25-minute track talk, a 45-minute deep dive, or a hands-on workshop lab. We care more about a concrete demo or war story than a vendor pitch. The CFP closes six weeks before doors; decisions go out about two weeks later with a speaker kit if you are accepted.",
  },
  {
    category: "Virtual access",
    question: "Is there a virtual or remote attendance option?",
    answer:
      "Yes — the Virtual ticket streams keynotes and selected track sessions live, with a moderated chat and a shared expo booth corridor. Workshops and the Heart of Gold reception stay in-person only. Recordings of streamed sessions land in the attendee archive about two weeks after the event; virtual badge holders get the same archive access as General Admission.",
  },
  {
    // Left unpublished on purpose: exercises the isPublished filter so the demo
    // proves drafts never leak to the public page (#740 / #662).
    category: "During the event",
    question: "INTERNAL DRAFT — do not publish",
    answer:
      "This item exists so the demo has an unpublished row. If you can read this on the public FAQ page, the isPublished filter has regressed.",
    isPublished: false,
  },
];

const VOLUNTEER_NEEDS: Array<{
  title: string;
  description: string;
  slotsNeeded: number;
  location: string;
  day: typeof DAY1 | typeof DAY2;
  start: string;
  end: string;
  signups: Array<{
    name: string;
    email: string;
    notes?: string;
    status: "SIGNED_UP" | "CONFIRMED" | "CANCELLED";
  }>;
}> = [
  {
    title: "Agent Check-in Crew",
    description:
      "Badge printing backup, smile deployment, and gentle queue shepherding when the agents need a human override.",
    slotsNeeded: 8,
    location: "Main lobby",
    day: DAY1,
    start: "07:30",
    end: "11:00",
    signups: [
      {
        name: "Pip Nova",
        email: "pip.nova@demo.space",
        notes: "Happy to print badges for hours.",
        status: "CONFIRMED",
      },
      {
        name: "Sol Ferrier",
        email: "sol.ferrier@demo.space",
        notes: "Already on a Volunteer Pass — can open the desk at 07:30.",
        status: "CONFIRMED",
      },
    ],
  },
  {
    title: "Workshop Lab Runners",
    description: "Help facilitators with power, Wi-Fi, and lost-laptops recovery.",
    slotsNeeded: 6,
    location: "Workshop lab",
    day: DAY1,
    start: "14:45",
    end: "17:30",
    signups: [
      {
        name: "Finn Apogee",
        email: "finn.apogee@demo.space",
        notes: "Comfortable with spare HDMI and the lab switch.",
        status: "CONFIRMED",
      },
      {
        name: "Cyra Valles",
        email: "cyra.valles@demo.space",
        notes: "Can cover the second half if a lab overruns.",
        status: "SIGNED_UP",
      },
    ],
  },
  {
    title: "Expo Floor Rovers",
    description: "Point attendees at booths, restrooms, and the good coffee.",
    slotsNeeded: 5,
    location: "Exhibit Hall",
    day: DAY2,
    start: "09:00",
    end: "13:00",
    signups: [
      {
        name: "Gia Rille",
        email: "gia.rille@demo.space",
        notes: "Knows the floor map from last year's demo run.",
        status: "CONFIRMED",
      },
    ],
  },
];

// ─── Venue helpers ─────────────────────────────────────────

async function resolveVenue(prisma: PrismaClient): Promise<{
  id: string;
  name: string;
}> {
  // The six room names and seed Wi-Fi marker identify the old owned fixture.
  // Shared/operator venues and rooms referenced by another event are excluded.
  const roomNames = ["Main Stage — Mission Deck", "Breakout A — Agentic Ops",
    "Breakout B — Logistics Bay", "Breakout C — Concierge Lounge",
    "Workshop Lab — Agent Garage", "Keynote Overflow"];
  const legacy = await prisma.venue.findMany({
    where: {
      name: "Orbital Assembly Hall", wifiNetwork: "AI-Space-Jam-Demo",
      events: { every: { slug: EVENT_SLUG } }, boothLayouts: { none: {} },
      rooms: { some: {}, every: { name: { in: roomNames },
        sessions: { every: { event: { slug: EVENT_SLUG } } },
        tracks: { every: { event: { slug: EVENT_SLUG } } } } },
    },
    include: { rooms: true, events: { select: { slug: true, seedBatch: true } } },
  });
  const ownedLegacy = legacy.filter((venue) => venue.rooms.length === roomNames.length &&
    new Set(venue.rooms.map((room) => room.name)).size === roomNames.length);
  // Names and Wi-Fi markers alone never prove seed ownership.
  const current = await prisma.venue.findFirst({
    where: { name: "Mission Assembly Hall", wifiNetwork: "AI-Space-Jam-Demo",
      events: { some: { slug: EVENT_SLUG, seedBatch: { startsWith: "seed-ai-space-jam:" } }, every: { slug: EVENT_SLUG } }, boothLayouts: { none: {} },
      rooms: { every: {
        sessions: { every: { event: { slug: EVENT_SLUG } } },
        tracks: { every: { event: { slug: EVENT_SLUG } } },
      } },
    },
    select: { id: true, name: true },
  });
  const existing = current ?? ownedLegacy.find((venue) => venue.events.some((event) => event.seedBatch?.startsWith("seed-ai-space-jam:")));
  if (existing) {
    const updated = await prisma.venue.update({
      where: { id: existing.id },
      data: { name: "Mission Assembly Hall", address: "1 Agent Concourse",
        city: "Example City", state: "EX", zip: "00000", country: "US",
        website: "https://mission-assembly-hall.example.invalid" },
      select: { id: true, name: true },
    });
    // Clean up an orphan left by the former create-on-rename path only when
    // neither its venue nor any room has acquired an operator reference.
    for (const orphan of ownedLegacy.filter((venue) => venue.id !== existing.id && !venue.events.length)) {
      await prisma.$transaction(async (tx) => {
        const safe = await tx.venue.findFirst({ where: { id: orphan.id,
          events: { none: {} }, boothLayouts: { none: {} },
          rooms: { every: { sessions: { none: {} }, tracks: { none: {} }, name: { in: roomNames } } },
        } });
        if (!safe) return;
        await tx.room.deleteMany({ where: { venueId: safe.id } });
        await tx.venue.delete({ where: { id: safe.id } });
      });
    }
    return updated;
  }

  const created = await prisma.venue.create({
    data: {
      name: "Mission Assembly Hall",
      address: "1 Agent Concourse",
      city: "Example City",
      state: "EX",
      zip: "00000",
      country: "US",
      website: "https://mission-assembly-hall.example.invalid",
      parkingInfo: "Demo venue — fictional space-themed hall for AI Space Jam.",
      accessibilityInfo: "Step-free main entrances; elevators to all breakout levels.",
      wifiNetwork: "AI-Space-Jam-Demo",
      rooms: {
        create: [
          {
            name: "Main Stage — Mission Deck",
            capacity: 2000,
            roomType: "MAIN_STAGE",
            floor: "1",
          },
          {
            name: "Breakout A — Agentic Ops",
            capacity: 300,
            roomType: "BREAKOUT",
            floor: "2",
          },
          {
            name: "Breakout B — Logistics Bay",
            capacity: 250,
            roomType: "BREAKOUT",
            floor: "2",
          },
          {
            name: "Breakout C — Concierge Lounge",
            capacity: 200,
            roomType: "BREAKOUT",
            floor: "2",
          },
          {
            name: "Workshop Lab — Agent Garage",
            capacity: 80,
            roomType: "WORKSHOP",
            floor: "3",
          },
          {
            name: "Keynote Overflow",
            capacity: 500,
            roomType: "KEYNOTE",
            floor: "1",
          },
        ],
      },
    },
    select: { id: true, name: true },
  });
  console.log(`   created fictional venue: ${created.name} (${created.id})`);
  return created;
}

/**
 * A second venue, deliberately not the event's own, so the demo exercises an
 * offsite session. Flavour is a nod to Douglas Adams; the copy is original.
 */
async function resolveOffsiteVenue(prisma: PrismaClient): Promise<{
  id: string;
  name: string;
}> {
  // Offsite ownership comes from a seed-stamped session on the demo event.
  const existing = await prisma.venue.findFirst({
    where: { name: "The Heart of Gold", address: "42 Improbability Drive", wifiNetwork: "HeartOfGold-Guest",
      events: { every: { slug: EVENT_SLUG } }, boothLayouts: { none: {} },
      rooms: { some: { sessions: { some: { seedBatch: { startsWith: "seed-ai-space-jam:" }, event: { slug: EVENT_SLUG, seedBatch: { startsWith: "seed-ai-space-jam:" } } } } }, every: {
        sessions: { every: { event: { slug: EVENT_SLUG } } },
        tracks: { every: { event: { slug: EVENT_SLUG } } },
      } },
    },
    select: { id: true, name: true },
  });
  if (existing) {
    console.log(`   reusing offsite venue: ${existing.name} (${existing.id})`);
    return prisma.venue.update({
      where: { id: existing.id },
      data: { address: "42 Improbability Drive", city: "Example City", state: "EX", zip: "00000",
        country: "US", website: "https://heart-of-gold.example.invalid", mapUrl: "https://maps.example.invalid/heart-of-gold",
        emergencyContact: "Reception desk, +1 202 555 0142 (answers on the second ring, always)" },
      select: { id: true, name: true },
    });
  }

  const created = await prisma.venue.create({
    data: {
      name: "The Heart of Gold",
      address: "42 Improbability Drive",
      city: "Example City",
      state: "EX",
      zip: "00000",
      country: "US",
      website: "https://heart-of-gold.example.invalid",
      mapUrl: "https://maps.example.invalid/heart-of-gold",
      parkingInfo:
        "Valet exists and is very proud of itself. Street parking on Improbability Drive is technically available, though the space you find is rarely the space you were aiming for. The pier garage underneath is reassuringly ordinary and four minutes' walk.",
      accessibilityInfo:
        "Step-free entry from the pier, lift to the observation deck, and quiet seating at the stern. Staff have been asked not to recite the specials unless invited to.",
      wifiNetwork: "HeartOfGold-Guest",
      wifiPassword: "bring-a-towel",
      emergencyContact: "Reception desk, +1 202 555 0142 (answers on the second ring, always)",
      rooms: {
        create: [
          {
            name: OFFSITE_RECEPTION_ROOM,
            capacity: 180,
            roomType: "NETWORKING",
            floor: "Pier",
          },
          {
            name: "Panorama Deck",
            capacity: 120,
            roomType: "NETWORKING",
            floor: "Upper",
          },
        ],
      },
    },
    select: { id: true, name: true },
  });
  console.log(`   created offsite venue: ${created.name} (${created.id})`);
  return created;
}

// ─── Clear children (event-scoped only) ────────────────────

async function clearEventChildren(
  prisma: PrismaClient,
  eventId: string
): Promise<void> {
  console.log("🧹 Clearing existing rows for this event only…");

  const delDirectory = await prisma.directoryProfile.deleteMany({
    where: { eventId },
  });
  console.log(`   directoryProfile: ${delDirectory.count}`);

  const delSignups = await prisma.sessionSignup.deleteMany({
    where: { eventId },
  });
  console.log(`   sessionSignup: ${delSignups.count}`);

  const delVolSignups = await prisma.volunteerSignup.deleteMany({
    where: { eventId },
  });
  console.log(`   volunteerSignup: ${delVolSignups.count}`);
  const delVolNeeds = await prisma.volunteerNeed.deleteMany({
    where: { eventId },
  });
  console.log(`   volunteerNeed: ${delVolNeeds.count}`);

  const delEventReviews = await prisma.eventReview.deleteMany({
    where: { eventId },
  });
  console.log(`   eventReview: ${delEventReviews.count}`);

  const delEventMembers = await prisma.eventMember.deleteMany({
    where: { eventId },
  });
  console.log(`   eventMember: ${delEventMembers.count}`);

  await prisma.scholarshipApplication.updateMany({
    where: { eventId },
    data: {
      registrationId: null,
      discountCodeId: null,
      approvedTicketTypeId: null,
    },
  });
  const delScholarships = await prisma.scholarshipApplication.deleteMany({
    where: { eventId },
  });
  console.log(`   scholarshipApplication: ${delScholarships.count}`);

  const registrationIds = (
    await prisma.registration.findMany({
      where: { eventId },
      select: { id: true },
    })
  ).map((r) => r.id);
  if (registrationIds.length > 0) {
    const delVirtualRegs = await prisma.virtualRegistration.deleteMany({
      where: { registrationId: { in: registrationIds } },
    });
    console.log(`   virtualRegistration: ${delVirtualRegs.count}`);
  }

  // BroadcastRecipient.registrationId has no onDelete (Restrict). Wipe
  // campaigns before registrations; recipients cascade from Broadcast.
  const delBroadcasts = await prisma.broadcast.deleteMany({
    where: { eventId },
  });
  console.log(`   broadcast (+recipients cascade): ${delBroadcasts.count}`);

  const delGroupSeats = await prisma.groupSeat.deleteMany({
    where: { groupOrder: { eventId } },
  });
  console.log(`   groupSeat: ${delGroupSeats.count}`);

  // MediaRegistration.registrationId Restricts Registration delete.
  await prisma.mediaRegistration.updateMany({
    where: { eventId },
    data: { registrationId: null },
  });

  const delRegs = await prisma.registration.deleteMany({ where: { eventId } });
  console.log(`   registration: ${delRegs.count}`);

  const delGroupOrders = await prisma.groupOrder.deleteMany({
    where: { eventId },
  });
  console.log(`   groupOrder: ${delGroupOrders.count}`);

  const delTicketOrders = await prisma.ticketOrder.deleteMany({
    where: { eventId },
  });
  console.log(`   ticketOrder: ${delTicketOrders.count}`);

  const delCodes = await prisma.discountCode.deleteMany({ where: { eventId } });
  console.log(`   discountCode: ${delCodes.count}`);

  const delTickets = await prisma.ticketType.deleteMany({ where: { eventId } });
  console.log(`   ticketType: ${delTickets.count}`);

  const sessionIds = (
    await prisma.session.findMany({
      where: { eventId },
      select: { id: true },
    })
  ).map((s) => s.id);
  if (sessionIds.length > 0) {
    // Session reviews are session-scoped; clear before sessions go away.
    const delReviews = await prisma.sessionReview.deleteMany({
      where: { sessionId: { in: sessionIds } },
    });
    console.log(`   sessionReview: ${delReviews.count}`);

    const delVirtualSessions = await prisma.virtualSession.deleteMany({
      where: { session: { eventId } },
    });
    console.log(`   virtualSession: ${delVirtualSessions.count}`);

    // Unlink CFPs from sessions (sessionId is unique + restrict on Session delete).
    await prisma.cfpSubmission.updateMany({
      where: { eventId, sessionId: { in: sessionIds } },
      data: { sessionId: null },
    });
  } else {
    console.log("   sessionReview: 0");
  }

  // Speaker comms may reference CfpSubmission; clear event-scoped first.
  const delComms = await prisma.speakerComm.deleteMany({ where: { eventId } });
  console.log(`   speakerComm: ${delComms.count}`);

  // CfpScore cascades from CfpSubmission.
  const delCfps = await prisma.cfpSubmission.deleteMany({ where: { eventId } });
  console.log(`   cfpSubmission (+scores cascade): ${delCfps.count}`);

  const delSessions = await prisma.session.deleteMany({ where: { eventId } });
  console.log(`   session (+speakers cascade): ${delSessions.count}`);

  const delTracks = await prisma.track.deleteMany({ where: { eventId } });
  console.log(`   track: ${delTracks.count}`);

  // ExpenseItems may reference Vendor via vendorId (SetNull on vendor delete).
  // Clear expense categories/items first, then event-scoped vendors.
  const delExpenseCats = await prisma.expenseCategory.deleteMany({
    where: { eventId },
  });
  console.log(`   expenseCategory (+items cascade): ${delExpenseCats.count}`);

  const delVendors = await prisma.vendor.deleteMany({ where: { eventId } });
  console.log(`   vendor: ${delVendors.count}`);

  const delComp = await prisma.sponsorCompTicket.deleteMany({
    where: { eventId },
  });
  console.log(`   sponsorCompTicket: ${delComp.count}`);

  // BoothSpace.eventSponsorId Restricts EventSponsor delete — drop the floor
  // first (event-scoped) so re-seed can recreate both.
  const delBooths = await prisma.boothSpace.deleteMany({ where: { eventId } });
  console.log(`   boothSpace: ${delBooths.count}`);

  // MEDIA-kind applications Restrict on SponsorTier; registrations may
  // point at EventSponsor. Clear both before eventSponsor / sponsorTier.
  const delMediaRegs = await prisma.mediaRegistration.deleteMany({
    where: { eventId },
  });
  console.log(`   mediaRegistration: ${delMediaRegs.count}`);
  const delMediaPartnerApps = await prisma.mediaPartnerApplication.deleteMany({
    where: { eventId },
  });
  console.log(`   mediaPartnerApplication: ${delMediaPartnerApps.count}`);

  const eventSponsors = await prisma.eventSponsor.findMany({
    where: { eventId },
    select: { id: true, sponsorId: true },
  });
  const eventSponsorIds = eventSponsors.map((s) => s.id);
  const eventSponsorCompanyIds = [
    ...new Set(eventSponsors.map((s) => s.sponsorId)),
  ];

  if (eventSponsorCompanyIds.length > 0) {
    const delPartnerContacts = await prisma.orgPartnerContact.deleteMany({
      where: { sponsorId: { in: eventSponsorCompanyIds } },
    });
    console.log(`   orgPartnerContact: ${delPartnerContacts.count}`);
  } else {
    console.log("   orgPartnerContact: 0");
  }

  const delEventSponsors = await prisma.eventSponsor.deleteMany({
    where: { eventId },
  });
  console.log(`   eventSponsor: ${delEventSponsors.count}`);

  const delAddOns = await prisma.sponsorAddOn.deleteMany({ where: { eventId } });
  console.log(`   sponsorAddOn: ${delAddOns.count}`);
  const delCommitments = await prisma.sponsorInventoryCommitment.deleteMany({
    where: { eventId },
  });
  console.log(`   sponsorInventoryCommitment: ${delCommitments.count}`);

  // Event-scoped tiers only — never touch global/legacy tiers.
  const delTiers = await prisma.sponsorTier.deleteMany({
    where: { eventId },
  });
  console.log(`   sponsorTier (+benefits cascade): ${delTiers.count}`);
  // NOTE: global Sponsor and Venue rows are intentionally NOT deleted.
}

/**
 * Seed-script twin of `ensureAndListProjectTemplates()`: upsert the curated
 * global Playbook catalog through THIS process's Prisma client. Do not import
 * the helper — it pulls `server-only` `@/lib/db`.
 */
async function ensureCuratedProjectTemplates(
  prisma: PrismaClient,
): Promise<void> {
  for (const tpl of ALL_CURATED_PROJECT_TEMPLATES) {
    const sectionsJson = tpl.sections
      ? (tpl.sections as Prisma.InputJsonValue)
      : Prisma.DbNull;
    const figuresJson = tpl.figures
      ? (tpl.figures as Prisma.InputJsonValue)
      : Prisma.DbNull;
    await prisma.projectTemplate.upsert({
      where: { id: tpl.id },
      create: {
        id: tpl.id,
        name: tpl.name,
        description: tpl.description,
        itemsJson: tpl.items as Prisma.InputJsonValue,
        sectionsJson,
        figuresJson,
        createdByClerkId: null,
      },
      update: {
        name: tpl.name,
        description: tpl.description,
        itemsJson: tpl.items as Prisma.InputJsonValue,
        sectionsJson,
        figuresJson,
      },
    });
  }
}

/**
 * Event-scoped Production Hub wipe. Notes/attachments have no eventId —
 * delete through the task relation. Templates are global and are not touched.
 */
async function clearEventProductionHub(
  prisma: PrismaClient,
  eventId: string,
): Promise<void> {
  const delNotes = await prisma.projectTaskNote.deleteMany({
    where: { task: { eventId } },
  });
  console.log(`   projectTaskNote: ${delNotes.count}`);
  const delAttachments = await prisma.projectTaskAttachment.deleteMany({
    where: { task: { eventId } },
  });
  console.log(`   projectTaskAttachment: ${delAttachments.count}`);
  const delTasks = await prisma.projectTask.deleteMany({
    where: { eventId },
  });
  console.log(`   projectTask: ${delTasks.count}`);
  const delMilestones = await prisma.projectMilestone.deleteMany({
    where: { project: { eventId } },
  });
  console.log(`   projectMilestone: ${delMilestones.count}`);
  const delProjects = await prisma.project.deleteMany({
    where: { eventId },
  });
  console.log(`   project: ${delProjects.count}`);
}

// ─── Main ──────────────────────────────────────────────────

/** Guarded CLI and exported entry point; always constructs its own client. */
export async function seedAiSpaceJamDatabase() {
  assertAiSpaceJamSeedTarget();
  const prisma = createPrismaClient();
  try {
    // ── HARD SAFETY: only ever operate on slug ai-space-jam ──
    const seedBatch = makeSeedBatch("seed-ai-space-jam");

    let event = await prisma.event.findUnique({
      where: { slug: EVENT_SLUG },
      select: {
        id: true,
        slug: true,
        name: true,
        venueId: true,
        startDate: true,
        endDate: true,
        timezone: true,
        features: true,
      },
    });

    if (event && event.slug !== EVENT_SLUG) {
      throw new Error(
        `HARD SAFETY: resolved event slug is '${event.slug}', expected '${EVENT_SLUG}'. Aborting.`
      );
    }

    console.log("🏟️  Resolving venue…");
    const venue = await resolveVenue(prisma);
    const offsiteVenue = await resolveOffsiteVenue(prisma);

    if (!event) {
      console.log(
        `\n✨ Creating event slug='${EVENT_SLUG}' (self-contained sample demo)…`
      );
      event = await prisma.event.create({
        data: {
          seedBatch,
          name: EVENT_NAME,
          slug: EVENT_SLUG,
          description:
            "AI Space Jam — a playful two-day sample conference where autonomous agents run check-in, scheduling, logistics, and concierge, while humans keep the judgment calls. Fictional, copyright-safe demo content for ConferenceOS; not a real speaker lineup.",
          startDate: et(DAY1, "08:00"),
          endDate: et(DAY2, "18:00"),
          venueId: venue.id,
          // Standing brand lockup on the event public page (#918).
          logoUrl: EVENT_LOGO_URL,
          bannerUrl: EVENT_FEATURE_IMAGE_URL,
          status: "PUBLISHED",
          scheduleStatus: "PUBLISHED",
          schedulePublishedAt: new Date(),
          timezone: "America/New_York",
          demoMode: true,
          hashtag: "#AISpaceJam",
          themePrimaryColor: "#307FE2",
          themeAccentColor: "#EF8B39",
          themeDarkBg: "#0B1220",
          agentName: "Aiden",
          agentContext:
            "AI Space Jam (slug ai-space-jam) is a fictional two-day demo conference (June 15–16, 2027) about using AI and autonomous agents to run live events. Tracks: Agentic Operations, Autonomous Logistics, Robo-Concierge, Mission Control (Ops), Launchpad (Startups), Astro-Ethics. Three workshops. All speakers and sponsors are fictional.",
          agentGreeting:
            "Welcome to AI Space Jam — the sample playground where agents run the event. Ask me about tracks, workshops, tickets, or the expo.",
          ticketSaleOpen: true,
          scholarshipOpen: true,
          cfpOpen: true,
          supportEmail: "sponsors@ai-space-jam.example.invalid",
          codeOfConduct: `AI Space Jam Code of Conduct\n\nWe are committed to a harassment-free conference for everyone. Be excellent to each other. Report concerns to sponsors@ai-space-jam.example.invalid. This is sample demo policy content.`,
          privacyPolicy: `AI Space Jam Privacy Policy\n\nWe collect registration and volunteer data only to operate the event. Contact sponsors@ai-space-jam.example.invalid for data requests. This is sample demo policy content.`,
          termsOfService: `AI Space Jam Terms of Service\n\nTickets and sponsorships are subject to these demo terms. Not a real commercial offer. Contact sponsors@ai-space-jam.example.invalid.`,
          refundPolicy: `AI Space Jam Refund Policy\n\nDemo event: refunds are simulated. For a real event, organizers would state cut-off dates here.`,
          features: mergeEventFeatures(null, { attendee_directory: true }),
        },
        select: {
          id: true,
          slug: true,
          name: true,
          venueId: true,
          startDate: true,
          endDate: true,
          timezone: true,
          features: true,
        },
      });
      console.log(`   created event id=${event.id}`);
    } else {
      console.log(
        `\n✅ Found existing event id=${event.id} slug=${event.slug} — will clear children and repopulate`
      );
      if (event.slug !== EVENT_SLUG) {
        throw new Error(
          `HARD SAFETY: event slug mismatch ('${event.slug}' !== '${EVENT_SLUG}'). Aborting.`
        );
      }
      await clearEventChildren(prisma, event.id);
      await prisma.event.update({
        where: { id: event.id },
        data: {
          seedBatch,
          name: EVENT_NAME,
          description:
            "AI Space Jam — a playful two-day sample conference where autonomous agents run check-in, scheduling, logistics, and concierge, while humans keep the judgment calls. Fictional, copyright-safe demo content for ConferenceOS; not a real speaker lineup.",
          startDate: et(DAY1, "08:00"),
          endDate: et(DAY2, "18:00"),
          venueId: venue.id,
          // Standing brand lockup on the event public page (#918).
          logoUrl: EVENT_LOGO_URL,
          bannerUrl: EVENT_FEATURE_IMAGE_URL,
          hashtag: "#AISpaceJam",
          themePrimaryColor: "#307FE2",
          themeAccentColor: "#EF8B39",
          themeDarkBg: "#0B1220",
          agentName: "Aiden",
          agentContext:
            "AI Space Jam (slug ai-space-jam) is a fictional two-day demo conference (June 15–16, 2027) about using AI and autonomous agents to run live events. Tracks: Agentic Operations, Autonomous Logistics, Robo-Concierge, Mission Control (Ops), Launchpad (Startups), Astro-Ethics. Three workshops. All speakers and sponsors are fictional.",
          agentGreeting:
            "Welcome to AI Space Jam — the sample playground where agents run the event. Ask me about tracks, workshops, tickets, or the expo.",
          ticketSaleOpen: true,
          scholarshipOpen: true,
          cfpOpen: true,
          status: "PUBLISHED",
          scheduleStatus: "PUBLISHED",
          schedulePublishedAt: new Date(),
          demoMode: true,
          supportEmail: "sponsors@ai-space-jam.example.invalid",
          codeOfConduct: `AI Space Jam Code of Conduct\n\nWe are committed to a harassment-free conference for everyone. Be excellent to each other. Report concerns to sponsors@ai-space-jam.example.invalid. This is sample demo policy content.`,
          privacyPolicy: `AI Space Jam Privacy Policy\n\nWe collect registration and volunteer data only to operate the event. Contact sponsors@ai-space-jam.example.invalid for data requests. This is sample demo policy content.`,
          termsOfService: `AI Space Jam Terms of Service\n\nTickets and sponsorships are subject to these demo terms. Not a real commercial offer. Contact sponsors@ai-space-jam.example.invalid.`,
          refundPolicy: `AI Space Jam Refund Policy\n\nDemo event: refunds are simulated. For a real event, organizers would state cut-off dates here.`,
          features: mergeEventFeatures(event.features, {
            attendee_directory: true,
          }),
        },
      });
      console.log("✏️  Updated event scalars (slug preserved).");
    }

    // Re-assert safety after create/update
    if (event.slug !== EVENT_SLUG) {
      throw new Error(
        `HARD SAFETY: post-create slug is '${event.slug}', expected '${EVENT_SLUG}'. Aborting.`
      );
    }
    const eventId = event.id;
    console.log(
      `\n✅ Safety check passed — seeding ONLY event id=${eventId} slug=${EVENT_SLUG}`
    );
    console.log(
      `   "${EVENT_NAME}" (${et(DAY1, "08:00").toISOString()} → ${et(DAY2, "18:00").toISOString()})\n`
    );

    // Rooms from the event venue
    const rooms = await prisma.room.findMany({
      where: { venueId: venue.id, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, roomType: true },
    });

    // Offsite rooms are kept out of `rooms` on purpose — they must never be
    // picked up by the round-robin that assigns talks. A blueprint reaches them
    // only by naming one explicitly via `roomName`.
    const offsiteRooms = await prisma.room.findMany({
      where: { venueId: offsiteVenue.id, isActive: true },
      select: { id: true, name: true },
    });
    const roomIdByName = new Map(
      [...rooms, ...offsiteRooms].map((r) => [r.name, r.id])
    );

    const mainRoom =
      rooms.find((r) => r.roomType === "MAIN_STAGE" || r.roomType === "KEYNOTE") ??
      rooms[0] ??
      null;
    const breakoutRooms = rooms.filter(
      (r) => r.roomType === "BREAKOUT" || r.roomType === "WORKSHOP"
    );
    const workshopRoom =
      rooms.find((r) => r.roomType === "WORKSHOP") ??
      breakoutRooms[breakoutRooms.length - 1] ??
      mainRoom;
    // Prefer distinct rooms for concurrent workshops so seed never double-books.
    const workshopCapableRooms =
      breakoutRooms.length > 0
        ? breakoutRooms
        : workshopRoom
          ? [workshopRoom]
          : mainRoom
            ? [mainRoom]
            : [];

    // ═══════════════════════════════════════════════════════
    // INSERT — tracks
    // ═══════════════════════════════════════════════════════
    console.log("🛰️  Creating tracks…");
    const trackByName = new Map<string, string>();
    for (let i = 0; i < TRACKS.length; i++) {
      const t = TRACKS[i]!;
      const roomId =
        i === 0
          ? mainRoom?.id
          : (breakoutRooms[(i - 1) % Math.max(breakoutRooms.length, 1)]?.id ??
            mainRoom?.id);
      const created = await prisma.track.create({
        data: {
          eventId,
          name: t.name,
          description: t.description,
          color: t.color,
          roomId: roomId ?? null,
          seedBatch,
        },
      });
      trackByName.set(t.name, created.id);
      console.log(`   + ${t.name} (${t.color})`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — sessions + SessionSpeakers (painted portraits via speakerPhotoUrl)
    // ═══════════════════════════════════════════════════════
    console.log("\n Speakers & sessions…");
    for (const [key, speaker] of Object.entries(SPEAKERS)) {
      assertSeedSpeakerCompanyAllowed(speaker.company, {
        label: `SPEAKERS.${key}`,
        bio: speaker.bio,
      });
    }
    const workshopSessionIds: string[] = [];
    const allSessionIds: string[] = [];
    const hybridSessionIdByTitle = new Map<string, string>();
    let sessionCount = 0;
    let speakerRowCount = 0;
    const trackNames = TRACKS.map((t) => t.name);

    for (const blueprint of SESSIONS) {
      const trackId = trackByName.get(blueprint.track);
      if (!trackId) {
        throw new Error(`Internal: unknown track '${blueprint.track}'`);
      }

      const primary = SPEAKERS[blueprint.speakerKey];
      const trackIndex = trackNames.indexOf(blueprint.track);
      let roomId: string | null = null;
      if (blueprint.roomName) {
        // Explicit pin (offsite reception). Fail loudly rather than silently
        // dropping the session into the main venue's round-robin.
        const pinned = roomIdByName.get(blueprint.roomName);
        if (!pinned) {
          throw new Error(
            `Session '${blueprint.title}' pins room '${blueprint.roomName}', which does not exist`
          );
        }
        roomId = pinned;
      } else if (blueprint.sessionType === "KEYNOTE") {
        roomId = mainRoom?.id ?? null;
      } else if (blueprint.sessionType === "WORKSHOP") {
        // Round-robin workshop-capable rooms so concurrent workshops never
        // land in the same room (#390 room double-booking).
        roomId =
          workshopCapableRooms[
            workshopSessionIds.length % Math.max(workshopCapableRooms.length, 1)
          ]?.id ??
          workshopRoom?.id ??
          null;
      } else if (trackIndex <= 0) {
        roomId = mainRoom?.id ?? null;
      } else {
        roomId =
          breakoutRooms[(trackIndex - 1) % Math.max(breakoutRooms.length, 1)]
            ?.id ??
          mainRoom?.id ??
          null;
      }

      const baseSlug = slugify(blueprint.title);
      const uniqueSlug = `${baseSlug}-${sessionCount + 1}`;
      const photo = speakerPhotoUrl(primary.name);

      assertSeedSpeakerCompanyAllowed(primary.company, {
        label: blueprint.title,
        bio: primary.bio,
      });
      const session = await prisma.session.create({
        data: {
          seedBatch,
          eventId,
          trackId,
          roomId,
          title: blueprint.title,
          slug: uniqueSlug,
          description: blueprint.description,
          speakerName: primary.name,
          speakerTitle: primary.title,
          speakerCompany: primary.company,
          speakerBio: primary.bio,
          speakerPhoto: photo,
          speakerXHandle: primary.xHandle ?? null,
          speakerLinkedin: primary.linkedinUrl ?? null,
          startTime: et(blueprint.day, blueprint.start),
          endTime: et(blueprint.day, blueprint.end),
          sessionType: blueprint.sessionType,
          tags: blueprint.tags ?? [],
          isPublished: true,
          capacityOverride:
            blueprint.sessionType === "WORKSHOP"
              ? 40
              : blueprint.sessionType === "KEYNOTE"
                ? 2000
                : null,
        },
      });
      sessionCount += 1;
      allSessionIds.push(session.id);
      if (blueprint.sessionType === "WORKSHOP") {
        workshopSessionIds.push(session.id);
      }
      if (HYBRID_SESSION_TITLES.has(blueprint.title)) {
        hybridSessionIdByTitle.set(blueprint.title, session.id);
      }

      await prisma.sessionSpeaker.create({
        data: {
          seedBatch,
          sessionId: session.id,
          name: primary.name,
          title: primary.title,
          company: primary.company,
          bio: primary.bio,
          imageUrl: photo,
          linkedinUrl: primary.linkedinUrl ?? null,
          displayOrder: 0,
        },
      });
      speakerRowCount += 1;

      if (blueprint.coSpeakers) {
        let order = 1;
        for (const key of blueprint.coSpeakers) {
          const co = SPEAKERS[key];
          assertSeedSpeakerCompanyAllowed(co.company, {
            label: `${blueprint.title} co-speaker`,
            bio: co.bio,
          });
          await prisma.sessionSpeaker.create({
            data: {
              seedBatch,
              sessionId: session.id,
              name: co.name,
              title: co.title,
              company: co.company,
              bio: co.bio,
              imageUrl: speakerPhotoUrl(co.name),
              linkedinUrl: co.linkedinUrl ?? null,
              displayOrder: order,
            },
          });
          speakerRowCount += 1;
          order += 1;
        }
      }
    }
    console.log(`   sessions: ${sessionCount}`);
    console.log(`   sessionSpeaker rows: ${speakerRowCount}`);
    console.log(`   workshops: ${workshopSessionIds.length} (expected 3)`);
    if (workshopSessionIds.length !== 3) {
      throw new Error(
        `Expected exactly 3 WORKSHOP sessions, got ${workshopSessionIds.length}`
      );
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — CFP submissions (+ scores on UNDER_REVIEW)
    // ═══════════════════════════════════════════════════════
    console.log("\n📋 CFP submissions…");
    const linkableSessionIds = [...allSessionIds];
    let cfpLinked = 0;
    let cfpScoreCount = 0;
    for (const c of CFP_SUBMISSIONS) {
      let sessionId: string | null = null;
      if (c.linkSession) {
        sessionId = linkableSessionIds.shift() ?? null;
        if (!sessionId) {
          throw new Error(
            `CFP '${c.talkTitle}' requested session link but no sessions remain`
          );
        }
        cfpLinked += 1;
      }

      const fullName = `${c.firstName} ${c.lastName}`;
      const submission = await prisma.cfpSubmission.create({
        data: {
          eventId,
          firstName: c.firstName,
          lastName: c.lastName,
          email: c.email,
          bio: c.bio,
          photoUrl: speakerPhotoUrlOrNull(fullName),
          organization: c.organization,
          jobTitle: c.jobTitle,
          talkTitle: c.talkTitle,
          talkAbstract: c.talkAbstract,
          talkFormat: c.talkFormat,
          talkLevel: c.talkLevel,
          trackPreference: c.trackPreference ?? null,
          status: c.status,
          sessionId,
        },
      });

      if (c.status === "UNDER_REVIEW") {
        const scorePairs: Array<{
          reviewerClerkId: string;
          relevance: number;
          clarity: number;
          speakerCred: number;
          overall: number;
          notes: string;
        }> = [
          {
            reviewerClerkId: "demo-reviewer-1",
            relevance: 4,
            clarity: 5,
            speakerCred: 4,
            overall: 4,
            notes: "Strong ops angle; abstract is concrete.",
          },
          {
            reviewerClerkId: "demo-reviewer-2",
            relevance: 5,
            clarity: 3,
            speakerCred: 4,
            overall: 4,
            notes: "Relevant to track; tighten the opening claim.",
          },
        ];
        // Mild variation per submission so scores aren't identical clones.
        const salt = c.firstName.length % 2;
        for (const s of scorePairs) {
          await prisma.cfpScore.create({
            data: {
              submissionId: submission.id,
              reviewerClerkId: s.reviewerClerkId,
              relevance: Math.min(5, s.relevance + salt),
              clarity: Math.max(3, s.clarity - salt),
              speakerCred: s.speakerCred,
              overall: s.overall,
              notes: s.notes,
            },
          });
          cfpScoreCount += 1;
        }
      }
      console.log(
        `   + [${c.status}] ${fullName}: ${c.talkTitle}${sessionId ? " → session" : ""}`
      );
    }
    console.log(
      `   cfp submissions: ${CFP_SUBMISSIONS.length} (linked: ${cfpLinked}, scores: ${cfpScoreCount})`
    );

    // ═══════════════════════════════════════════════════════
    // INSERT — session reviews (~2/3 of sessions, 2–4 each)
    // ═══════════════════════════════════════════════════════
    console.log("\n⭐ Session reviews…");
    let reviewCount = 0;
    let sessionsWithReviews = 0;
    const reviewTargetCount = Math.floor((allSessionIds.length * 2) / 3);
    for (let i = 0; i < reviewTargetCount; i++) {
      const sessionId = allSessionIds[i]!;
      // 2–4 reviews per covered session (deterministic from index).
      const n = 2 + (i % 3);
      sessionsWithReviews += 1;
      for (let r = 0; r < n; r++) {
        const rating = 4 + ((i + r) % 2); // 4 or 5
        const comment =
          REVIEW_COMMENTS[(i * 3 + r) % REVIEW_COMMENTS.length]!;
        const attendeeName =
          REVIEW_ATTENDEES[(i + r) % REVIEW_ATTENDEES.length]!;
        const isHighlighted = r === 0 && i % 4 === 0;
        await prisma.sessionReview.create({
          data: {
            sessionId,
            rating,
            comment,
            attendeeName,
            status: "APPROVED",
            source: "WEB",
            isHighlighted,
          },
        });
        reviewCount += 1;
      }
    }
    console.log(
      `   session reviews: ${reviewCount} across ${sessionsWithReviews}/${allSessionIds.length} sessions`
    );

    // ═══════════════════════════════════════════════════════
    // INSERT — event reviews (conference-level social proof)
    // ═══════════════════════════════════════════════════════
    // Deliberately NOT all fives. A test dataset where every rating is
    // perfect never exercises averaging, sorting, filtering, or the
    // moderation queue — and it makes the public rollup look fake. The
    // spread below is 5/4/3/2 with two genuinely critical entries, and the
    // complaints are operational (capacity, queueing, overrun) rather than
    // hostile, which is what real post-event feedback actually looks like.
    console.log("\n🌟 Event reviews…");
    let eventReviewCount = 0;
    for (const r of EVENT_REVIEWS) {
      await prisma.eventReview.create({
        data: {
          eventId,
          rating: r.rating,
          npsScore: r.npsScore,
          comment: r.comment,
          attendeeName: r.attendeeName,
          status: r.status ?? "APPROVED",
          isHighlighted: r.isHighlighted ?? false,
          source: "WEB",
          // Spread across the fortnight after the event so "recent first"
          // ordering has something real to sort.
          createdAt: new Date(
            `2027-06-${String(17 + (eventReviewCount % 14)).padStart(2, "0")}T12:00:00Z`,
          ),
        },
      });
      eventReviewCount += 1;
    }
    const ratingSpread = EVENT_REVIEWS.reduce<Record<number, number>>(
      (acc, r) => {
        acc[r.rating] = (acc[r.rating] ?? 0) + 1;
        return acc;
      },
      {},
    );
    console.log(`   event reviews: ${eventReviewCount}`);
    console.log(`   rating spread: ${JSON.stringify(ratingSpread)}`);

    // ═══════════════════════════════════════════════════════
    // INSERT — event members (organizer workspace ACL)
    // ═══════════════════════════════════════════════════════
    console.log("\n👥 Event members…");
    let eventMemberCount = 0;
    for (const m of EVENT_MEMBERS) {
      await prisma.eventMember.create({
        data: {
          eventId,
          userId: null,
          email: m.email,
          role: m.role,
          status: "ACTIVE",
        },
      });
      eventMemberCount += 1;
      console.log(`   + ${m.email} [${m.role}]`);
    }
    console.log(`   event members: ${eventMemberCount}`);

    // ═══════════════════════════════════════════════════════
    // INSERT — Production Hub (Playbook + live follow-ups)
    // ═══════════════════════════════════════════════════════
    console.log("\n📋 Production Hub…");
    await ensureCuratedProjectTemplates(prisma);
    const listedPlaybook = ALL_CURATED_PROJECT_TEMPLATES.find(
      (tpl) => tpl.id === PRODUCTION_HUB_PLAYBOOK_ID,
    );
    if (!listedPlaybook) {
      throw new Error(
        `HARD SAFETY: curated Playbook '${PRODUCTION_HUB_PLAYBOOK_ID}' is missing from ALL_CURATED_PROJECT_TEMPLATES.`,
      );
    }

    const templateRow = await prisma.projectTemplate.findUnique({
      where: { id: PRODUCTION_HUB_PLAYBOOK_ID },
      select: {
        id: true,
        name: true,
        description: true,
        itemsJson: true,
      },
    });
    if (!templateRow) {
      throw new Error(
        `HARD SAFETY: Playbook '${PRODUCTION_HUB_PLAYBOOK_ID}' was not upserted.`,
      );
    }

    if (!event.startDate) {
      throw new Error(
        `HARD SAFETY: event '${EVENT_SLUG}' has no startDate; Playbook T-offsets cannot be computed.`,
      );
    }

    const parsedItems = parseProjectTemplateItems(templateRow.itemsJson);
    if (!parsedItems.ok) {
      throw new Error(
        `HARD SAFETY: Playbook '${PRODUCTION_HUB_PLAYBOOK_ID}' itemsJson is invalid: ${parsedItems.error}`,
      );
    }

    const plan = buildAnchoredPlaybookPlan(parsedItems.items, event.startDate);
    if (!plan) {
      throw new Error(
        `HARD SAFETY: could not compute Playbook dates from startDate ${event.startDate.toISOString()}.`,
      );
    }

    console.log("   clearing existing Production Hub rows for this event…");
    await clearEventProductionHub(prisma, eventId);

    const appliedAnchor =
      anchorUtcMidnight(event.startDate) ?? event.startDate;
    const hub = await prisma.$transaction(async (tx) => {
      const project = await tx.project.create({
        data: {
          eventId,
          name: PRODUCTION_HUB_PROJECT_NAME,
          description:
            templateRow.description ||
            "Single-track production plan for AI Space Jam 2027.",
          status: "ACTIVE",
          color: PRODUCTION_HUB_PROJECT_COLOR,
          templateId: templateRow.id,
          playbookAppliedAnchorAt: appliedAnchor,
          createdByClerkId: null,
        },
        select: { id: true },
      });

      const milestoneIdByName = new Map<string, string>();
      for (const m of plan.milestones) {
        const row = await tx.projectMilestone.create({
          data: {
            projectId: project.id,
            name: m.name,
            dueAt: m.dueAt,
            status:
              m.name === PRODUCTION_HUB_DONE_MILESTONE ? "DONE" : "OPEN",
            sortOrder: m.sortOrder,
            playbookGenerated: true,
          },
          select: { id: true, name: true },
        });
        milestoneIdByName.set(row.name, row.id);
      }

      let sortOrder = 0;
      for (const task of plan.tasks) {
        const milestoneId = task.milestone
          ? (milestoneIdByName.get(task.milestone) ?? null)
          : null;
        const override = PLAYBOOK_TASK_STATUS_OVERRIDES[task.title];
        await tx.projectTask.create({
          data: {
            eventId,
            projectId: project.id,
            milestoneId,
            title: task.title,
            description: task.description,
            status: override?.status ?? "TODO",
            priority: task.priority,
            startAt: task.startAt,
            dueAt: task.dueAt,
            completedAt: override?.completedAt ?? null,
            createdByClerkId: null,
            assigneeClerkId: null,
            sortOrder,
            tags: [],
            playbookGenerated: true,
          },
        });
        sortOrder += 1;
      }

      let extraTaskCount = 0;
      for (const extra of EXTRA_PRODUCTION_TASKS) {
        const milestoneId = extra.milestone
          ? (milestoneIdByName.get(extra.milestone) ?? null)
          : null;
        if (extra.milestone && !milestoneId) {
          throw new Error(
            `HARD SAFETY: extra task '${extra.title}' names unknown milestone '${extra.milestone}'.`,
          );
        }
        await tx.projectTask.create({
          data: {
            eventId,
            projectId: project.id,
            milestoneId,
            title: extra.title,
            description: extra.description,
            status: extra.status,
            priority: extra.priority,
            startAt: extra.startAt ?? null,
            dueAt: extra.dueAt ?? null,
            completedAt: extra.completedAt ?? null,
            blockedReason: extra.blockedReason ?? null,
            createdByClerkId: null,
            assigneeClerkId: null,
            sortOrder,
            tags: extra.tags ?? [],
            playbookGenerated: false,
          },
        });
        extraTaskCount += 1;
        sortOrder += 1;
      }

      return {
        projectId: project.id,
        milestoneCount: plan.milestoneCount,
        playbookTaskCount: plan.taskCount,
        extraTaskCount,
      };
    });

    console.log(
      `   project: ${PRODUCTION_HUB_PROJECT_NAME} (${hub.projectId})`,
    );
    console.log(
      `   playbook: ${templateRow.id} (${hub.playbookTaskCount} tasks, ${hub.milestoneCount} milestones)`,
    );
    console.log(`   extra tasks: ${hub.extraTaskCount}`);

    // ═══════════════════════════════════════════════════════
    // INSERT — ticket types + discount codes
    // ═══════════════════════════════════════════════════════
    console.log("\n🎫 Ticket types…");
    const ticketByName = new Map<string, { id: string; price: number }>();
    // demoMode event — purchasable tickets are allowed (#1425).
    const eventDemoMode = true;
    for (const t of TICKET_TYPES) {
      assertSeedTicketTypeAllowed({
        price: t.price,
        saleStartsAt: t.saleStartsAt,
        saleEndsAt: t.saleEndsAt,
        eventDemoMode,
        label: t.name,
      });
      const created = await prisma.ticketType.create({
        data: {
          seedBatch,
          eventId,
          name: t.name,
          description: t.description,
          price: t.price,
          quantity: t.quantity,
          sold: t.sold,
          isScholarship: t.isScholarship ?? false,
          roleKind: t.roleKind ?? "ATTENDEE",
          saleStartsAt: t.saleStartsAt,
          saleEndsAt: t.saleEndsAt,
        },
      });
      ticketByName.set(t.name, { id: created.id, price: t.price });
      console.log(`   + ${t.name} @ ${t.price}¢ (qty ${t.quantity})`);
    }

    // Unique codes (global uniqueness on DiscountCode.code)
    const jamCode = await prisma.discountCode.create({
      data: {
        eventId,
        code: "AISPACEJAM25",
        discountPercent: 25,
        maxUses: 50,
        uses: 2,
        expiresAt: new Date("2027-06-14T23:59:59-04:00"),
      },
    });
    const agentCode = await prisma.discountCode.create({
      data: {
        eventId,
        code: "AGENTCREW50",
        discountAmount: 5_000, // $50 off
        maxUses: 20,
        uses: 1,
        expiresAt: new Date("2027-06-12T23:59:59-04:00"),
      },
    });
    // uses must equal the count of Registration rows we actually link —
    // organizer "completed" is derived from discountCodeId, not this scalar.
    const communityCode = await prisma.discountCode.create({
      data: {
        eventId,
        code: "COMMUNITY15",
        discountPercent: 15,
        maxUses: 80,
        uses: countingRedemptions("COMMUNITY15"),
        expiresAt: new Date("2027-06-14T23:59:59-04:00"),
      },
    });
    const teamCode = await prisma.discountCode.create({
      data: {
        eventId,
        code: "TEAMORBIT75",
        discountAmount: 7_500, // $75 off
        maxUses: 25,
        uses: countingRedemptions("TEAMORBIT75"),
        expiresAt: new Date("2027-06-01T23:59:59-04:00"),
      },
    });
    const crewLimitCode = await prisma.discountCode.create({
      data: {
        eventId,
        code: "CREWLIMIT10",
        discountPercent: 40,
        maxUses: 10,
        uses: countingRedemptions("CREWLIMIT10"),
        expiresAt: new Date("2027-05-15T23:59:59-04:00"),
      },
    });
    const discountByCode = new Map<
      string,
      {
        id: string;
        discountPercent: number | null;
        discountAmount: number | null;
      }
    >([
      [jamCode.code, jamCode],
      [agentCode.code, agentCode],
      [communityCode.code, communityCode],
      [teamCode.code, teamCode],
      [crewLimitCode.code, crewLimitCode],
    ]);
    console.log(
      `   discount codes: ${jamCode.code}, ${agentCode.code}, ${communityCode.code} (${countingRedemptions("COMMUNITY15")} linked), ${teamCode.code} (${countingRedemptions("TEAMORBIT75")} linked), ${crewLimitCode.code} (${countingRedemptions("CREWLIMIT10")} linked)`,
    );

    // ═══════════════════════════════════════════════════════
    // INSERT — sponsor tiers, benefits, sponsors, eventSponsors
    // ═══════════════════════════════════════════════════════
    console.log("\n🚀 Sponsor tiers & companies…");
    const tierByName = new Map<string, string>();
    const sponsorIdByCompany = new Map<string, string>();
    for (const tier of TIERS) {
      const created = await prisma.sponsorTier.create({
        data: {
          eventId,
          name: tier.name,
          description: tier.description,
          kind: "LEVEL",
          price: tier.price,
          benefits: tier.benefits.map((b) => b.name),
          maxSponsors: tier.maxSponsors,
          logoSize: tier.logoSize,
          boothIncluded: tier.boothIncluded,
          boothSizeOptions: tier.boothSizeOptions,
          ticketsIncluded: tier.ticketsIncluded,
          emailMailings: tier.emailMailings,
          displayOrder: tier.displayOrder,
          isPublished: true,
          seedBatch,
        },
      });
      tierByName.set(tier.name, created.id);

      for (let i = 0; i < tier.benefits.length; i++) {
        const b = tier.benefits[i]!;
        await prisma.sponsorBenefit.create({
          data: {
            tierId: created.id,
            name: b.name,
            description: b.description,
            quantity: b.quantity ?? null,
            displayOrder: i,
            seedBatch,
          },
        });
      }
      console.log(
        `   + tier ${tier.name} @ ${tier.price}¢ (${tier.benefits.length} benefits)`
      );
    }

    for (const s of SPONSORS) {
      const tierId = tierByName.get(s.tierName);
      if (!tierId) {
        throw new Error(`Unknown tier '${s.tierName}' for sponsor ${s.companyName}`);
      }

      const logoUrl = sponsorLogoUrl(s.companyName);

      // Reuse global Sponsor by company name when present; never delete globals.
      // Refresh description + logo so reseed picks up the iconic marketing copy.
      let sponsor = await prisma.sponsor.findFirst({
        where: { companyName: s.companyName },
      });
      if (!sponsor) {
        sponsor = await prisma.sponsor.create({
          data: {
            seedBatch,
            companyName: s.companyName,
            website: s.website,
            description: s.description,
            contactName: s.contactName,
            contactEmail: s.contactEmail,
            xHandle: s.xHandle ?? null,
            logoUrl,
          },
        });
      } else {
        sponsor = await prisma.sponsor.update({
          where: { id: sponsor.id },
          data: {
            website: s.website,
            description: s.description,
            contactName: s.contactName,
            contactEmail: s.contactEmail,
            xHandle: s.xHandle ?? null,
            logoUrl,
          },
        });
      }

      await prisma.eventSponsor.create({
        data: {
          eventId,
          sponsorId: sponsor.id,
          tierId,
          boothNumber: s.boothNumber ?? null,
          logoUrl,
          paid: s.paid,
          // #735: explicit stage so deal board + public wall stay in sync rules
          pipelineStage: s.pipelineStage ?? null,
          notes: "AI Space Jam sample seed — fictional sponsor for site review.",
          seedBatch,
        },
      });
      sponsorIdByCompany.set(s.companyName, sponsor.id);
      console.log(
        `   + ${s.companyName} → ${s.tierName} [${s.pipelineStage ?? (s.paid ? "PAID" : "COMMITTED")}]`
      );
    }

    await seedAiSpaceJamSponsorsInbox(prisma, eventId, EVENT_SLUG);

    // ═══════════════════════════════════════════════════════
    // INSERT — media + community partners (#836)
    // ═══════════════════════════════════════════════════════
    // Partners are free (price 0) LEVEL tiers whose NAME is the kind —
    // "Media Partner" / "Community Partner" — which is how the public
    // Partners page groups them without a schema change. paid: true is
    // deliberate: publicEventSponsorWhere() hides unpaid PROSPECT rows, and
    // a free partner is a settled arrangement, not an open deal.
    console.log("\n🤝 Media & community partners…");
    for (const tier of PARTNER_TIERS) {
      const created = await prisma.sponsorTier.create({
        data: {
          eventId,
          name: tier.name,
          description: tier.description,
          kind: "LEVEL",
          price: 0,
          benefits: ["Logo placement on the public Partners page"],
          maxSponsors: null,
          logoSize: "small",
          boothIncluded: false,
          boothSizeOptions: [],
          ticketsIncluded: 0,
          emailMailings: 0,
          displayOrder: tier.displayOrder,
          isPublished: true,
          seedBatch,
        },
      });
      tierByName.set(tier.name, created.id);
      console.log(`   + tier ${tier.name} (free)`);
    }

    for (const p of PARTNERS) {
      const tierId = tierByName.get(p.tierName);
      if (!tierId) {
        throw new Error(`Unknown partner tier '${p.tierName}' for ${p.companyName}`);
      }
      const logoUrl = partnerLogoUrl(p.companyName);

      let partner = await prisma.sponsor.findFirst({
        where: { companyName: p.companyName },
      });
      const data = {
        website: p.website,
        description: p.description,
        contactName: p.contactName,
        contactEmail: p.contactEmail,
        logoUrl,
      };
      partner = partner
        ? await prisma.sponsor.update({ where: { id: partner.id }, data })
        : await prisma.sponsor.create({
            data: { seedBatch, companyName: p.companyName, ...data },
          });

      await prisma.eventSponsor.create({
        data: {
          eventId,
          sponsorId: partner.id,
          tierId,
          logoUrl,
          paid: true,
          notes: "AI Space Jam sample seed — fictional partner for site review.",
          seedBatch,
        },
      });
      sponsorIdByCompany.set(p.companyName, partner.id);
      console.log(`   + ${p.companyName} → ${p.tierName}`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — OrgPartnerContact on a subset of sponsors (#1798)
    // ═══════════════════════════════════════════════════════
    console.log("\n📇 Partner contacts…");
    const partnerContactSponsorIds = PARTNER_CONTACTS.map((pack) => {
      const sponsorId = sponsorIdByCompany.get(pack.companyName);
      if (!sponsorId) {
        throw new Error(
          `No seeded sponsor id for partner contacts on '${pack.companyName}'`
        );
      }
      return sponsorId;
    });
    const delPartnerContacts = await prisma.orgPartnerContact.deleteMany({
      where: { sponsorId: { in: partnerContactSponsorIds } },
    });
    console.log(`   cleared orgPartnerContact: ${delPartnerContacts.count}`);
    let partnerContactCount = 0;
    for (const pack of PARTNER_CONTACTS) {
      const sponsorId = sponsorIdByCompany.get(pack.companyName)!;
      const primaryCount = pack.contacts.filter((c) => c.isPrimary).length;
      if (primaryCount !== 1) {
        throw new Error(
          `Sponsor '${pack.companyName}' must have exactly one primary contact (got ${primaryCount})`
        );
      }
      for (const c of pack.contacts) {
        await prisma.orgPartnerContact.create({
          data: {
            sponsorId,
            name: c.name,
            email: c.email,
            role: c.role,
            isPrimary: c.isPrimary,
            sponsorPrimaryFor: c.isPrimary ? sponsorId : null,
          },
        });
        partnerContactCount += 1;
        console.log(
          `   + ${c.name} @ ${pack.companyName} [${c.role}${c.isPrimary ? ", primary" : ""}]`
        );
      }
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — expo floor BoothSpace inventory (#1798)
    // ═══════════════════════════════════════════════════════
    // Geometry is stored for a future overlay; the current Booths tab and
    // sponsor picker render a CSS grid and do not require mapUrl.
    // This inventory uses independent notional geometry, without a map overlay.
    console.log(`\n🗺️  Expo floor at ${venue.name}…`);
    const delFloor = await prisma.boothSpace.deleteMany({
      where: { eventId },
    });
    if (delFloor.count > 0) {
      console.log(`   cleared ${delFloor.count} existing BoothSpace row(s)`);
    }

    const eventSponsorsForFloor = await prisma.eventSponsor.findMany({
      where: { eventId },
      select: {
        id: true,
        boothNumber: true,
        sponsor: { select: { companyName: true } },
      },
    });
    const eventSponsorByCompany = new Map(
      eventSponsorsForFloor.map((es) => [es.sponsor.companyName, es])
    );

    let assignedCount = 0;
    let heldCount = 0;
    let availableCount = 0;
    for (const spec of BOOTH_FLOOR_SPACES) {
      let eventSponsorId: string | null = null;
      if (spec.sponsorCompanyName) {
        const es = eventSponsorByCompany.get(spec.sponsorCompanyName);
        if (!es) {
          throw new Error(
            `Booth ${spec.boothNumber} expected EventSponsor '${spec.sponsorCompanyName}' on this event — no dangling ids.`
          );
        }
        if (es.boothNumber && es.boothNumber !== spec.boothNumber) {
          throw new Error(
            `Booth number mismatch: EventSponsor '${spec.sponsorCompanyName}' has '${es.boothNumber}', floor spec has '${spec.boothNumber}'.`
          );
        }
        eventSponsorId = es.id;
      } else if (spec.status === "ASSIGNED") {
        throw new Error(
          `Booth ${spec.boothNumber} is ASSIGNED but has no sponsorCompanyName.`
        );
      }

      const heldUntil =
        spec.status === "HELD"
          ? new Date(
              Date.now() + (spec.heldUntilDays ?? 4) * 24 * 60 * 60 * 1000
            )
          : null;

      await prisma.boothSpace.create({
        data: {
          eventId,
          boothNumber: spec.boothNumber,
          sizeLabel: spec.sizeLabel,
          geometry: spec.geometry,
          mapUrl: null,
          status: spec.status,
          eventSponsorId,
          heldUntil,
          price: spec.price ?? null,
          notes:
            spec.notes ??
            `AI Space Jam expo floor at ${venue.name}`,
        },
      });

      if (spec.status === "ASSIGNED") assignedCount += 1;
      else if (spec.status === "HELD") heldCount += 1;
      else availableCount += 1;
      console.log(
        `   + ${spec.boothNumber} ${spec.sizeLabel} [${spec.status}]` +
          (spec.sponsorCompanyName ? ` → ${spec.sponsorCompanyName}` : "")
      );
    }
    console.log(
      `   booths: ${BOOTH_FLOOR_SPACES.length} (ASSIGNED ${assignedCount}, HELD ${heldCount}, AVAILABLE ${availableCount})`
    );

    // ═══════════════════════════════════════════════════════
    // INSERT — MEDIA-kind tier, media credentials, partner apps (#1798)
    // ═══════════════════════════════════════════════════════
    // Idempotent: clearEventChildren already deleted event-scoped
    // MediaRegistration / MediaPartnerApplication / SponsorTier rows.
    // Delete again here so this block can be reasoned about on its own.
    console.log("\n📰 Media credentials & partner applications…");
    const delBlockMediaRegs = await prisma.mediaRegistration.deleteMany({
      where: { eventId },
    });
    const delBlockMediaApps = await prisma.mediaPartnerApplication.deleteMany({
      where: { eventId },
    });
    console.log(
      `   cleared mediaRegistration=${delBlockMediaRegs.count} mediaPartnerApplication=${delBlockMediaApps.count}`
    );

    const mediaKindTier = await prisma.sponsorTier.create({
      data: {
        eventId,
        name: MEDIA_KIND_TIER.name,
        description: MEDIA_KIND_TIER.description,
        kind: "MEDIA",
        price: MEDIA_KIND_TIER.price,
        benefits: MEDIA_KIND_TIER.benefits.map((b) => b.name),
        maxSponsors: MEDIA_KIND_TIER.maxSponsors,
        logoSize: MEDIA_KIND_TIER.logoSize,
        boothIncluded: MEDIA_KIND_TIER.boothIncluded,
        boothSizeOptions: MEDIA_KIND_TIER.boothSizeOptions,
        ticketsIncluded: MEDIA_KIND_TIER.ticketsIncluded,
        emailMailings: MEDIA_KIND_TIER.emailMailings,
        displayOrder: MEDIA_KIND_TIER.displayOrder,
        isPublished: true,
        seedBatch,
      },
    });
    tierByName.set(MEDIA_KIND_TIER.name, mediaKindTier.id);
    for (let i = 0; i < MEDIA_KIND_TIER.benefits.length; i++) {
      const b = MEDIA_KIND_TIER.benefits[i]!;
      await prisma.sponsorBenefit.create({
        data: {
          tierId: mediaKindTier.id,
          name: b.name,
          description: b.description,
          quantity: b.quantity ?? null,
          displayOrder: i,
          seedBatch,
        },
      });
    }
    console.log(
      `   + tier ${MEDIA_KIND_TIER.name} (MEDIA, ${MEDIA_KIND_TIER.price}¢, ${MEDIA_KIND_TIER.benefits.length} benefits)`
    );

    for (const m of MEDIA_REGISTRATIONS) {
      await prisma.mediaRegistration.create({
        data: {
          eventId,
          firstName: m.firstName,
          lastName: m.lastName,
          email: m.email,
          outlet: m.outlet,
          roleTitle: m.roleTitle,
          portfolioUrl: m.portfolioUrl ?? null,
          coverageIntent: m.coverageIntent,
          datesAttending: m.datesAttending,
          status: m.status,
          reviewedBy: m.reviewedBy ?? null,
          reviewNotes: m.reviewNotes ?? null,
        },
      });
      console.log(`   + ${m.firstName} ${m.lastName} @ ${m.outlet} [${m.status}]`);
    }

    const mediaTierBenefits = await prisma.sponsorBenefit.findMany({
      where: { tierId: mediaKindTier.id },
      select: { id: true },
      orderBy: { displayOrder: "asc" },
    });

    for (const app of MEDIA_PARTNER_APPLICATIONS) {
      let eventSponsorId: string | null = null;
      if (app.status === "APPROVED") {
        let partner = await prisma.sponsor.findFirst({
          where: { companyName: app.orgName },
        });
        const partnerData = {
          website: app.website,
          description: app.description,
          contactName: app.contactName,
          contactEmail: app.contactEmail,
        };
        partner = partner
          ? await prisma.sponsor.update({
              where: { id: partner.id },
              data: partnerData,
            })
          : await prisma.sponsor.create({
              data: { seedBatch, companyName: app.orgName, ...partnerData },
            });

        const eventSponsor = await prisma.eventSponsor.create({
          data: {
            eventId,
            sponsorId: partner.id,
            tierId: mediaKindTier.id,
            paid: true,
            pipelineStage: "COMMITTED",
            ctaTitle: app.ctaTitle ?? null,
            ctaDescription: app.ctaDescription ?? null,
            ctaUrl: app.ctaUrl ?? null,
            ctaLabel: app.ctaLabel ?? null,
            notes: "AI Space Jam sample seed — approved media partner (#1248).",
            seedBatch,
          },
        });
        eventSponsorId = eventSponsor.id;

        if (mediaTierBenefits.length > 0) {
          await prisma.sponsorBenefitStatus.createMany({
            data: mediaTierBenefits.map((benefit) => ({
              eventSponsorId: eventSponsor.id,
              benefitId: benefit.id,
              completed: false,
            })),
            skipDuplicates: true,
          });
        }
      }

      await prisma.mediaPartnerApplication.create({
        data: {
          eventId,
          tierId: mediaKindTier.id,
          orgName: app.orgName,
          website: app.website,
          description: app.description,
          contactName: app.contactName,
          contactEmail: app.contactEmail,
          ctaTitle: app.ctaTitle ?? null,
          ctaDescription: app.ctaDescription ?? null,
          ctaUrl: app.ctaUrl ?? null,
          ctaLabel: app.ctaLabel ?? null,
          status: app.status,
          reviewedBy: app.reviewedBy ?? null,
          reviewNotes: app.reviewNotes ?? null,
          eventSponsorId,
        },
      });
      console.log(`   + partner app ${app.orgName} [${app.status}]`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — vendors (#738 / #362)
    // ═══════════════════════════════════════════════════════
    console.log("\n🏢 Vendors…");
    const vendorIdByName = new Map<string, string>();
    for (const v of VENDORS) {
      const created = await prisma.vendor.create({
        data: {
          eventId,
          name: v.name,
          contactName: v.contactName,
          contactEmail: v.contactEmail,
          contactPhone: v.contactPhone,
          website: v.website ?? null,
          quoteAmountCents: v.quoteAmountCents,
          quoteReference: v.quoteReference,
          notes: v.notes ?? null,
        },
        select: { id: true, name: true },
      });
      vendorIdByName.set(created.name, created.id);
      console.log(`   + ${v.name} (quote ${v.quoteAmountCents}¢)`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — expenses
    // ═══════════════════════════════════════════════════════
    console.log("\n💸 Expense categories & items…");
    let expenseItemCount = 0;
    let linkedVendorCount = 0;
    for (let ci = 0; ci < EXPENSES.length; ci++) {
      const cat = EXPENSES[ci]!;
      const category = await prisma.expenseCategory.create({
        data: {
          eventId,
          name: cat.name,
          description: cat.description,
          displayOrder: ci,
        },
      });
      for (let ii = 0; ii < cat.items.length; ii++) {
        const item = cat.items[ii]!;
        const linkedVendorId =
          item.vendor != null ? (vendorIdByName.get(item.vendor) ?? null) : null;
        if (linkedVendorId) linkedVendorCount += 1;
        await prisma.expenseItem.create({
          data: {
            categoryId: category.id,
            description: item.description,
            vendor: item.vendor ?? null,
            vendorId: linkedVendorId,
            budgetedCents: item.budgetedCents,
            actualCents: item.actualCents ?? null,
            paid: item.paid ?? false,
            notes: item.notes ?? null,
            displayOrder: ii,
            incurredOn: item.actualCents != null ? new Date("2027-05-01") : null,
          },
        });
        expenseItemCount += 1;
      }
      console.log(`   + ${cat.name} (${cat.items.length} items)`);
    }
    console.log(`   expense items total: ${expenseItemCount}`);
    console.log(`   expense items linked to Vendor: ${linkedVendorCount}`);

    // ═══════════════════════════════════════════════════════
    // INSERT — registrations
    // ═══════════════════════════════════════════════════════
    console.log("\n🧍 Registrations…");
    const createdRegistrationIds: string[] = [];
    const messageableAttendees: Array<{
      id: string;
      name: string;
      email: string;
    }> = [];
    for (let i = 0; i < REGISTRATIONS.length; i++) {
      const r = REGISTRATIONS[i]!;
      const ticket = ticketByName.get(r.ticketName);
      if (!ticket) {
        throw new Error(`Unknown ticket type '${r.ticketName}'`);
      }
      const status = r.status ?? "CONFIRMED";
      let linkedDiscount:
        | {
            id: string;
            discountPercent: number | null;
            discountAmount: number | null;
          }
        | undefined;
      if (r.discountCode) {
        linkedDiscount = discountByCode.get(r.discountCode);
        if (!linkedDiscount) {
          throw new Error(`Unknown discount code '${r.discountCode}'`);
        }
      }
      const listPriceCents = r.paidAmountCents ?? ticket.price;
      const discountCodeId = linkedDiscount?.id ?? null;
      const reg = await prisma.registration.create({
        data: {
          eventId,
          ticketTypeId: ticket.id,
          clerkUserId: `user_ai_space_jam_${String(i + 1).padStart(3, "0")}`,
          firstName: r.firstName,
          lastName: r.lastName,
          email: r.email,
          organization: r.organization,
          jobTitle: r.jobTitle,
          xHandle: r.xHandle ?? null,
          avatarUrl: speakerPhotoUrl(`${r.firstName} ${r.lastName}`),
          status,
          paidAmountCents: applyDiscountCents(listPriceCents, linkedDiscount),
          discountCodeId: discountCodeId,
          checkInAt:
            r.status === "CHECKED_IN"
              ? new Date("2027-06-15T08:15:00-04:00")
              : null,
        },
      });
      createdRegistrationIds.push(reg.id);
      if (status === "CONFIRMED" || status === "CHECKED_IN") {
        messageableAttendees.push({
          id: reg.id,
          name: `${r.firstName} ${r.lastName}`,
          email: r.email,
        });
      }
      console.log(`   + ${r.firstName} ${r.lastName} (${r.ticketName})`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — attendee directory profiles (#1798)
    // ═══════════════════════════════════════════════════════
    console.log("\n📒 Attendee directory profiles…");
    const delDirectoryProfiles = await prisma.directoryProfile.deleteMany({
      where: { eventId },
    });
    console.log(`   cleared directoryProfile: ${delDirectoryProfiles.count}`);
    const registrationsForDirectory = await prisma.registration.findMany({
      where: { eventId },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
      },
    });
    const registrationByEmail = new Map(
      registrationsForDirectory.map((r) => [r.email.toLowerCase(), r])
    );
    for (const profile of DIRECTORY_PROFILES) {
      const reg = registrationByEmail.get(profile.email.toLowerCase());
      if (!reg) {
        throw new Error(
          `Directory profile email '${profile.email}' has no registration on this event`
        );
      }
      await prisma.directoryProfile.create({
        data: {
          registrationId: reg.id,
          eventId,
          visible: true,
          fieldVisibility: {
            ...DIRECTORY_FIELDS_SHOWN,
            ...profile.fieldVisibility,
          },
          contactPolicy: profile.contactPolicy,
          bio: profile.bio,
          interests: profile.interests,
          photoUrl: speakerPhotoUrl(`${reg.firstName} ${reg.lastName}`),
          xHandle: profile.xHandle ?? null,
          linkedinUrl: profile.linkedinUrl ?? null,
          websiteUrl: profile.websiteUrl ?? null,
          githubUrl: profile.githubUrl ?? null,
        },
      });
      console.log(
        `   + ${reg.firstName} ${reg.lastName} [${profile.contactPolicy}]`
      );
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — FAQ / knowledge base
    // ═══════════════════════════════════════════════════════
    console.log("\n❓ FAQ items…");
    for (let i = 0; i < FAQ_ITEMS.length; i++) {
      const f = FAQ_ITEMS[i]!;
      await prisma.faqItem.create({
        data: {
          seedBatch,
          eventId,
          question: f.question,
          answer: f.answer,
          category: f.category,
          isPublished: f.isPublished ?? true,
          displayOrder: i,
        },
      });
      console.log(`   + ${f.question.slice(0, 56)}${f.isPublished === false ? " [draft]" : ""}`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — scholarships
    // ═══════════════════════════════════════════════════════
    console.log("\n🎓 Scholarship applications…");
    const scholarshipTicket = ticketByName.get("Scholarship Comp");
    for (const s of SCHOLARSHIPS) {
      await prisma.scholarshipApplication.create({
        data: {
          eventId,
          firstName: s.firstName,
          lastName: s.lastName,
          email: s.email,
          organization: s.organization,
          category: s.category,
          careerSituation: s.careerSituation,
          whyAttending: s.whyAttending,
          status: s.status,
          approvedTicketTypeId:
            s.status === "APPROVED" ? (scholarshipTicket?.id ?? null) : null,
          reviewNotes:
            s.status === "DENIED"
              ? "Demo denial — pool full; consolation code not issued in seed."
              : s.status === "APPROVED"
                ? "Demo approval — AI Space Jam sample seed."
                : null,
        },
      });
      console.log(`   + ${s.firstName} ${s.lastName} [${s.status}]`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — volunteer needs (+ signups across every need)
    // ═══════════════════════════════════════════════════════
    console.log("\n🙋 Volunteer needs…");
    let volunteerSignupCount = 0;
    for (let i = 0; i < VOLUNTEER_NEEDS.length; i++) {
      const v = VOLUNTEER_NEEDS[i]!;
      const need = await prisma.volunteerNeed.create({
        data: {
          eventId,
          title: v.title,
          description: v.description,
          slotsNeeded: v.slotsNeeded,
          location: v.location,
          startTime: et(v.day, v.start),
          endTime: et(v.day, v.end),
          displayOrder: i,
          isPublished: true,
          seedBatch,
        },
      });
      for (const s of v.signups) {
        await prisma.volunteerSignup.create({
          data: {
            needId: need.id,
            eventId,
            name: s.name,
            email: s.email,
            notes: s.notes ?? null,
            status: s.status,
          },
        });
        volunteerSignupCount += 1;
      }
      console.log(`   + ${v.title} (${v.signups.length} signups)`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — session signups on workshops
    // ═══════════════════════════════════════════════════════
    console.log("\n✍️  Session signups (workshops)…");
    const workshopSignupPeople = [
      { name: "Aria Kepler", email: "aria.kepler@demo.space" },
      { name: "Finn Apogee", email: "finn.apogee@demo.space" },
      { name: "Cyra Valles", email: "cyra.valles@demo.space" },
    ];
    for (let wi = 0; wi < workshopSessionIds.length; wi++) {
      const sessionId = workshopSessionIds[wi]!;
      const person = workshopSignupPeople[wi % workshopSignupPeople.length]!;
      await prisma.sessionSignup.create({
        data: {
          sessionId,
          eventId,
          registrationId: createdRegistrationIds[wi] ?? null,
          name: person.name,
          email: person.email,
          status: "SIGNED_UP",
        },
      });
      console.log(`   + ${person.name} → workshop ${wi + 1}`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — group registration (one paid company block)
    // ═══════════════════════════════════════════════════════
    console.log("\n👥 Group registration…");
    if (GROUP_BLOCK_SEATS.length !== GROUP_BLOCK_QUANTITY) {
      throw new Error(
        `Group block fixture length ${GROUP_BLOCK_SEATS.length} !== quantity ${GROUP_BLOCK_QUANTITY}`,
      );
    }
    const groupTicket = ticketByName.get(GROUP_BLOCK_TICKET_NAME);
    if (!groupTicket) {
      throw new Error(`Unknown ticket type '${GROUP_BLOCK_TICKET_NAME}'`);
    }
    const groupAmountCents = GROUP_BLOCK_QUANTITY * groupTicket.price;
    const groupOrder = await prisma.groupOrder.create({
      data: {
        requestKey: GROUP_BLOCK_REQUEST_KEY,
        accessToken: GROUP_BLOCK_ACCESS_TOKEN,
        eventId,
        ticketTypeId: groupTicket.id,
        purchaserFirstName: GROUP_BLOCK_PURCHASER.firstName,
        purchaserLastName: GROUP_BLOCK_PURCHASER.lastName,
        purchaserEmail: GROUP_BLOCK_PURCHASER.email,
        quantity: GROUP_BLOCK_QUANTITY,
        unitPriceCents: groupTicket.price,
        amountCents: groupAmountCents,
        currency: "usd",
        paymentMethod: "STRIPE",
        paymentStatus: "PAID",
        status: "ACTIVE",
        claimExpiresAt: GROUP_BLOCK_CLAIM_EXPIRES_AT,
        paidAt: GROUP_BLOCK_PAID_AT,
      },
    });
    let groupClaimed = 0;
    let groupUnclaimed = 0;
    for (const seat of GROUP_BLOCK_SEATS) {
      const registration = await prisma.registration.create({
        data: {
          eventId,
          ticketTypeId: groupTicket.id,
          clerkUserId: `user_ai_space_jam_group_${String(seat.seatNumber).padStart(2, "0")}`,
          firstName: seat.firstName,
          lastName: seat.lastName,
          email: seat.email,
          organization: seat.claimed
            ? GROUP_BLOCK_PURCHASER.organization
            : null,
          jobTitle: seat.jobTitle,
          avatarUrl: speakerPhotoUrlOrNull(
            `${seat.firstName} ${seat.lastName}`,
          ),
          status: seat.claimed ? "CONFIRMED" : "PENDING",
          paidAmountCents: groupTicket.price,
          inventoryExpiresAt: seat.claimed
            ? null
            : GROUP_BLOCK_CLAIM_EXPIRES_AT,
        },
      });
      await prisma.groupSeat.create({
        data: {
          groupOrderId: groupOrder.id,
          claimToken: `seed-ai-space-jam-horizon-seat-${seat.seatNumber}`,
          registrationId: registration.id,
          inviteEmail: seat.inviteEmail,
          claimedAt: seat.claimedAt,
        },
      });
      if (seat.claimed) {
        groupClaimed += 1;
        messageableAttendees.push({
          id: registration.id,
          name: `${seat.firstName} ${seat.lastName}`,
          email: seat.email,
        });
      } else {
        groupUnclaimed += 1;
      }
      console.log(
        `   + seat ${seat.seatNumber} ${seat.claimed ? "claimed" : "unclaimed"} (${seat.firstName} ${seat.lastName})`,
      );
    }
    await prisma.ticketType.update({
      where: { id: groupTicket.id },
      data: { sold: { increment: GROUP_BLOCK_QUANTITY } },
    });
    console.log(
      `   group order ${groupOrder.id}: ${groupClaimed} claimed / ${groupUnclaimed} unclaimed; ${GROUP_BLOCK_TICKET_NAME} sold +${GROUP_BLOCK_QUANTITY}`,
    );

    // ═══════════════════════════════════════════════════════
    // INSERT — hybrid/virtual sessions on existing keynotes
    // ═══════════════════════════════════════════════════════
    console.log("\n📡 Hybrid / virtual sessions…");
    const delVirtualForInsert = await prisma.virtualSession.deleteMany({
      where: { session: { eventId } },
    });
    if (delVirtualForInsert.count > 0) {
      console.log(
        `   cleared leftover virtualSession: ${delVirtualForInsert.count}`,
      );
    }
    let virtualSessionCount = 0;
    for (const hybrid of HYBRID_SESSIONS) {
      const sessionId = hybridSessionIdByTitle.get(hybrid.title);
      if (!sessionId) {
        throw new Error(
          `Hybrid seed expected existing session '${hybrid.title}' — do not invent new sessions`,
        );
      }
      await prisma.virtualSession.create({
        data: {
          sessionId,
          provider: hybrid.provider,
          status: "SCHEDULED",
          joinUrl: hybrid.joinUrl,
          hostUrl: hybrid.hostUrl ?? null,
          registrationUrl: hybrid.registrationUrl,
          externalId: hybrid.externalId ?? null,
        },
      });
      virtualSessionCount += 1;
      console.log(`   + ${hybrid.provider} → ${hybrid.title}`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — broadcast campaigns (Prisma only — never Inngest/Resend)
    // ═══════════════════════════════════════════════════════
    console.log("\n📣 Broadcasts…");
    const delBroadcastsForInsert = await prisma.broadcast.deleteMany({
      where: { eventId },
    });
    if (delBroadcastsForInsert.count > 0) {
      console.log(
        `   cleared leftover broadcast: ${delBroadcastsForInsert.count}`,
      );
    }
    const sentRecipients = messageableAttendees.slice(0, 8);
    const sentBroadcast = await prisma.broadcast.create({
      data: {
        requestId: "seed:ai-space-jam:broadcast:speaker-lineup",
        eventId,
        channel: "EMAIL",
        subject: "Speaker lineup announcement: AI Space Jam 2027",
        body:
          "The agents have a grid. Dr. Nebula Vex opens day one with Let the Agents Run Check-In, and Cmdr. Quasar Lune takes day two with Polite Agents, Hard SLAs.\n\n" +
          "The full public schedule is live — Agentic Operations, Autonomous Logistics, and Robo-Concierge — and both keynotes stream for virtual badge holders.\n\n" +
          "See you at the Heart of Gold in June.\n\n" +
          "— Mira Helm, AI Space Jam 2027",
        audience: BROADCAST_CONFIRMED_AUDIENCE,
        audienceLabel: "All confirmed attendees",
        recipientCount: sentRecipients.length,
        emailSent: sentRecipients.length,
        smsSent: 0,
        failedCount: 0,
        status: "SENT",
        createdBy: BROADCAST_CREATED_BY,
        sentAt: new Date("2026-08-18T10:00:00-04:00"),
      },
    });
    if (sentRecipients.length > 0) {
      await prisma.broadcastRecipient.createMany({
        data: sentRecipients.map((attendee, index) => ({
          broadcastId: sentBroadcast.id,
          registrationId: attendee.id,
          name: attendee.name,
          email: attendee.email,
          channel: "EMAIL" as const,
          status: index % 2 === 0 ? ("DELIVERED" as const) : ("SENT" as const),
        })),
      });
    }
    console.log(
      `   + SENT "${sentBroadcast.subject}" (${sentRecipients.length} recipients)`,
    );

    const draftBroadcast = await prisma.broadcast.create({
      data: {
        requestId: "seed:ai-space-jam:broadcast:week-of-reminder",
        eventId,
        channel: "EMAIL",
        subject: "Two weeks out: your AI Space Jam 2027 briefing",
        body:
          "Draft — do not send yet.\n\n" +
          "Badge pickup opens at 08:00 at the Heart of Gold. Check-in agents will have your QR ready; humans still handle the VIP exceptions.\n\n" +
          "If you cannot be on the floor, both keynotes stream live. Workshops and the evening reception stay in person.\n\n" +
          "Packing list, room map, and the kill-switch number for day-of agents will go in the final version.",
        audience: BROADCAST_CONFIRMED_AUDIENCE,
        audienceLabel: "All confirmed attendees",
        recipientCount: 0,
        emailSent: 0,
        smsSent: 0,
        failedCount: 0,
        status: "DRAFT",
        createdBy: BROADCAST_CREATED_BY,
        sentAt: null,
      },
    });
    console.log(`   + DRAFT "${draftBroadcast.subject}" (no recipients)`);

    // ═══════════════════════════════════════════════════════
    // Summary
    // ═══════════════════════════════════════════════════════
    const workshopCount = await prisma.session.count({
      where: { eventId, sessionType: "WORKSHOP" },
    });
    const trackCounts = await prisma.session.groupBy({
      by: ["trackId"],
      where: { eventId },
      _count: { _all: true },
    });

    const cfpCount = await prisma.cfpSubmission.count({ where: { eventId } });
    const cfpScoreTotal = await prisma.cfpScore.count({
      where: { submission: { eventId } },
    });
    const reviewTotal = await prisma.sessionReview.count({
      where: { session: { eventId } },
    });

    console.log("\n════════════════════════════════════════");
    console.log("✨ AI Space Jam sample seed complete (event-scoped)");
    console.log(`   event: ${EVENT_SLUG} (${eventId})`);
    console.log(`   tracks: ${TRACKS.length}`);
    console.log(`   sessions: ${sessionCount} (workshops: ${workshopCount})`);
    console.log(`   sessions per trackId: ${JSON.stringify(trackCounts)}`);
    console.log(`   ticket types: ${TICKET_TYPES.length}`);
    console.log(`   sponsors: ${SPONSORS.length}`);
    console.log(`   booth spaces: ${BOOTH_FLOOR_SPACES.length}`);
    console.log(`   cfp submissions: ${cfpCount} (scores: ${cfpScoreTotal})`);
    console.log(`   session reviews: ${reviewTotal}`);
    console.log(`   event reviews: ${EVENT_REVIEWS.length}`);
    console.log(`   event members: ${EVENT_MEMBERS.length}`);
    console.log(
      `   production hub: 1 project, ${hub.milestoneCount} milestones, ${hub.playbookTaskCount + hub.extraTaskCount} tasks`,
    );
    console.log(`   vendors: ${VENDORS.length}`);
    console.log(`   expense categories: ${EXPENSES.length}`);
    console.log(`   registrations: ${REGISTRATIONS.length}`);
    console.log(
      `   group order: 1 (${groupClaimed} claimed / ${groupUnclaimed} unclaimed seats)`,
    );
    console.log(`   virtual sessions: ${virtualSessionCount}`);
    console.log(`   broadcasts: 2 (SENT + DRAFT)`);
    console.log(`   directory profiles: ${DIRECTORY_PROFILES.length}`);
    console.log(`   partner contacts: ${partnerContactCount}`);
    console.log(`   scholarships: ${SCHOLARSHIPS.length}`);
    console.log(`   volunteer needs: ${VOLUNTEER_NEEDS.length}`);
    console.log(`   volunteer signups: ${volunteerSignupCount}`);
    console.log(`   media registrations: ${MEDIA_REGISTRATIONS.length}`);
    console.log(
      `   media partner applications: ${MEDIA_PARTNER_APPLICATIONS.length}`
    );
    console.log("════════════════════════════════════════\n");
  } finally {
    await prisma.$disconnect();
  }
}

// Only run when executed as a script (not when imported by unit tests).
const isDirectRun = isMainModule(import.meta.url);

if (isDirectRun) {
  seedAiSpaceJamDatabase().catch((err: unknown) => {
    console.error("\n💥 Seed failed:", err);
    process.exit(1);
  });
}
