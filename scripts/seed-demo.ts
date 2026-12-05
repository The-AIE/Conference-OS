import { createPrismaClient } from "@/lib/prisma-factory";
import {
  DISPOSABLE_STAMP_HINT,
  overriddenByDisposableStamp,
  type DisposableStampClient,
} from "@/lib/disposable-database-stamp";
import { makeSeedBatch } from "./seed-batch";
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Demo/test dataset loader (issue #282).
 *
 * Loads a self-contained dummy event (`conferenceos-demo`) with:
 * - Ticket types across ALL price tiers: free, paid, comped, vendor
 * - Users/roles across ALL non-admin roles: attendee, speaker, sponsor,
 *   reviewer, promoter, volunteer/staff — as DB-side records (Clerk
 *   metadata is not seedable). Representative registrations, CFP
 *   submissions, scholarship applications, sponsorships, sessions,
 *   conference-level EventReview social proof, and event-scoped EventMember
 *   ACL (OWNER/ADMIN/REVIEWER). EventMember ADMIN is not a site administrator.
 *
 * Administrator is NEVER created here. Admin is set via first-run setup
 * (#28 / bootstrap). Do not seed admin credentials.
 *
 * HARD SAFETY
 * ───────────
 * - Reuses the same production-host seed guard as prisma/seed.ts (B-5 /
 *   #1481): isProductionDatabaseHost in default (strict) mode, unless
 *   SEED_FORCE=1.
 * - Only ever creates/populates the event with slug `conferenceos-demo`.
 * - Every deleteMany / create for event children is filtered to THAT
 *   event id. No unscoped global wipe.
 * - All emails are @example.com dummy labels.
 *
 * Idempotent: re-run clears only this demo event's children, then
 * repopulates.
 *
 * Usage:
 *   npm run seed:demo
 *   DATABASE_URL="..." npx tsx scripts/seed-demo.ts
 */

import type {
  CfpStatus,
  PrismaClient,
  RegistrationStatus,
  ScholarshipCategory,
  ScholarshipStatus,
} from "@prisma/client";
import {
  isProductionDatabaseHost,
  PRODUCTION_DATABASE_HOST_MARKER,
} from "./database-env-guard.mjs";
import { isMainModule } from "./lib/is-main.mjs";
import {
  assertSeedSpeakerCompanyAllowed,
  assertSeedTicketTypeAllowed,
} from "../src/lib/seed-fixture-guards";

// ─── Prod host guard (B-5 / #1481 — same as prisma/seed.ts) ────
// This script is destructive for its demo event's children. Refuse every
// production fingerprint via the shared hardened guard unless the operator
// explicitly opts in with SEED_FORCE=1.

/**
 * Primary protected host fragment (B-5 / docs/DEPLOYMENT.md).
 * Re-exported from the shared guard for back-compat with unit tests.
 */
export const PRODUCTION_HOST_MARKER: string = PRODUCTION_DATABASE_HOST_MARKER;

/**
 * True when DATABASE_URL points at a production host and SEED_FORCE is
 * not exactly `"1"`. Pure — no side effects; unit-tested.
 */
export function isForbiddenProductionHost(
  databaseUrl: string | undefined,
  seedForce: string | undefined
): boolean {
  return isProductionDatabaseHost(databaseUrl) && seedForce !== "1";
}

/**
 * Refuse to seed against the production Neon host (same behavior as
 * prisma/seed.ts). Injectable args for unit tests.
 */
export function assertNotProductionDatabase(
  databaseUrl: string | undefined = process.env.DATABASE_URL,
  seedForce: string | undefined = process.env.SEED_FORCE,
  exitFn: (code: number) => void = (code) => process.exit(code)
): void {
  if (isForbiddenProductionHost(databaseUrl, seedForce)) {
    let host = "";
    try {
      host = new URL(databaseUrl || "").hostname;
    } catch {
      host = "(unparseable)";
    }
    console.error(
      "\n🛑 Refusing to seed: DATABASE_URL is a production host or a host this\n" +
        `   script cannot prove is disposable (${host}).\n` +
        "   This script deletes demo-event children. Point DATABASE_URL at a\n" +
        "   dev/staging branch instead, or set SEED_FORCE=1 to override (only\n" +
        "   ever do this deliberately, never as a habit).\n" +
        `   ${DISPOSABLE_STAMP_HINT}\n`
    );
    exitFn(1);
  }
}

// ─── Constants / fixture catalog (exported for unit tests) ─────

export const DEMO_EVENT_SLUG = "conferenceos-demo" as const;
export const DEMO_EVENT_NAME = "ConferenceOS Demo Summit";
export const DEMO_EMAIL_DOMAIN = "example.com" as const;
export const DEMO_VENUE_NAME = "ConferenceOS Demo Venue";

/** Admin is created only via first-run setup (#28) — never by this seeder. */
export const SEEDS_ADMINISTRATOR = false as const;

/**
 * Non-admin roles represented by this fixture set. Clerk roles are not
 * seedable; each maps to DB records created below.
 */
export const NON_ADMIN_ROLES = [
  "attendee",
  "speaker",
  "sponsor",
  "reviewer",
  "promoter",
  "volunteer",
] as const;

export type DemoRole = (typeof NON_ADMIN_ROLES)[number];

/** Ticket price tiers the demo must cover (issue #282). */
export const TICKET_TIERS = ["free", "paid", "comped", "vendor"] as const;
export type TicketTier = (typeof TICKET_TIERS)[number];

export type DemoTicketTypeFixture = {
  /** Stable key used by registration fixtures. */
  key: string;
  name: string;
  description: string;
  tier: TicketTier;
  price: number; // cents
  quantity: number;
  sold: number;
  isComped?: boolean;
  isVendor?: boolean;
  isScholarship?: boolean;
};

/**
 * Ticket types covering free / paid / comped / vendor.
 * Price is integer cents (see src/lib/ticket-price.ts).
 */
export const DEMO_TICKET_TYPES: DemoTicketTypeFixture[] = [
  {
    key: "free",
    name: "Community Pass (Free)",
    description: "No-cost general admission for community members. Demo free tier.",
    tier: "free",
    price: 0,
    quantity: 100,
    sold: 2,
  },
  {
    key: "paid",
    name: "General Admission",
    description: "Full paid conference access. Demo paid tier.",
    tier: "paid",
    price: 49_900, // $499.00
    quantity: 200,
    sold: 3,
  },
  {
    key: "comped",
    name: "Comped Guest",
    description: "Organizer- or sponsor-comped admission. Demo comped tier.",
    tier: "comped",
    price: 0,
    quantity: 40,
    sold: 1,
    isComped: true,
  },
  {
    key: "vendor",
    name: "Vendor / Exhibitor Pass",
    description: "Booth staff and exhibitor floor access. Demo vendor tier.",
    tier: "vendor",
    price: 19_900, // $199.00
    quantity: 50,
    sold: 1,
    isVendor: true,
  },
  {
    key: "scholarship",
    name: "Scholarship Comp",
    description: "Comped pool for approved scholarship recipients.",
    tier: "comped",
    price: 0,
    quantity: 25,
    sold: 0,
    isComped: true,
    isScholarship: true,
  },
];

export type DemoPersonaFixture = {
  role: DemoRole;
  firstName: string;
  lastName: string;
  email: string;
  organization: string;
  jobTitle: string;
  /** When set, also creates a registration on this ticket key. */
  ticketKey?: string;
  registrationStatus?: RegistrationStatus;
  paidAmountCents?: number | null;
};

/**
 * One (or more) personas per non-admin role. All emails @example.com.
 * No administrator persona exists in this list.
 */
export const DEMO_PERSONAS: DemoPersonaFixture[] = [
  // Attendees across registration states + ticket tiers
  {
    role: "attendee",
    firstName: "Ada",
    lastName: "Attendee",
    email: "ada.attendee@example.com",
    organization: "Demo Corp",
    jobTitle: "Product Manager",
    ticketKey: "paid",
    registrationStatus: "CONFIRMED",
    paidAmountCents: 49_900,
  },
  {
    role: "attendee",
    firstName: "Ben",
    lastName: "Pending",
    email: "ben.pending@example.com",
    organization: "Startup Demo LLC",
    jobTitle: "Engineer",
    ticketKey: "paid",
    registrationStatus: "PENDING",
    paidAmountCents: null,
  },
  {
    role: "attendee",
    firstName: "Cara",
    lastName: "Checkedin",
    email: "cara.checkedin@example.com",
    organization: "Community Org",
    jobTitle: "Designer",
    ticketKey: "free",
    registrationStatus: "CHECKED_IN",
    paidAmountCents: 0,
  },
  {
    role: "attendee",
    firstName: "Dan",
    lastName: "Cancelled",
    email: "dan.cancelled@example.com",
    organization: "Former Co",
    jobTitle: "Analyst",
    ticketKey: "paid",
    registrationStatus: "CANCELLED",
    paidAmountCents: 0,
  },
  {
    role: "attendee",
    firstName: "Eve",
    lastName: "Comped",
    email: "eve.comped@example.com",
    organization: "Partner Nonprofit",
    jobTitle: "Program Lead",
    ticketKey: "comped",
    registrationStatus: "CONFIRMED",
    paidAmountCents: 0,
  },
  {
    role: "attendee",
    firstName: "Finn",
    lastName: "Vendor",
    email: "finn.vendor@example.com",
    organization: "Expo Widgets Inc",
    jobTitle: "Booth Lead",
    ticketKey: "vendor",
    registrationStatus: "CONFIRMED",
    paidAmountCents: 19_900,
  },
  // Speaker (session + CFP)
  {
    role: "speaker",
    firstName: "Sam",
    lastName: "Speaker",
    email: "sam.speaker@example.com",
    organization: "Talk Labs",
    jobTitle: "Principal Engineer",
    ticketKey: "comped",
    registrationStatus: "CONFIRMED",
    paidAmountCents: 0,
  },
  // Sponsor contact
  {
    role: "sponsor",
    firstName: "Pat",
    lastName: "Sponsor",
    email: "pat.sponsor@example.com",
    organization: "Acme Demo Sponsors",
    jobTitle: "Partnerships Director",
  },
  // CFP reviewer
  {
    role: "reviewer",
    firstName: "Riley",
    lastName: "Reviewer",
    email: "riley.reviewer@example.com",
    organization: "Peer Review Co",
    jobTitle: "Program Committee",
  },
  // Promoter
  {
    role: "promoter",
    firstName: "Priya",
    lastName: "Promoter",
    email: "priya.promoter@example.com",
    organization: "Outreach Media",
    jobTitle: "Community Promoter",
  },
  // Volunteer / staff
  {
    role: "volunteer",
    firstName: "Vic",
    lastName: "Volunteer",
    email: "vic.volunteer@example.com",
    organization: "Demo Summit Staff",
    jobTitle: "Floor Volunteer",
  },
];

export type DemoCfpFixture = {
  firstName: string;
  lastName: string;
  email: string;
  bio: string;
  organization: string;
  jobTitle: string;
  talkTitle: string;
  talkAbstract: string;
  status: CfpStatus;
  linkSession?: boolean;
};

export const DEMO_CFP_SUBMISSIONS: DemoCfpFixture[] = [
  {
    firstName: "Sam",
    lastName: "Speaker",
    email: "sam.speaker@example.com",
    bio: "Demo speaker bio — original fictional content for ConferenceOS seed data.",
    organization: "Talk Labs",
    jobTitle: "Principal Engineer",
    talkTitle: "Running Events with Bounded Autonomy",
    talkAbstract:
      "How organizers keep judgment calls while agents handle check-in, schedule lint, and booth logistics. Demo CFP only.",
    status: "ACCEPTED",
    linkSession: true,
  },
  {
    firstName: "Gina",
    lastName: "Submitted",
    email: "gina.submitted@example.com",
    bio: "Demo CFP submitter awaiting review.",
    organization: "Open Demo Institute",
    jobTitle: "Researcher",
    talkTitle: "Scholarship Pipelines That Scale",
    talkAbstract:
      "A practical look at scholarship intake, review queues, and denials with consolation codes. Demo only.",
    status: "UNDER_REVIEW",
  },
  {
    firstName: "Hank",
    lastName: "Declined",
    email: "hank.declined@example.com",
    bio: "Demo declined CFP author.",
    organization: "Side Project LLC",
    jobTitle: "Founder",
    talkTitle: "Why Your Badge Printer Needs a Kill Switch",
    talkAbstract: "Lighthearted ops talk rejected in the demo set for state coverage.",
    status: "DECLINED",
  },
];

export type DemoScholarshipFixture = {
  firstName: string;
  lastName: string;
  email: string;
  organization: string;
  category: ScholarshipCategory;
  careerSituation: string;
  whyAttending: string;
  status: ScholarshipStatus;
};

export const DEMO_SCHOLARSHIPS: DemoScholarshipFixture[] = [
  {
    firstName: "Ivy",
    lastName: "Scholar",
    email: "ivy.scholar@example.com",
    organization: "Community College Demo",
    category: "STUDENT",
    careerSituation: "Second-year CS student; limited travel budget.",
    whyAttending: "Learn practical AI ops patterns for campus events.",
    status: "APPROVED",
  },
  {
    firstName: "Jules",
    lastName: "Applicant",
    email: "jules.applicant@example.com",
    organization: "Career Switcher",
    category: "CAREER_TRANSITION",
    careerSituation: "Leaving hospitality for event-tech tooling.",
    whyAttending: "Need mentors and real day-of workflow exposure.",
    status: "PENDING",
  },
  {
    firstName: "Kai",
    lastName: "Denied",
    email: "kai.denied@example.com",
    organization: "Rural Makerspace",
    category: "UNDERREPRESENTED_IN_TECH",
    careerSituation: "Runs a rural makerspace teaching teens robotics.",
    whyAttending: "Bring curriculum ideas home for students.",
    status: "DENIED",
  },
];

export type DemoEventReviewFixture = {
  rating: number;
  npsScore?: number;
  comment: string;
  attendeeName: string;
  isHighlighted?: boolean;
  status?: "PENDING" | "APPROVED" | "REJECTED";
};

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
export const DEMO_EVENT_REVIEWS: DemoEventReviewFixture[] = [
  {
    rating: 5,
    npsScore: 10,
    comment:
      "The bounded-autonomy keynote was the first time I have heard an organizer admit what the agents actually decide versus what a human still has to. I rewrote our check-in runbook on the flight home.",
    attendeeName: "Nora Pell",
    isHighlighted: true,
  },
  {
    rating: 5,
    npsScore: 9,
    comment:
      "Scholarship intake that does not feel like a lottery is rare. The demo of the review queue, denials with consolation codes, and the approved-comp path was worth the ticket by itself.",
    attendeeName: "Dev Rahman",
    isHighlighted: true,
  },
  {
    rating: 5,
    npsScore: 9,
    comment:
      "Small venue, sharp program. I spent the hallway track arguing about badge-printer kill switches and left with three people I will keep working with.",
    attendeeName: "Marisol Vega",
  },
  {
    rating: 4,
    npsScore: 8,
    comment:
      "Excellent ops content. Docking a point because the popular workshop filled before I could transfer off the waitlist — please stream the overflow next year.",
    attendeeName: "Owen Blake",
  },
  {
    rating: 4,
    npsScore: 8,
    comment:
      "Strong signal-to-noise. Ten minutes between sessions is not enough when everyone is trying to reprint a badge that jammed at lunch.",
    attendeeName: "Sable Truong",
  },
  {
    rating: 4,
    npsScore: 7,
    comment:
      "Good value and genuinely practitioner-led. The pre-read for the autonomy lab went out late, so the first hour was environment setup instead of the actual material.",
    attendeeName: "Micah Dorn",
  },
  {
    rating: 3,
    npsScore: 6,
    comment:
      "Talks were solid but registration backed into the lobby people were trying to leave. Worth fixing before you sell this many tickets again.",
    attendeeName: "Helena Cho",
  },
  {
    rating: 3,
    npsScore: 6,
    comment:
      "Content held up. Calling the breakout a keynote hall is a stretch — I watched the opening from the doorway on a phone screen.",
    attendeeName: "Rafi Mendel",
  },
  {
    rating: 2,
    npsScore: 4,
    comment:
      "The check-in crew workshop ran forty minutes over and I missed the session I actually flew in for. If a block is ninety minutes, end it at ninety minutes.",
    attendeeName: "Quinn Adler",
  },
  {
    rating: 5,
    npsScore: 9,
    comment:
      "Second year at this demo summit and I still leave with something I ship the following week rather than a tote bag.",
    attendeeName: "Talia Nguyen",
    status: "PENDING",
  },
];

export type DemoEventMemberFixture = {
  email: string;
  role: "OWNER" | "ADMIN" | "REVIEWER";
};

/**
 * Organizer-workspace ACL grants for the demo event. EventMemberRole is
 * OWNER | ADMIN | REVIEWER — not a public-facing job title. userId stays
 * null: assignment may predate sign-in (schema comment on EventMember).
 * Emails are distinct from DEMO_PERSONAS / CFP / scholarship fixtures.
 */
export const DEMO_EVENT_MEMBERS: DemoEventMemberFixture[] = [
  { email: "morgan.helm@example.com", role: "OWNER" },
  { email: "alex.ops@example.com", role: "ADMIN" },
  { email: "jordan.panel@example.com", role: "REVIEWER" },
];

// ─── Time helpers ──────────────────────────────────────────

/** Demo event dates: 2027-09-14–15 (America/New_York, EDT = UTC-4). */
const DAY1 = "2027-09-14";
const DAY2 = "2027-09-15";

function et(day: string, hhmm: string): Date {
  return new Date(`${day}T${hhmm}:00-04:00`);
}

function demoClerkId(index: number): string {
  return `user_demo_${String(index + 1).padStart(3, "0")}`;
}

// ─── Clear children (event-scoped only) ────────────────────

/**
 * Deletes only rows belonging to the given event id. Never unscoped
 * deleteMany. Global Sponsor / Venue rows are intentionally kept.
 */
export async function clearDemoEventChildren(
  prisma: PrismaClient,
  eventId: string
): Promise<void> {
  console.log("🧹 Clearing existing rows for conferenceos-demo only…");

  const delVolSignups = await prisma.volunteerSignup.deleteMany({
    where: { eventId },
  });
  console.log(`   volunteerSignup: ${delVolSignups.count}`);
  const delVolNeeds = await prisma.volunteerNeed.deleteMany({
    where: { eventId },
  });
  console.log(`   volunteerNeed: ${delVolNeeds.count}`);

  const delPromoters = await prisma.promoterReport.deleteMany({
    where: { eventId },
  });
  console.log(`   promoterReport: ${delPromoters.count}`);

  const delReviewers = await prisma.cfpReviewer.deleteMany({
    where: { eventId },
  });
  console.log(`   cfpReviewer: ${delReviewers.count}`);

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
    await prisma.virtualRegistration.deleteMany({
      where: { registrationId: { in: registrationIds } },
    });
  }

  const delRegs = await prisma.registration.deleteMany({ where: { eventId } });
  console.log(`   registration: ${delRegs.count}`);

  await prisma.groupOrder.deleteMany({ where: { eventId } });
  await prisma.ticketOrder.deleteMany({ where: { eventId } });
  await prisma.discountCode.deleteMany({ where: { eventId } });
  const delTickets = await prisma.ticketType.deleteMany({ where: { eventId } });
  console.log(`   ticketType: ${delTickets.count}`);

  const sessionIds = (
    await prisma.session.findMany({
      where: { eventId },
      select: { id: true },
    })
  ).map((s) => s.id);
  if (sessionIds.length > 0) {
    await prisma.sessionReview.deleteMany({
      where: { sessionId: { in: sessionIds } },
    });
    await prisma.cfpSubmission.updateMany({
      where: { eventId, sessionId: { in: sessionIds } },
      data: { sessionId: null },
    });
  }

  await prisma.speakerComm.deleteMany({ where: { eventId } });
  // CfpScore cascades from CfpSubmission.
  const delCfps = await prisma.cfpSubmission.deleteMany({ where: { eventId } });
  console.log(`   cfpSubmission: ${delCfps.count}`);

  const delSessions = await prisma.session.deleteMany({ where: { eventId } });
  console.log(`   session: ${delSessions.count}`);
  await prisma.track.deleteMany({ where: { eventId } });

  await prisma.sponsorCompTicket.deleteMany({ where: { eventId } });

  const eventSponsorIds = (
    await prisma.eventSponsor.findMany({
      where: { eventId },
      select: { id: true },
    })
  ).map((s) => s.id);
  if (eventSponsorIds.length > 0) {
    await prisma.boothSpace.updateMany({
      where: { eventId, eventSponsorId: { in: eventSponsorIds } },
      data: { eventSponsorId: null, status: "AVAILABLE" },
    });
    await prisma.eventSponsor.deleteMany({ where: { eventId } });
  }

  await prisma.sponsorAddOn.deleteMany({ where: { eventId } });
  await prisma.sponsorInventoryCommitment.deleteMany({ where: { eventId } });
  await prisma.sponsorTier.deleteMany({ where: { eventId } });
  // NOTE: global Sponsor and Venue rows are intentionally NOT deleted.
}

// ─── Venue resolve (demo-only name; never deletes globals) ─

async function resolveDemoVenue(prisma: PrismaClient) {
  const existing = await prisma.venue.findFirst({
    where: { name: DEMO_VENUE_NAME, wifiNetwork: "ConferenceOS-Demo",
      // Require a seed-stamped owner; exclude other events, room references, and layouts.
      events: { some: { slug: DEMO_EVENT_SLUG, seedBatch: { startsWith: "seed-demo:" } }, every: { slug: DEMO_EVENT_SLUG } }, boothLayouts: { none: {} },
      rooms: { every: {
        sessions: { every: { event: { slug: DEMO_EVENT_SLUG } } },
        tracks: { every: { event: { slug: DEMO_EVENT_SLUG } } },
      } },
    },
    select: { id: true, name: true },
  });
  if (existing) {
    console.log(`   reusing venue: ${existing.name} (${existing.id})`);
    return prisma.venue.update({
      where: { id: existing.id },
      data: { state: "EX", zip: "00000" },
      select: { id: true, name: true },
    });
  }
  const created = await prisma.venue.create({
    data: {
      name: DEMO_VENUE_NAME,
      address: "100 Demo Way",
      city: "Demo City",
      state: "EX",
      zip: "00000",
      country: "US",
      parkingInfo: "Demo parking — fictional venue for ConferenceOS seed data.",
      accessibilityInfo: "Fully accessible demo venue.",
      wifiNetwork: "ConferenceOS-Demo",
      wifiPassword: "demo-only",
    },
    select: { id: true, name: true },
  });
  console.log(`   created venue: ${created.name} (${created.id})`);
  return created;
}

// ─── Seed body ─────────────────────────────────────────────

export async function seedDemoDataset(prisma: PrismaClient): Promise<{
  eventId: string;
  slug: string;
}> {
  const seedBatch = makeSeedBatch("seed-demo");
  if (SEEDS_ADMINISTRATOR) {
    // Defensive: fixture constant must remain false.
    throw new Error(
      "HARD SAFETY: SEEDS_ADMINISTRATOR must be false — admin is via #28 first-run setup only."
    );
  }

  console.log("🏟️  Resolving demo venue…");
  const venue = await resolveDemoVenue(prisma);

  let event = await prisma.event.findUnique({
    where: { slug: DEMO_EVENT_SLUG },
    select: {
      id: true,
      slug: true,
      name: true,
      venueId: true,
      startDate: true,
      endDate: true,
      timezone: true,
    },
  });

  if (event && event.slug !== DEMO_EVENT_SLUG) {
    throw new Error(
      `HARD SAFETY: resolved event slug is '${event.slug}', expected '${DEMO_EVENT_SLUG}'. Aborting.`
    );
  }

  if (!event) {
    console.log(
      `\n✨ Creating event slug='${DEMO_EVENT_SLUG}' (self-contained demo dataset)…`
    );
    event = await prisma.event.create({
      data: {
        seedBatch,
        name: DEMO_EVENT_NAME,
        slug: DEMO_EVENT_SLUG,
        description:
          "ConferenceOS Demo Summit — self-contained dummy event covering all non-admin roles and all ticket tiers (free/paid/comped/vendor). All content is fictional @example.com data for dev/staging. Administrator is NOT seeded; use first-run setup (#28).",
        startDate: et(DAY1, "08:00"),
        endDate: et(DAY2, "18:00"),
        venueId: venue.id,
        status: "PUBLISHED",
        scheduleStatus: "PUBLISHED",
        schedulePublishedAt: new Date(),
        timezone: "America/New_York",
        demoMode: true,
        hashtag: "#ConferenceOSDemo",
        themePrimaryColor: "#307FE2",
        themeAccentColor: "#EF8B39",
        themeDarkBg: "#0B1220",
        agentName: "Aiden",
        agentContext:
          "ConferenceOS Demo Summit (slug conferenceos-demo) is a fictional one-event dummy dataset for exercising registrations, CFP, sponsors, reviewers, promoters, and volunteers. No admin is seeded.",
        agentGreeting:
          "Welcome to the ConferenceOS demo summit. Ask about tickets, sessions, or scholarships.",
        ticketSaleOpen: true,
        scholarshipOpen: true,
        cfpOpen: true,
        supportEmail: `support@${DEMO_EMAIL_DOMAIN}`,
      },
      select: {
        id: true,
        slug: true,
        name: true,
        venueId: true,
        startDate: true,
        endDate: true,
        timezone: true,
      },
    });
    console.log(`   created event id=${event.id}`);
  } else {
    console.log(
      `\n✅ Found existing event id=${event.id} slug=${event.slug} — clearing children and repopulating`
    );
    await clearDemoEventChildren(prisma, event.id);
    await prisma.event.update({
      where: { id: event.id },
      data: {
        seedBatch,
        name: DEMO_EVENT_NAME,
        description:
          "ConferenceOS Demo Summit — self-contained dummy event covering all non-admin roles and all ticket tiers (free/paid/comped/vendor). All content is fictional @example.com data for dev/staging. Administrator is NOT seeded; use first-run setup (#28).",
        startDate: et(DAY1, "08:00"),
        endDate: et(DAY2, "18:00"),
        venueId: venue.id,
        status: "PUBLISHED",
        scheduleStatus: "PUBLISHED",
        schedulePublishedAt: new Date(),
        demoMode: true,
        hashtag: "#ConferenceOSDemo",
        ticketSaleOpen: true,
        scholarshipOpen: true,
        cfpOpen: true,
        supportEmail: `support@${DEMO_EMAIL_DOMAIN}`,
      },
    });
  }

  const eventId = event.id;
  if (event.slug !== DEMO_EVENT_SLUG) {
    throw new Error(
      `HARD SAFETY: event slug mismatch ('${event.slug}' !== '${DEMO_EVENT_SLUG}'). Aborting.`
    );
  }

  // ── Track + session (speaker role) ───────────────────────
  console.log("\n📚 Track + session…");
  const track = await prisma.track.create({
    data: {
      eventId,
      name: "Demo Track",
      description: "Single track for the ConferenceOS demo dataset.",
      color: "#307FE2",
      seedBatch,
    },
  });

  const speaker = DEMO_PERSONAS.find((p) => p.role === "speaker")!;
  assertSeedSpeakerCompanyAllowed(speaker.organization, {
    label: "Running Events with Bounded Autonomy",
    bio: "Demo speaker bio — original fictional content for ConferenceOS seed data.",
  });
  const session = await prisma.session.create({
    data: {
      seedBatch,
      eventId,
      trackId: track.id,
      title: "Running Events with Bounded Autonomy",
      slug: "conferenceos-demo-bounded-autonomy",
      description:
        "Keynote-style demo session. Fictional speaker and content for ConferenceOS.",
      speakerName: `${speaker.firstName} ${speaker.lastName}`,
      speakerTitle: speaker.jobTitle,
      speakerCompany: speaker.organization,
      speakerBio:
        "Demo speaker bio — original fictional content for ConferenceOS seed data.",
      startTime: et(DAY1, "09:00"),
      endTime: et(DAY1, "09:45"),
      sessionType: "KEYNOTE",
      tags: ["demo", "ops", "agents"],
      isPublished: true,
    },
  });
  await prisma.sessionSpeaker.create({
    data: {
      seedBatch,
      sessionId: session.id,
      name: `${speaker.firstName} ${speaker.lastName}`,
      title: speaker.jobTitle,
      company: speaker.organization,
      bio: "Demo speaker bio — original fictional content for ConferenceOS seed data.",
      displayOrder: 0,
    },
  });
  console.log(`   + session: ${session.title}`);

  // ── Ticket types (all tiers) ─────────────────────────────
  console.log("\n🎫 Ticket types (all tiers)…");
  const ticketByKey = new Map<
    string,
    { id: string; price: number; name: string }
  >();
  const saleStart = new Date("2026-09-01T00:00:00-04:00");
  const saleEnd = new Date("2027-09-13T23:59:59-04:00");
  // demoMode event — purchasable tickets are allowed (#1425).
  const eventDemoMode = true;
  for (const t of DEMO_TICKET_TYPES) {
    assertSeedTicketTypeAllowed({
      price: t.price,
      saleStartsAt: saleStart,
      saleEndsAt: saleEnd,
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
        isComped: t.isComped ?? false,
        isVendor: t.isVendor ?? false,
        isScholarship: t.isScholarship ?? false,
        saleStartsAt: saleStart,
        saleEndsAt: saleEnd,
      },
    });
    ticketByKey.set(t.key, {
      id: created.id,
      price: t.price,
      name: t.name,
    });
    console.log(
      `   + [${t.tier}] ${t.name} @ ${t.price}¢ (comped=${!!t.isComped}, vendor=${!!t.isVendor})`
    );
  }

  // ── Registrations (attendee states + tiers) ──────────────
  console.log("\n🧍 Registrations…");
  let regIndex = 0;
  for (const p of DEMO_PERSONAS) {
    if (!p.ticketKey) continue;
    const ticket = ticketByKey.get(p.ticketKey);
    if (!ticket) {
      throw new Error(`Unknown ticket key '${p.ticketKey}' for ${p.email}`);
    }
    const status = p.registrationStatus ?? "CONFIRMED";
    await prisma.registration.create({
      data: {
        eventId,
        ticketTypeId: ticket.id,
        clerkUserId: demoClerkId(regIndex),
        firstName: p.firstName,
        lastName: p.lastName,
        email: p.email,
        organization: p.organization,
        jobTitle: p.jobTitle,
        status,
        paidAmountCents:
          p.paidAmountCents === undefined ? ticket.price : p.paidAmountCents,
        checkInAt:
          status === "CHECKED_IN" ? et(DAY1, "08:15") : null,
      },
    });
    regIndex += 1;
    console.log(
      `   + [${status}] ${p.firstName} ${p.lastName} → ${ticket.name} (${p.role})`
    );
  }

  // ── CFP submissions (+ scores for UNDER_REVIEW) ──────────
  console.log("\n📋 CFP submissions…");
  for (const c of DEMO_CFP_SUBMISSIONS) {
    const submission = await prisma.cfpSubmission.create({
      data: {
        eventId,
        firstName: c.firstName,
        lastName: c.lastName,
        email: c.email,
        bio: c.bio,
        organization: c.organization,
        jobTitle: c.jobTitle,
        talkTitle: c.talkTitle,
        talkAbstract: c.talkAbstract,
        talkFormat: "SESSION",
        talkLevel: "INTERMEDIATE",
        trackPreference: "Demo Track",
        status: c.status,
        sessionId: c.linkSession ? session.id : null,
      },
    });
    if (c.status === "UNDER_REVIEW") {
      await prisma.cfpScore.create({
        data: {
          submissionId: submission.id,
          reviewerClerkId: "user_demo_reviewer",
          relevance: 4,
          clarity: 4,
          speakerCred: 3,
          overall: 4,
          notes: "Demo score — solid abstract for the demo set.",
        },
      });
    }
    console.log(`   + [${c.status}] ${c.firstName} ${c.lastName}: ${c.talkTitle}`);
  }

  // ── CFP reviewer (reviewer role) ─────────────────────────
  console.log("\n🔎 CFP reviewers…");
  const reviewer = DEMO_PERSONAS.find((p) => p.role === "reviewer")!;
  await prisma.cfpReviewer.create({
    data: {
      eventId,
      email: reviewer.email,
      name: `${reviewer.firstName} ${reviewer.lastName}`,
      clerkUserId: "user_demo_reviewer",
      status: "ACTIVE",
    },
  });
  console.log(`   + ${reviewer.email} [ACTIVE]`);

  // ── Sponsor tier + EventSponsor (sponsor role) ──────────
  console.log("\n🚀 Sponsor…");
  const sponsorPersona = DEMO_PERSONAS.find((p) => p.role === "sponsor")!;
  const tier = await prisma.sponsorTier.create({
    data: {
      eventId,
      name: "Demo Gold",
      description: "Demo sponsorship level for ConferenceOS seed data.",
      kind: "LEVEL",
      price: 1_000_000, // $10,000
      benefits: ["Logo on website", "One booth", "Two comped tickets"],
      maxSponsors: 5,
      logoSize: "large",
      boothIncluded: true,
      boothSizeOptions: ["10x10"],
      ticketsIncluded: 2,
      emailMailings: 1,
      displayOrder: 0,
      isPublished: true,
      seedBatch,
    },
  });
  await prisma.sponsorBenefit.create({
    data: {
      tierId: tier.id,
      name: "Logo on website",
      description: "Company logo on the public sponsors page.",
      displayOrder: 0,
      seedBatch,
    },
  });

  let sponsor = await prisma.sponsor.findFirst({
    where: { companyName: sponsorPersona.organization },
  });
  if (!sponsor) {
    sponsor = await prisma.sponsor.create({
      data: {
        seedBatch,
        companyName: sponsorPersona.organization,
        website: "https://example.com/acme-demo-sponsors",
        description: "Fictional demo sponsor company for ConferenceOS.",
        contactName: `${sponsorPersona.firstName} ${sponsorPersona.lastName}`,
        contactEmail: sponsorPersona.email,
      },
    });
  } else {
    sponsor = await prisma.sponsor.update({
      where: { id: sponsor.id },
      data: {
        contactName: `${sponsorPersona.firstName} ${sponsorPersona.lastName}`,
        contactEmail: sponsorPersona.email,
        description: "Fictional demo sponsor company for ConferenceOS.",
      },
    });
  }
  await prisma.eventSponsor.create({
    data: {
      eventId,
      sponsorId: sponsor.id,
      tierId: tier.id,
      boothNumber: "D-01",
      paid: true,
      notes: "ConferenceOS demo seed — fictional EventSponsor.",
      seedBatch,
    },
  });
  console.log(`   + ${sponsor.companyName} → ${tier.name}`);

  // ── Promoter report (promoter role) ──────────────────────
  console.log("\n📣 Promoter report…");
  const promoter = DEMO_PERSONAS.find((p) => p.role === "promoter")!;
  await prisma.promoterReport.create({
    data: {
      eventId,
      promoterName: `${promoter.firstName} ${promoter.lastName}`,
      promoterEmail: promoter.email,
      reportType: "REGISTRATION_SUMMARY",
      reportData: {
        source: "conferenceos-demo-seed",
        note: "Dummy promoter report for role coverage.",
        confirmedCount: 4,
        pendingCount: 1,
      },
      periodStart: et(DAY1, "00:00"),
      periodEnd: et(DAY2, "23:59"),
    },
  });
  console.log(`   + ${promoter.email} [REGISTRATION_SUMMARY]`);

  // ── Volunteer need + signup (volunteer/staff role) ───────
  console.log("\n🙋 Volunteer…");
  const volunteer = DEMO_PERSONAS.find((p) => p.role === "volunteer")!;
  const need = await prisma.volunteerNeed.create({
    data: {
      eventId,
      title: "Demo Check-in Crew",
      description:
        "Badge printing backup and queue help. Demo volunteer need only.",
      slotsNeeded: 4,
      location: "Main lobby",
      startTime: et(DAY1, "07:30"),
      endTime: et(DAY1, "11:00"),
      displayOrder: 0,
      isPublished: true,
      seedBatch,
    },
  });
  await prisma.volunteerSignup.create({
    data: {
      needId: need.id,
      eventId,
      name: `${volunteer.firstName} ${volunteer.lastName}`,
      email: volunteer.email,
      notes: "Demo volunteer signup.",
      status: "CONFIRMED",
      clerkUserId: "user_demo_volunteer",
    },
  });
  console.log(`   + ${volunteer.email} → ${need.title}`);

  // ── Scholarships ─────────────────────────────────────────
  console.log("\n🎓 Scholarship applications…");
  const scholarshipTicket = ticketByKey.get("scholarship");
  for (const s of DEMO_SCHOLARSHIPS) {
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
            ? "Demo denial — pool full; consolation not issued in seed."
            : s.status === "APPROVED"
              ? "Demo approval — conferenceos-demo seed."
              : null,
      },
    });
    console.log(`   + [${s.status}] ${s.firstName} ${s.lastName}`);
  }

  // ── Event reviews (conference-level social proof) ────────
  // Deliberately NOT all fives. A test dataset where every rating is
  // perfect never exercises averaging, sorting, filtering, or the
  // moderation queue — and it makes the public rollup look fake.
  console.log("\n🌟 Event reviews…");
  let eventReviewCount = 0;
  for (const r of DEMO_EVENT_REVIEWS) {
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
          `2027-09-${String(16 + (eventReviewCount % 14)).padStart(2, "0")}T12:00:00Z`,
        ),
      },
    });
    eventReviewCount += 1;
  }
  const ratingSpread = DEMO_EVENT_REVIEWS.reduce<Record<number, number>>(
    (acc, r) => {
      acc[r.rating] = (acc[r.rating] ?? 0) + 1;
      return acc;
    },
    {},
  );
  console.log(`   event reviews: ${eventReviewCount}`);
  console.log(`   rating spread: ${JSON.stringify(ratingSpread)}`);

  // ── Event members (organizer workspace ACL) ──────────────
  console.log("\n👥 Event members…");
  let eventMemberCount = 0;
  for (const m of DEMO_EVENT_MEMBERS) {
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

  // ── Summary ──────────────────────────────────────────────
  const counts = {
    tickets: await prisma.ticketType.count({ where: { eventId } }),
    regs: await prisma.registration.count({ where: { eventId } }),
    cfps: await prisma.cfpSubmission.count({ where: { eventId } }),
    reviewers: await prisma.cfpReviewer.count({ where: { eventId } }),
    sponsors: await prisma.eventSponsor.count({ where: { eventId } }),
    promoters: await prisma.promoterReport.count({ where: { eventId } }),
    volunteers: await prisma.volunteerSignup.count({ where: { eventId } }),
    scholarships: await prisma.scholarshipApplication.count({
      where: { eventId },
    }),
    sessions: await prisma.session.count({ where: { eventId } }),
    eventReviews: await prisma.eventReview.count({ where: { eventId } }),
    eventMembers: await prisma.eventMember.count({ where: { eventId } }),
  };

  console.log("\n════════════════════════════════════════");
  console.log("✨ ConferenceOS demo seed complete (event-scoped)");
  console.log(`   event: ${DEMO_EVENT_SLUG} (${eventId})`);
  console.log(`   ticket types: ${counts.tickets}`);
  console.log(`   registrations: ${counts.regs}`);
  console.log(`   cfp submissions: ${counts.cfps}`);
  console.log(`   cfp reviewers: ${counts.reviewers}`);
  console.log(`   event sponsors: ${counts.sponsors}`);
  console.log(`   promoter reports: ${counts.promoters}`);
  console.log(`   volunteer signups: ${counts.volunteers}`);
  console.log(`   scholarships: ${counts.scholarships}`);
  console.log(`   sessions: ${counts.sessions}`);
  console.log(`   event reviews: ${counts.eventReviews}`);
  console.log(`   event members: ${counts.eventMembers}`);
  console.log(
    "   admin: NOT seeded (use first-run setup / bootstrap — issue #28)"
  );
  console.log("════════════════════════════════════════\n");

  return { eventId, slug: DEMO_EVENT_SLUG };
}

// ─── CLI entry ─────────────────────────────────────────────

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error(
      "🛑 DATABASE_URL is not set. Export it explicitly before running this seeder."
    );
    process.exit(1);
  }

  const prisma = createPrismaClient();
  // #45: a database stamped disposable through this same connection
  // target may be seeded; a stamp never unlocks a known production host.
  if (
    !(
      isForbiddenProductionHost(process.env.DATABASE_URL, process.env.SEED_FORCE) &&
      (await overriddenByDisposableStamp(
        process.env.DATABASE_URL,
        prisma as unknown as DisposableStampClient,
        console.log
      ))
    )
  ) {
    assertNotProductionDatabase();
  }
  try {
    await seedDemoDataset(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

// Only run when executed as a script (not when imported by unit tests).
const isDirectRun = isMainModule(import.meta.url);

if (isDirectRun) {
  main().catch((err: unknown) => {
    console.error("\n💥 Demo seed failed:", err);
    process.exit(1);
  });
}
