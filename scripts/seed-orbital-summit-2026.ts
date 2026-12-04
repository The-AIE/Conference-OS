/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Self-contained past-event seeder: `Orbital Summit 2026` (slug `orbital-summit-2026`).
 *
 * Creates the event if missing; if it already exists, clears ONLY that event's
 * children (scoped to its id) and repopulates. Money is integer cents.
 *
 * Theme: a fictional COMPLETED two-day practitioner conference held on the
 * Lanternwake Orbital Habitat (Lanternwake) — produced under the Space Jam site brand
 * as a past archive event. Substance-first program (ops, systems, reliability),
 * tiny rooms (the joke), sold-out headcount of ~2,900. All people, companies,
 * and sponsors are original fiction.
 *
 * Populates: Lanternwake venue (resolve-or-create) + 11 rooms, 6 tracks, ~14 published
 * sessions with SessionSpeakers, ticket types (sold-out story), a sample of
 * checked-in registrations for the completed-event check-in / no-show story,
 * event-scoped sponsor tiers + EventSponsors, a few session recaps/reviews
 * for the recap page, conference-level EventReview social proof, event-scoped
 * EventMember ACL (OWNER/ADMIN/REVIEWER), one published OffsiteEvent (Starwell
 * reception aboard the Lanternwake — no mapsUrl), and a resolved Sponsors-queue
 * SupportCase plus the shared UnroutedInboundEmail row for the cross-event
 * Sponsors inbox (#1798 / #1745).
 *
 * HARD SAFETY
 * ───────────
 * - Only ever creates/populates the event with slug `orbital-summit-2026`.
 * - Every deleteMany / create for event children is filtered to THAT event id.
 * - Never touches other events (including ai-space-jam and demo).
 * - Never deletes global Sponsor or Venue rows used by other events.
 * - Venue is resolve-or-create by name; never deleted.
 * - No unscoped deleteMany.
 * - Production-host guard (same spirit as scripts/seed-demo.ts): refuses
 *   DATABASE_URL hosts matching the canonical protected list in
 *   the install map and private operator identifiers (via isProductionDatabaseHost)
 *   unless SEED_FORCE=1.
 *
 * Usage (operator-run only — agents must NOT execute this against a DB):
 *   npm run seed:orbital-summit-2026
 *   DATABASE_URL="..." npx tsx scripts/seed-orbital-summit-2026.ts
 */

// PrismaClient stays as a type-only import: the helpers below take the client
// as a parameter, but constructing one now goes through the factory (Prisma 7
// requires a driver adapter, so `new PrismaClient()` throws).
import type { PrismaClient, RoomType, SessionType } from "@prisma/client";
import { isMainModule } from "./lib/is-main.mjs";
import { createPrismaClient } from "@/lib/prisma-factory";
import {
  DISPOSABLE_STAMP_HINT,
  overriddenByDisposableStamp,
  type DisposableStampClient,
} from "@/lib/disposable-database-stamp";
import {
  assertSeedSpeakerCompanyAllowed,
  assertSeedTicketTypeAllowed,
} from "../src/lib/seed-fixture-guards";
import { isProductionDatabaseHost } from "./database-env-guard.mjs";
import { makeSeedBatch } from "./seed-batch";
import { seedOrbitalSummitSponsorsInbox } from "./lib/seed-sponsors-inbox";

// ─── Prod host guard (B-5 — same pattern as scripts/seed-orbital-booths.ts) ─
// This script is destructive for its event's children. Refuse every host in
// the canonical protected list (the install map and private operator identifiers) unless
// the operator explicitly opts in with SEED_FORCE=1.

/**
 * True when DATABASE_URL points at a forbidden production host and SEED_FORCE
 * is not exactly `"1"`. Pure — no side effects. Delegates host matching to
 * isProductionDatabaseHost so every protected host
 * are covered without a local marker list.
 */
export function isForbiddenProductionHost(
  databaseUrl: string | undefined,
  seedForce: string | undefined
): boolean {
  return isProductionDatabaseHost(databaseUrl) && seedForce !== "1";
}

/**
 * Refuse to seed against production Neon hosts (same behavior as
 * scripts/seed-demo.ts, full canonical protected-host list). Injectable
 * args for unit tests.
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
        "   This script deletes Orbital Summit event children. Point DATABASE_URL\n" +
        "   at a dev/staging branch instead, or set SEED_FORCE=1 to override (only\n" +
        "   ever do this deliberately, never as a habit).\n" +
        `   ${DISPOSABLE_STAMP_HINT}\n`
    );
    exitFn(1);
  }
}

// ─── Constants ─────────────────────────────────────────────

const EVENT_SLUG = "orbital-summit-2026" as const;
const EVENT_NAME = "Orbital Summit 2026";
const VENUE_NAME = "Lanternwake Orbital Habitat";

// March 12–13 2026 (past relative to 2026-07-26). UTC for LEO honesty.
const DAY1 = "2026-03-12";
const DAY2 = "2026-03-13";

/** ~2,900 sold-out story for the archive/recap. */
const SOLD_OUT_CAPACITY = 2_900;

function utc(day: string, hhmm: string): Date {
  // hhmm like "09:00" or "14:30" — UTC
  return new Date(`${day}T${hhmm}:00.000Z`);
}

function slugify(title: string): string {
  return `orbital-summit-2026-${title}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
}

/**
 * Speaker avatar. Reuses the hand-directed painted demo cast
 * (public/avatars/space-jam/*.webp) so this archive event matches the Space
 * Jam demo instead of showing DiceBear robots. Every seeded speaker is mapped;
 * DiceBear remains only as a defensive fallback for a speaker added later
 * without an assigned portrait.
 */
const SPEAKER_AVATARS: Record<string, string> = {
  "Sera Voss": "/avatars/space-jam/aria-kepler.webp",
  "Kai Morrow": "/avatars/space-jam/titan-brooks.webp",
  "Lina Okoye": "/avatars/space-jam/iris-kalu.webp",
  "Jonas Kestrel": "/avatars/space-jam/atlas-rinn.webp",
  "Mira Solis": "/avatars/space-jam/mira-quill.webp",
  "Theo Brandt": "/avatars/space-jam/orion-vale.webp",
  "Anya Cruz": "/avatars/space-jam/vex-andromeda.webp",
  "Reed Calder": "/avatars/space-jam/dex-mare.webp",
  "Priya Nadir": "/avatars/space-jam/kira-apsis.webp",
  "Ellis Quinn": "/avatars/space-jam/finn-apogee.webp",
  "Noor Hale": "/avatars/space-jam/elara-sagan.webp",
  "Maren Holt": "/avatars/space-jam/rio-celeste.webp",
};

/** DiceBear bottts fallback — unique per speaker name (allowlisted in next.config). */
function speakerPhotoUrl(name: string): string {
  return (
    SPEAKER_AVATARS[name] ??
    `https://api.dicebear.com/9.x/bottts/png?seed=${encodeURIComponent(name)}`
  );
}

/**
 * Demo sponsor logos: no geometric DiceBear placeholders (#718).
 *
 * These used to return null, which rendered as blank tiles on the public
 * sponsors page — the seven Orbital sponsors were the only ones on the site
 * without a mark. Each now has a committed icon+wordmark lockup under
 * public/sponsors/orbital-summit/, background-removed so the transparent
 * PNG survives the homepage marquee's invert filter the same way the Space
 * Jam SVG lockups do.
 *
 * Unknown company → null, which still degrades to a company-name wordmark.
 * Never point this at a placeholder-avatar service.
 */
const ORBITAL_SPONSOR_LOGO_SLUGS = new Set([
  "osculating-systems",
  "deorbit-systems",
  "apogee-cloud",
  "cascade-compute",
  "northstar-freight",
  "halcyon-robotics",
  "meridian-health",
]);

function sponsorLogoUrl(companyName: string): string | null {
  const slug = companyName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return ORBITAL_SPONSOR_LOGO_SLUGS.has(slug)
    ? `/sponsors/orbital-summit/${slug}.png`
    : null;
}

// ─── Venue rooms (exact names + jokes) ─────────────────────

type RoomSeed = {
  name: string;
  capacity: number;
  softCapacity?: number;
  roomType: RoomType;
  notes?: string;
  floor?: string;
};

const ROOMS: RoomSeed[] = [
  {
    name: "Starwell Observation Dome",
    capacity: 12,
    softCapacity: 15,
    roomType: "KEYNOTE",
    notes: "Seats 12, standing room for 3.",
    floor: "Starwell",
  },
  {
    name: "Lumenweave Lab",
    capacity: 8,
    roomType: "WORKSHOP",
    notes: "Bench space for hands-on modules. Bring a tether.",
    floor: "Lumen Deck",
  },
  {
    name: "Morrow Junction",
    capacity: 10,
    roomType: "BREAKOUT",
    floor: "Morrow Deck",
  },
  {
    name: "Tangle Junction",
    capacity: 10,
    roomType: "BREAKOUT",
    floor: "Tangle Deck",
  },
  {
    name: "Driftglass Lounge",
    capacity: 14,
    roomType: "NETWORKING",
    notes: "Sponsor lounge",
    floor: "Driftglass",
  },
  {
    name: "Emberwake Porch",
    capacity: 8,
    roomType: "NETWORKING",
    notes: "Outdoor terrace. No atmosphere.",
    floor: "Ember Deck",
  },
  {
    name: "Cloudspindle Cargo Bay",
    capacity: 20,
    roomType: "EXPO",
    notes: "Exhibits in soft stowage. Mind the hatch.",
    floor: "Cargo",
  },
  {
    name: "Glowgrain Galley",
    capacity: 6,
    roomType: "NETWORKING",
    notes: "Coffee, recycled.",
    floor: "Glowgrain Deck",
  },
  {
    name: "Farstep Airlock",
    capacity: 6,
    roomType: "BREAKOUT",
    notes: "Overflow seating. BYO suit.",
    floor: "Farstep",
  },
  {
    name: "Softstep Exercise Nook",
    capacity: 4,
    roomType: "NETWORKING",
    notes: "The hallway track, literally.",
    floor: "Stillwater Annex",
  },
  {
    name: "Stillwater Annex",
    capacity: 4,
    roomType: "REGISTRATION",
    notes: "The one with the toilet in it.",
    floor: "Stillwater Deck",
  },
];

// ─── Tracks ────────────────────────────────────────────────

const TRACKS: Array<{ name: string; description: string; color: string }> = [
  {
    name: "Orbital Ops",
    description:
      "Day-of production in constrained volume: check-in, room flips, and crew rest when every corridor is a chokepoint.",
    color: "#307FE2",
  },
  {
    name: "Systems & Reliability",
    description:
      "Fault trees, telemetry, and how to keep a live program running when sensors lie and hatch schedules slip.",
    color: "#7C3AED",
  },
  {
    name: "Human Factors",
    description:
      "Cognitive load, sleep debt, and guest experience when the venue is a closed loop with no lobby coffee cart.",
    color: "#EF8B39",
  },
  {
    name: "Logistics Mesh",
    description:
      "Cargo, consumables, and last-minute kit — planning for mass, volume, and the next visiting vehicle.",
    color: "#F59E0B",
  },
  {
    name: "Compute in Vacuum",
    description:
      "Edge inference, downlink budgets, and what operators actually ship when bandwidth is a ration, not a pipe.",
    color: "#10B981",
  },
  {
    name: "Governance & Safety",
    description:
      "Consent, kill switches, and accountability when automation makes decisions faster than a crew can meet.",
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
  sera: {
    name: "Sera Voss",
    title: "Principal Systems Engineer",
    company: "Osculating Systems",
    bio: "Builds closed-loop ops stacks for programs that cannot 'open another ballroom.' Former flight-software lead; allergic to slideware without a fault tree.",
    xHandle: "@SeraVossOrbital",
    linkedinUrl: "https://example.org/profiles/sera-voss-demo",
  },
  kai: {
    name: "Kai Morrow",
    title: "CEO",
    company: "Deorbit Systems",
    bio: "Runs end-of-life planning for hardware that outlives its schedule. Speaks in budgets, mass limits, and honest contingency tables.",
    xHandle: "@KaiMorrow",
    linkedinUrl: "https://example.org/profiles/kai-morrow-demo",
  },
  lina: {
    name: "Lina Okoye",
    title: "Head of Thermal Systems",
    company: "Vacuum Dynamics",
    bio: "Keeps heat where it belongs when the audience is twelve people and the projector is a heat source. Writes runbooks operators actually open.",
    linkedinUrl: "https://example.org/profiles/lina-okoye-demo",
  },
  jonas: {
    name: "Jonas Kestrel",
    title: "Founder",
    company: "Halcyon Robotics",
    bio: "Ships dexterous tools for cramped modules. Believes every demo needs a safe stow position and a five-minute abort.",
    xHandle: "@JonasKestrel",
  },
  mira: {
    name: "Mira Solis",
    title: "Staff Data Scientist",
    company: "Kuiper Analytics",
    bio: "Turns sparse telemetry into decisions without inventing confidence. Prefers calibration over dashboards that smile.",
    linkedinUrl: "https://example.org/profiles/mira-solis-demo",
  },
  theo: {
    name: "Theo Brandt",
    title: "Flight Director",
    company: "Lagrange Point",
    bio: "Orchestrates multi-crew timelines with veto points humans can find in the dark. Radio discipline optional; decision logs mandatory.",
    xHandle: "@TheoBrandtFD",
  },
  anya: {
    name: "Anya Cruz",
    title: "VP Infrastructure",
    company: "Apogee Cloud",
    bio: "Designs ground segments that degrade gracefully when the path to orbit is a queue, not a guarantee.",
    linkedinUrl: "https://example.org/profiles/anya-cruz-demo",
  },
  reed: {
    name: "Reed Calder",
    title: "Principal Engineer",
    company: "Terminal Velocity",
    bio: "Latency budgets for systems that cannot wait for a perfect link. Still carries a printed contingency card.",
    xHandle: "@ReedCalder",
  },
  priya: {
    name: "Priya Nadir",
    title: "Ops Lead, Cargo Programs",
    company: "Northstar Freight",
    bio: "Sequences stowage and late swaps when every kilogram is negotiated. Laughs at 'just ship another pallet.'",
    linkedinUrl: "https://example.org/profiles/priya-nadir-demo",
  },
  ellis: {
    name: "Ellis Quinn",
    title: "Research Director",
    company: "Cascade Compute",
    bio: "Edge models for constrained power envelopes. Measures success in joules and false-negative rates, not keynote demos.",
    xHandle: "@EllisQuinn",
  },
  noor: {
    name: "Noor Hale",
    title: "Product Lead",
    company: "Ionosphere",
    bio: "Builds attendee tools for places with bad RF and worse Wi-Fi. Soft tone, hard offline modes.",
    linkedinUrl: "https://example.org/profiles/noor-hale-demo",
  },
  maren: {
    name: "Maren Holt",
    title: "Clinical Systems Architect",
    company: "Meridian Health",
    bio: "Applies closed-environment human factors from medical systems to multi-day programs: rest, hydration, and escalation that does not shame the crew.",
    xHandle: "@MarenHolt",
  },
};

// ─── Sessions (~14, mixed types, both days) ────────────────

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
  roomName: string;
  tags?: string[];
  recapSummary?: string;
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
      "Best conference I have been to in five years, and nobody tried to sell me anything. Every talk had a number in it that someone had actually measured.",
    attendeeName: "Dara Whitlock",
    isHighlighted: true,
  },
  {
    rating: 5,
    npsScore: 10,
    comment:
      "Zen and the Art of Spaceship Repair was worth the ticket on its own. Stripping the coolant loop a second time without the manual is the only time a workshop has ever actually changed how I debug.",
    attendeeName: "Emeka Sorenson",
    isHighlighted: true,
  },
  {
    rating: 5,
    npsScore: 9,
    comment:
      "The hallway track is literally a treadmill nook and it was still the best networking I have had all year. Small venue forces conversations that a convention centre lets you avoid.",
    attendeeName: "Priyanka Oyelaran",
  },
  {
    rating: 5,
    npsScore: 9,
    comment:
      "Came for the sessions, stayed for the fault tree argument that broke out in the Glowgrain Galley at 11pm. Three of us have since rewritten our on-call escalation because of it.",
    attendeeName: "Tomas Ferreira",
  },
  {
    rating: 4,
    npsScore: 9,
    comment:
      "Excellent programming. The only reason this is not a five is that I could not get into two of the sessions I flew in for. Please stream the Starwell talks next year even if it is just audio.",
    attendeeName: "Sadie Kwon",
  },
  {
    rating: 4,
    npsScore: 8,
    comment:
      "How to Build Your Robot delivered exactly what it promised, including the part where my robot dropped everything for two hours. Mixed teams was the right call.",
    attendeeName: "Idris Lambert",
  },
  {
    rating: 4,
    npsScore: 8,
    comment:
      "Strong signal-to-noise. Would have liked more time between sessions — ten minutes is not enough when the corridor is single file.",
    attendeeName: "Renata Vuković",
  },
  {
    rating: 4,
    npsScore: 8,
    comment:
      "The closing talk on boring contingencies should be required viewing. Docking my own review a point because the schedule app did not reflect the room change until after it happened.",
    attendeeName: "Marcus Adeyemi",
  },
  {
    rating: 4,
    npsScore: 7,
    comment:
      "Good value and genuinely practitioner-led. The AI for the 4th Dimension pre-read went out late, so a chunk of the first hour was spent on environment setup instead of the actual material.",
    attendeeName: "Hana Lindqvist",
  },
  {
    rating: 4,
    npsScore: 8,
    comment:
      "Second year attending and the quality held up as it got bigger, which I did not expect. The sponsor floor in the cargo bay is refreshingly low-pressure.",
    attendeeName: "Beatriz Nakamura",
  },
  {
    rating: 3,
    npsScore: 6,
    comment:
      "Content was strong but the logistics were rough. Registration in Stillwater Annex means a queue that backs into the room people are trying to leave. Worth fixing before you sell this many tickets again.",
    attendeeName: "Colin Rafferty",
  },
  {
    rating: 3,
    npsScore: 6,
    comment:
      "Solid talks, but calling twelve seats a keynote hall is a stretch. I watched the opening from a corridor on a phone screen.",
    attendeeName: "Yusuf El-Amin",
  },
  {
    rating: 3,
    npsScore: 7,
    comment:
      "Enjoyed it overall. Wifi dropped during the afternoon block on day one, which was awkward for a workshop that needed package installs.",
    attendeeName: "Greta Sollandsen",
  },
  {
    rating: 2,
    npsScore: 4,
    comment:
      "The tabletop aborts workshop ran forty minutes over and I missed my transport window. If a session is ninety minutes, end it at ninety minutes — some of us cannot simply catch the next one.",
    attendeeName: "Anselm Duarte",
  },
  {
    rating: 2,
    npsScore: 3,
    comment:
      "Sold out means sold out. Selling standing room for a room that seats twelve is not a capacity strategy, it is an apology in advance. The content deserved a better venue.",
    attendeeName: "Frances Oyelowo",
  },
  {
    rating: 5,
    npsScore: 10,
    comment:
      "Third year running and still the only event where I leave with things I ship the following week rather than a tote bag.",
    attendeeName: "Nikolai Brandt",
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
  { email: "nora.helm@orbital-summit.example.invalid", role: "OWNER" },
  { email: "kit.ops@orbital-summit.example.invalid", role: "ADMIN" },
  { email: "juno.panel@orbital-summit.example.invalid", role: "REVIEWER" },
];

const SESSIONS: SessionBlueprint[] = [
  {
    track: "Orbital Ops",
    title: "Opening Keynote: Running a Conference in Twelve Seats",
    description:
      "Sera Voss on program design when capacity is a hard physical limit: prioritization, overflow discipline, and why standing room still needs a safety plan.",
    speakerKey: "sera",
    sessionType: "KEYNOTE",
    day: DAY1,
    start: "09:00",
    end: "10:00",
    roomName: "Starwell Observation Dome",
    tags: ["keynote", "ops", "capacity"],
    recapSummary:
      "Voss framed capacity as a design constraint, not a marketing problem. The takeaway: publish the overflow rules before ticket one, and keep a human veto on every automated waitlist promotion.",
  },
  {
    track: "Systems & Reliability",
    title: "Fault Trees for Day-Of Ops",
    description:
      "Theo Brandt walks a live fault tree for check-in, AV, and crew rest — and how to pick the one number on the board that actually drives a decision.",
    speakerKey: "theo",
    sessionType: "TALK",
    day: DAY1,
    start: "10:30",
    end: "11:15",
    roomName: "Morrow Junction",
    tags: ["reliability", "ops"],
    recapSummary:
      "Brandt's fault tree put crew rest and single-point AV failure at the top of the board. Operators left with a one-page template, not a 40-row spreadsheet.",
  },
  {
    track: "Logistics Mesh",
    title: "Mass, Volume, and the Late Crate",
    description:
      "Priya Nadir on renegotiating stowage when a sponsor kit arrives after the last cargo cut, without breaking the next module's schedule.",
    speakerKey: "priya",
    sessionType: "TALK",
    day: DAY1,
    start: "10:30",
    end: "11:15",
    roomName: "Tangle Junction",
    tags: ["logistics", "cargo"],
  },
  {
    track: "Compute in Vacuum",
    title: "Workshop: Edge Inference on a Power Budget",
    description:
      "Hands-on with Ellis Quinn: measure joules, set hard caps, and ship models that degrade before they brown out the bus.",
    speakerKey: "ellis",
    sessionType: "WORKSHOP",
    day: DAY1,
    start: "11:30",
    end: "13:00",
    roomName: "Lumenweave Lab",
    tags: ["workshop", "edge", "compute"],
  },
  {
    track: "Human Factors",
    title: "Cognitive Load After Sleep Debt",
    description:
      "Maren Holt on guest experience and staff decision quality when the venue has no lobby and everyone is half a sleep cycle short.",
    speakerKey: "maren",
    coSpeakers: ["noor"],
    sessionType: "TALK",
    day: DAY1,
    start: "13:30",
    end: "14:15",
    roomName: "Morrow Junction",
    tags: ["human-factors", "ux"],
  },
  {
    track: "Governance & Safety",
    title: "Lightning: Kill Switches You Can Find in the Dark",
    description:
      "Ten minutes on labeled aborts, freeze modes, and why the override must be boring and physical.",
    speakerKey: "kai",
    sessionType: "LIGHTNING",
    day: DAY1,
    start: "14:30",
    end: "14:40",
    roomName: "Farstep Airlock",
    tags: ["lightning", "safety"],
  },
  {
    track: "Systems & Reliability",
    title: "Panel: When Telemetry Lies",
    description:
      "Operators debate ground truth when occupancy sensors, badge scans, and radio traffic disagree — and who owns the call.",
    speakerKey: "mira",
    coSpeakers: ["theo", "lina", "reed"],
    sessionType: "PANEL",
    day: DAY1,
    start: "15:00",
    end: "16:00",
    roomName: "Starwell Observation Dome",
    tags: ["panel", "data-quality"],
    recapSummary:
      "The panel agreed: pick a single source of truth for capacity, log every override, and never let a smiling dashboard outrank a crew member on the floor.",
  },
  {
    track: "Human Factors",
    title: "Keynote: Polite Tools, Hard Constraints",
    description:
      "Noor Hale on attendee-facing systems that stay useful offline, admit uncertainty, and escalate to a human without ticket-queue theater.",
    speakerKey: "noor",
    sessionType: "KEYNOTE",
    day: DAY2,
    start: "09:00",
    end: "10:00",
    roomName: "Starwell Observation Dome",
    tags: ["keynote", "product", "offline"],
    recapSummary:
      "Hale's rule: if the network is a rumor, the product must still route people to the right hatch. Offline modes and human handoff were the whole keynote.",
  },
  {
    track: "Compute in Vacuum",
    title: "Downlink Budgets for Live Programs",
    description:
      "Anya Cruz on what you stream, what you store, and what you simply do not send when bandwidth is rationed.",
    speakerKey: "anya",
    sessionType: "TALK",
    day: DAY2,
    start: "10:30",
    end: "11:15",
    roomName: "Morrow Junction",
    tags: ["networking", "ops"],
  },
  {
    track: "Logistics Mesh",
    title: "Panel: Visiting Vehicles and Late Swaps",
    description:
      "Cargo leads and ops directors on renegotiating kits, booth crates, and consumables against a rigid vehicle calendar.",
    speakerKey: "priya",
    coSpeakers: ["kai", "jonas", "theo"],
    sessionType: "PANEL",
    day: DAY2,
    start: "10:30",
    end: "11:30",
    roomName: "Tangle Junction",
    tags: ["panel", "logistics"],
  },
  {
    track: "Systems & Reliability",
    title: "Thermal Reality Check for AV in a Can",
    description:
      "Lina Okoye on heat, projectors, and why 'one more light' is a systems problem on a closed thermal loop.",
    speakerKey: "lina",
    sessionType: "TALK",
    day: DAY2,
    start: "11:45",
    end: "12:30",
    roomName: "Lumenweave Lab",
    tags: ["thermal", "av"],
  },
  {
    track: "Orbital Ops",
    title: "Lightning: Badge Lines Without a Lobby",
    description:
      "Rapid patterns for staggered check-in when the registration desk is four people and a hatch.",
    speakerKey: "sera",
    sessionType: "LIGHTNING",
    day: DAY2,
    start: "13:00",
    end: "13:10",
    roomName: "Stillwater Annex",
    tags: ["lightning", "check-in"],
  },
  {
    track: "Governance & Safety",
    title: "Workshop: Writing the Abort You Will Actually Use",
    description:
      "Kai Morrow facilitates tabletop aborts: freeze, partial cancel, full scrub — with scripts staff can read under stress.",
    speakerKey: "kai",
    coSpeakers: ["maren"],
    sessionType: "WORKSHOP",
    day: DAY2,
    start: "13:30",
    end: "15:00",
    roomName: "Lumenweave Lab",
    tags: ["workshop", "safety", "governance"],
  },
  {
    track: "Compute in Vacuum",
    title: "Closing Talk: Ship the Boring Contingency",
    description:
      "Reed Calder closes on latency budgets, printed run cards, and why the best orbital software is the one that fails loud and early.",
    speakerKey: "reed",
    coSpeakers: ["ellis", "anya"],
    sessionType: "TALK",
    day: DAY2,
    start: "15:30",
    end: "16:15",
    roomName: "Starwell Observation Dome",
    tags: ["closing", "reliability"],
    recapSummary:
      "Calder closed the summit on boring contingencies: printed cards, early fails, and latency budgets that survive a bad pass. No rocket emoji required.",
  },

  // ─── Named hands-on workshops ──────────────────────────────────────────
  // Longer-form, seat-limited sessions. The Session model has no dedicated
  // prerequisites/materials fields, so those are folded into the description
  // the way an organizer would actually write a workshop listing.
  {
    track: "Systems & Reliability",
    title: "Zen and the Art of Spaceship Repair",
    description:
      "Pirsig argued that you cannot maintain a machine you resent, and three hours in a cramped module will test that. You will strip and rebuild a coolant loop assembly by hand, working from a fault tree rather than a checklist, and you will do it twice — once with the manual and once without. The point is not the loop; it is learning to tell the difference between a system telling you something and a system merely making noise, which is the same judgment call you make every time an alert fires at 2am. Sera Voss and Ellis Frame facilitate, and both have opinions about torque specs. Prerequisites: comfort with basic hand tools; no aerospace background needed. Bring: closed-toe shoes, and a real failure from your own stack that still bothers you — we will work several of them in the last hour.",
    speakerKey: "sera",
    coSpeakers: ["ellis"],
    sessionType: "WORKSHOP",
    day: DAY1,
    start: "13:30",
    end: "16:30",
    roomName: "Lumenweave Lab",
    tags: ["workshop", "hands-on", "maintenance", "reliability"],
    recapSummary:
      "Voss and Frame ran the coolant loop twice — once by the manual, once by feel — and the room's own failure stories filled the last hour. The recurring lesson: most teams escalate noise and ignore signal because the checklist never taught them which was which.",
  },
  {
    track: "Logistics Mesh",
    title: "How to Build Your Robot",
    description:
      "You will leave with a working robot, and it will be worse than you hoped, which is the lesson. Starting from a bin of actuators, a controller board, and no instructions, small teams build a machine that can pick up an object, move it across a table, and set it down without dropping it — a task that sounds trivial until the gripper meets an object it was not designed for. Jonas Kestrel walks the room through the three failure modes that kill most builds, and every robot must demonstrate a safe stow position and a five-second abort before it is allowed to run. Expect to redesign at least once. Prerequisites: none; teams are mixed on purpose so mechanical and software people have to explain themselves to each other. Bring: a laptop; all hardware is supplied and stays with the venue.",
    speakerKey: "jonas",
    coSpeakers: ["anya"],
    sessionType: "WORKSHOP",
    day: DAY1,
    start: "10:30",
    end: "13:00",
    roomName: "Farstep Airlock",
    tags: ["workshop", "hands-on", "robotics", "build"],
    recapSummary:
      "Eleven teams, nine working grippers, and one memorable failure that dropped its payload every single time until someone questioned the assumption in the spec rather than the code. Kestrel's abort-before-you-run rule caught two builds that would have damaged the bench.",
  },
  {
    track: "Compute in Vacuum",
    title: "Artificial Intelligence for the 4th Dimension",
    description:
      "Most production models are trained as though time is just another column, and then behave strangely the moment the world moves underneath them. This workshop is about the fourth dimension as a first-class modeling problem: drift, delayed labels, seasonality that is not annual, and the awkward fact that your training set knows the future relative to the moment you are predicting. You will take a deliberately leaky time-series pipeline, find the leak, fix it, and watch the accuracy drop to something honest. Noor Alvi and Mira Sandoval then walk through backtesting that survives contact with a real operations calendar. Prerequisites: working Python and some exposure to model training; this is not an introduction to machine learning. Bring: a laptop with Python 3.11+ and the environment from the pre-read, which goes out a week ahead.",
    speakerKey: "noor",
    coSpeakers: ["mira"],
    sessionType: "WORKSHOP",
    day: DAY2,
    start: "12:00",
    end: "15:00",
    roomName: "Morrow Junction",
    tags: ["workshop", "hands-on", "machine-learning", "time-series"],
    recapSummary:
      "Every team found the leak; most were unhappy about what the honest accuracy number turned out to be. Alvi's line stuck: a model that looks great in backtest and bad in production is not a broken model, it is a broken backtest.",
  },
];

// ─── Tickets (sold-out ~2,900 story) ───────────────────────

const TICKET_TYPES: Array<{
  name: string;
  description: string;
  price: number;
  quantity: number;
  sold: number;
  saleStartsAt: Date;
  saleEndsAt: Date;
}> = [
  {
    name: "Early Bird",
    description:
      "Limited early pricing — full access to both days, tracks, and networking modules.",
    price: 34_900,
    quantity: 800,
    sold: 800,
    saleStartsAt: new Date("2025-09-01T00:00:00.000Z"),
    saleEndsAt: new Date("2025-12-31T23:59:59.000Z"),
  },
  {
    name: "General Admission",
    description:
      "Full conference access — keynotes, tracks, expo cargo bay, and included galley windows.",
    price: 54_900,
    quantity: 1_600,
    sold: 1_600,
    saleStartsAt: new Date("2026-01-01T00:00:00.000Z"),
    saleEndsAt: new Date("2026-03-11T23:59:59.000Z"),
  },
  {
    name: "Crew / Ops Pass",
    description:
      "Staff and partner ops pass — floor access, mission-control briefings, no keynote seat guarantee.",
    price: 19_900,
    quantity: 400,
    sold: 400,
    saleStartsAt: new Date("2025-10-01T00:00:00.000Z"),
    saleEndsAt: new Date("2026-03-11T23:59:59.000Z"),
  },
  {
    name: "Scholarship Comp",
    description: "Comped pool for approved scholarship recipients (past event — closed).",
    price: 0,
    quantity: 100,
    sold: 100,
    saleStartsAt: new Date("2025-09-01T00:00:00.000Z"),
    saleEndsAt: new Date("2026-02-15T23:59:59.000Z"),
  },
];
// sold sum = 800+1600+400+100 = 2900

// ─── Registrations (completed-event check-in volume) ───────
//
// This event never seeded attendee rows. A COMPLETED sold-out archive with
// zero check-ins looks empty in organizer check-in / no-show reports, so we
// add a representative door-scan sample — not 2,900 rows. Check-in is
// Registration.checkInAt (null = not scanned); status CHECKED_IN matches the
// door-scan write path. Two CONFIRMED rows without checkInAt are deliberate
// no-shows so the completed event is not 100% scanned.

const ORBITAL_REGISTRATIONS: Array<{
  firstName: string;
  lastName: string;
  email: string;
  organization: string;
  jobTitle: string;
  ticketName: string;
  status: "CHECKED_IN" | "CONFIRMED";
  checkInAt: Date | null;
  paidAmountCents: number;
}> = [
  {
    firstName: "Ryn",
    lastName: "Solstice",
    email: "ryn.solstice@orbital-summit.example.invalid",
    organization: "Deorbit Systems",
    jobTitle: "Flight Director",
    ticketName: "Early Bird",
    status: "CHECKED_IN",
    checkInAt: utc(DAY1, "07:42"),
    paidAmountCents: 34_900,
  },
  {
    firstName: "Tess",
    lastName: "Okoye",
    email: "tess.okoye@orbital-summit.example.invalid",
    organization: "Halcyon Robotics",
    jobTitle: "Reliability Lead",
    ticketName: "General Admission",
    status: "CHECKED_IN",
    checkInAt: utc(DAY1, "07:51"),
    paidAmountCents: 54_900,
  },
  {
    firstName: "Ivo",
    lastName: "Brandt",
    email: "ivo.brandt@orbital-summit.example.invalid",
    organization: "Apogee Cloud",
    jobTitle: "Platform Engineer",
    ticketName: "Early Bird",
    status: "CHECKED_IN",
    checkInAt: utc(DAY1, "08:03"),
    paidAmountCents: 34_900,
  },
  {
    firstName: "Nessa",
    lastName: "Quill",
    email: "nessa.quill@orbital-summit.example.invalid",
    organization: "Cascade Compute",
    jobTitle: "Ops Analyst",
    ticketName: "General Admission",
    status: "CHECKED_IN",
    checkInAt: utc(DAY1, "08:11"),
    paidAmountCents: 54_900,
  },
  {
    firstName: "Pax",
    lastName: "Meridian",
    email: "pax.meridian@orbital-summit.example.invalid",
    organization: "Meridian Health",
    jobTitle: "Crew Physician",
    ticketName: "General Admission",
    status: "CHECKED_IN",
    checkInAt: utc(DAY1, "08:18"),
    paidAmountCents: 54_900,
  },
  {
    firstName: "Lumen",
    lastName: "Hart",
    email: "lumen.hart@orbital-summit.example.invalid",
    organization: "Northstar Freight",
    jobTitle: "Logistics Lead",
    ticketName: "Crew / Ops Pass",
    status: "CHECKED_IN",
    checkInAt: utc(DAY1, "08:24"),
    paidAmountCents: 19_900,
  },
  {
    firstName: "Soren",
    lastName: "Vale",
    email: "soren.vale@orbital-summit.example.invalid",
    organization: "Occultation Systems",
    jobTitle: "Research Engineer",
    ticketName: "Early Bird",
    status: "CHECKED_IN",
    checkInAt: utc(DAY1, "08:33"),
    paidAmountCents: 34_900,
  },
  {
    firstName: "Yara",
    lastName: "Kestrel",
    email: "yara.kestrel@orbital-summit.example.invalid",
    organization: "Vacuum Dynamics",
    jobTitle: "Systems Engineer",
    ticketName: "General Admission",
    status: "CHECKED_IN",
    checkInAt: utc(DAY1, "08:41"),
    paidAmountCents: 54_900,
  },
  {
    firstName: "Oren",
    lastName: "Peck",
    email: "oren.peck@orbital-summit.example.invalid",
    organization: "Terminal Velocity",
    jobTitle: "Site Lead",
    ticketName: "General Admission",
    status: "CHECKED_IN",
    checkInAt: utc(DAY1, "08:55"),
    paidAmountCents: 54_900,
  },
  {
    firstName: "Indira",
    lastName: "Moss",
    email: "indira.moss@orbital-summit.example.invalid",
    organization: "Kepler Institute of Coordination",
    jobTitle: "Fellow",
    ticketName: "Scholarship Comp",
    status: "CHECKED_IN",
    checkInAt: utc(DAY1, "09:08"),
    paidAmountCents: 0,
  },
  {
    firstName: "Quin",
    lastName: "Adler",
    email: "quin.adler@orbital-summit.example.invalid",
    organization: "Stellar Dynamics",
    jobTitle: "Product Manager",
    ticketName: "General Admission",
    status: "CONFIRMED",
    checkInAt: null,
    paidAmountCents: 54_900,
  },
  {
    firstName: "Bryn",
    lastName: "Voss",
    email: "bryn.voss@orbital-summit.example.invalid",
    organization: "Aether Ops",
    jobTitle: "Community Organizer",
    ticketName: "Scholarship Comp",
    status: "CONFIRMED",
    checkInAt: null,
    paidAmountCents: 0,
  },
];

// ─── Sponsors ──────────────────────────────────────────────

const TIERS: Array<{
  name: string;
  description: string;
  price: number;
  maxSponsors: number;
  logoSize: string;
  boothIncluded: boolean;
  boothSizeOptions: string[];
  ticketsIncluded: number;
  emailMailings: number;
  displayOrder: number;
  benefits: Array<{ name: string; description: string; quantity?: number }>;
}> = [
  {
    name: "Presenting",
    description: "Top-tier partnership for Orbital Summit 2026.",
    price: 7_500_000, // $75,000
    maxSponsors: 1,
    logoSize: "xl",
    boothIncluded: true,
    boothSizeOptions: ["10x10"],
    ticketsIncluded: 12,
    emailMailings: 2,
    displayOrder: 0,
    benefits: [
      { name: "Opening keynote recognition", description: "Verbal + slide recognition at open." },
      { name: "Primary logo placement", description: "Largest logo on site and signage." },
      { name: "Expo bay priority", description: "Preferred location in Cloudspindle Cargo Bay.", quantity: 1 },
    ],
  },
  {
    name: "Gold",
    description: "High-visibility partnership with lounge access.",
    price: 3_500_000, // $35,000
    maxSponsors: 4,
    logoSize: "lg",
    boothIncluded: true,
    boothSizeOptions: ["8x8"],
    ticketsIncluded: 6,
    emailMailings: 1,
    displayOrder: 1,
    benefits: [
      { name: "Logo on event site", description: "Gold-tier logo block." },
      { name: "Driftglass lounge access", description: "Sponsor lounge passes.", quantity: 4 },
    ],
  },
  {
    name: "Silver",
    description: "Supporting partner with brand presence on materials.",
    price: 1_500_000, // $15,000
    maxSponsors: 8,
    logoSize: "md",
    boothIncluded: false,
    boothSizeOptions: [],
    ticketsIncluded: 3,
    emailMailings: 0,
    displayOrder: 2,
    benefits: [
      { name: "Logo on recap page", description: "Listed with Silver partners." },
    ],
  },
];

const SPONSORS: Array<{
  companyName: string;
  website: string;
  description: string;
  contactName: string;
  contactEmail: string;
  tierName: string;
  boothNumber?: string;
  paid: boolean;
  xHandle?: string;
}> = [
  {
    companyName: "Osculating Systems",
    website: "https://osculating-systems.example.invalid",
    description: "Closed-loop ops tooling for constrained venues.",
    contactName: "Sera Voss",
    contactEmail: "sponsors@osculating-systems.example.invalid",
    tierName: "Presenting",
    boothNumber: "C-01",
    paid: true,
    xHandle: "@OsculatingSystems",
  },
  {
    companyName: "Deorbit Systems",
    website: "https://deorbit-systems.example.invalid",
    description: "End-of-life planning and safe teardown playbooks.",
    contactName: "Kai Morrow",
    contactEmail: "hello@deorbit-systems.example.invalid",
    tierName: "Gold",
    boothNumber: "C-02",
    paid: true,
  },
  {
    companyName: "Apogee Cloud",
    website: "https://apogee-cloud.example.invalid",
    description: "Ground-segment infrastructure that degrades gracefully.",
    contactName: "Anya Cruz",
    contactEmail: "partners@apogee-cloud.example.invalid",
    tierName: "Gold",
    boothNumber: "C-03",
    paid: true,
  },
  {
    companyName: "Cascade Compute",
    website: "https://cascade-compute.example.invalid",
    description: "Edge models for power-constrained programs.",
    contactName: "Ellis Quinn",
    contactEmail: "sponsors@cascade-compute.example.invalid",
    tierName: "Gold",
    paid: true,
  },
  {
    companyName: "Northstar Freight",
    website: "https://northstar-freight.example.invalid",
    description: "Cargo sequencing for late kits and visiting vehicles.",
    contactName: "Priya Nadir",
    contactEmail: "sales@northstar-freight.example.invalid",
    tierName: "Silver",
    paid: true,
  },
  {
    companyName: "Halcyon Robotics",
    website: "https://halcyon-robotics.example.invalid",
    description: "Dexterous tools for cramped modules.",
    contactName: "Jonas Kestrel",
    contactEmail: "hello@halcyon-robotics.example.invalid",
    tierName: "Silver",
    paid: true,
  },
  {
    companyName: "Meridian Health",
    website: "https://meridian-health.example.invalid",
    description: "Human-factors systems for multi-day closed environments.",
    contactName: "Maren Holt",
    contactEmail: "partnerships@meridian-health.example.invalid",
    tierName: "Silver",
    paid: true,
  },
];

const REVIEW_COMMENTS = [
  "Packed starwell, clear takeaways, zero hype — rare for a keynote.",
  "Fault-tree session was immediately useful on Monday morning ops.",
  "Workshop paced for real constraints; left with a power budget sheet.",
  "Panel stayed honest about bad sensors and who owns the call.",
  "Lightning on kill switches was the best ten minutes of the day.",
];

const REVIEW_ATTENDEES = [
  "Aria Kestrel",
  "Finn Apogee",
  "Cyra Valles",
  "Remy Drift",
  "Sable Orbit",
];

// ─── Event copy ────────────────────────────────────────────

const EVENT_DESCRIPTION = `Orbital Summit 2026 was a two-day practitioner conference on running live programs under hard physical constraints — capacity, power, bandwidth, and crew rest.

Sessions covered day-of ops, reliability, logistics, human factors, and governance. Rooms were deliberately small (this is a space station). The program sold out at ${SOLD_OUT_CAPACITY.toLocaleString()} attendees.

Produced by Space Jam as a past archive event. All speakers and sponsors are fictional sample content for ConferenceOS.`;

const AGENT_CONTEXT = `Orbital Summit 2026 (slug orbital-summit-2026) is a COMPLETED fictional two-day conference (March 12–13, 2026) held at the Lanternwake Orbital Habitat venue. Tracks: Orbital Ops, Systems & Reliability, Human Factors, Logistics Mesh, Compute in Vacuum, Governance & Safety. Status COMPLETED, sold out (~2,900). All speakers and sponsors are fictional. Includes one published OffsiteEvent: Reception Aboard the Lanternwake Orbital Habitat (Starwell Observation Dome, day-one evening; mapsUrl left null — no Earth maps for LEO).`;

// ─── Offsite events (published social / venue extras) ──────
//
// OffsiteEvent is a separate model from Session: it powers the public
// /offsite pages and the organizer offsite-events manager. The reception
// below is deliberately "aboard" the same station the conference already
// occupies — the offsite is a module, not a different planet. mapsUrl is
// omitted (null): there is no real map for a fictional LEO berth, matching
// the venue seed which also leaves maps alone.

type OffsiteEventBlueprint = {
  title: string;
  description: string;
  locationName: string;
  day: typeof DAY1 | typeof DAY2;
  start: string;
  end: string;
  isPublished: boolean;
  // mapsUrl intentionally absent — leave null for unmappable / fictional sites.
};

const OFFSITE_EVENTS: OffsiteEventBlueprint[] = [
  {
    title: "Reception Aboard the Lanternwake Orbital Habitat",
    description:
      "Day one closes in the Starwell Observation Dome with the full speaker roster, rehydrated small plates, and a view of the Earth that does not care about your session overrun. Capacity is whatever the current hatch configuration allows; Mission Control will not re-berth a visiting vehicle for one more guest. Bring a towel if you must — the air circulation will explain the rest. Drinks are pouch-sealed. Networking is not.",
    locationName: "Lanternwake Orbital Habitat",
    day: DAY1,
    start: "18:30",
    end: "20:30",
    isPublished: true,
  },
];

// ─── Venue resolve-or-create (+ rooms by name) ─────────────

async function resolveVenue(prisma: PrismaClient): Promise<{
  id: string;
  name: string;
}> {
  let venue = await prisma.venue.findFirst({
    where: { name: VENUE_NAME,
      // Require a seed-stamped owner; exclude other events, room references, and layouts.
      events: { some: { slug: EVENT_SLUG, seedBatch: { startsWith: "seed-orbital-summit-2026:" } }, every: { slug: EVENT_SLUG } }, boothLayouts: { none: {} },
      rooms: { every: {
        sessions: { every: { event: { slug: EVENT_SLUG } } },
        tracks: { every: { event: { slug: EVENT_SLUG } } },
      } },
    },
    select: { id: true, name: true },
  });

  if (venue) {
    console.log(`   reusing venue: ${venue.name} (${venue.id})`);
    await prisma.venue.update({
      where: { id: venue.id },
      data: {
        address: "Orbital demo setting — no postal address",
        city: "Lanternwake Orbit",
        state: "EX",
        zip: "00000",
        country: "US",
        website: "https://lanternwake.example.invalid",
        parkingInfo:
          "No parking. Visiting vehicles only. Coordinate berthing with Mission Control.",
        accessibilityInfo:
          "Handrails throughout. Hatch lip thresholds vary by module. Accessible paths depend on current configuration.",
        wifiNetwork: "Lanternwake-Guest",
        wifiPassword: "demo-only-not-real",
        emergencyContact: "Mission Control (demo)",
      },
    });
  } else {
    venue = await prisma.venue.create({
      data: {
        name: VENUE_NAME,
        address: "Orbital demo setting — no postal address",
        city: "Lanternwake Orbit",
        state: "EX",
        zip: "00000",
        country: "US",
        website: "https://lanternwake.example.invalid",
        parkingInfo:
          "No parking. Visiting vehicles only. Coordinate berthing with Mission Control.",
        accessibilityInfo:
          "Handrails throughout. Hatch lip thresholds vary by module. Accessible paths depend on current configuration.",
        wifiNetwork: "Lanternwake-Guest",
        wifiPassword: "demo-only-not-real",
        emergencyContact: "Mission Control (demo)",
      },
      select: { id: true, name: true },
    });
    console.log(`   created fictional venue: ${venue.name} (${venue.id})`);
  }

  // Resolve-or-create each room by name within this venue (never delete rooms).
  for (const room of ROOMS) {
    const existing = await prisma.room.findFirst({
      where: { venueId: venue.id, name: room.name },
      select: { id: true },
    });
    if (existing) {
      await prisma.room.update({
        where: { id: existing.id },
        data: {
          capacity: room.capacity,
          softCapacity: room.softCapacity ?? null,
          roomType: room.roomType,
          notes: room.notes ?? null,
          floor: room.floor ?? null,
          isActive: true,
          accessibleEntrance: true,
        },
      });
      console.log(`   room upsert: ${room.name} (updated)`);
    } else {
      await prisma.room.create({
        data: {
          venueId: venue.id,
          name: room.name,
          capacity: room.capacity,
          softCapacity: room.softCapacity ?? null,
          roomType: room.roomType,
          notes: room.notes ?? null,
          floor: room.floor ?? null,
          isActive: true,
          accessibleEntrance: true,
        },
      });
      console.log(`   room upsert: ${room.name} (created)`);
    }
  }

  return venue;
}

// ─── Clear children (event-scoped only) ────────────────────

/**
 * Deletes only rows belonging to the given event id. Never unscoped
 * deleteMany. Global Sponsor / Venue rows are intentionally kept.
 */
async function clearEventChildren(
  prisma: PrismaClient,
  eventId: string
): Promise<void> {
  console.log("🧹 Clearing existing rows for this event only…");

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

  const delEventReviews = await prisma.eventReview.deleteMany({
    where: { eventId },
  });
  console.log(`   eventReview: ${delEventReviews.count}`);

  const delEventMembers = await prisma.eventMember.deleteMany({
    where: { eventId },
  });
  console.log(`   eventMember: ${delEventMembers.count}`);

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
    const delReviews = await prisma.sessionReview.deleteMany({
      where: { sessionId: { in: sessionIds } },
    });
    console.log(`   sessionReview: ${delReviews.count}`);

    await prisma.cfpSubmission.updateMany({
      where: { eventId, sessionId: { in: sessionIds } },
      data: { sessionId: null },
    });
  } else {
    console.log("   sessionReview: 0");
  }

  const delComms = await prisma.speakerComm.deleteMany({ where: { eventId } });
  console.log(`   speakerComm: ${delComms.count}`);

  const delCfps = await prisma.cfpSubmission.deleteMany({ where: { eventId } });
  console.log(`   cfpSubmission (+scores cascade): ${delCfps.count}`);

  const delSessions = await prisma.session.deleteMany({ where: { eventId } });
  console.log(`   session (+speakers cascade): ${delSessions.count}`);

  const delTracks = await prisma.track.deleteMany({ where: { eventId } });
  console.log(`   track: ${delTracks.count}`);

  const delExpenseCats = await prisma.expenseCategory.deleteMany({
    where: { eventId },
  });
  console.log(`   expenseCategory (+items cascade): ${delExpenseCats.count}`);

  const delComp = await prisma.sponsorCompTicket.deleteMany({
    where: { eventId },
  });
  console.log(`   sponsorCompTicket: ${delComp.count}`);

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

    const delEventSponsors = await prisma.eventSponsor.deleteMany({
      where: { eventId },
    });
    console.log(`   eventSponsor: ${delEventSponsors.count}`);
  } else {
    console.log("   eventSponsor: 0");
  }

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

  const delOffsites = await prisma.offsiteEvent.deleteMany({
    where: { eventId },
  });
  console.log(`   offsiteEvent: ${delOffsites.count}`);
  // NOTE: global Sponsor and Venue rows are intentionally NOT deleted.
}

// ─── Main ──────────────────────────────────────────────────

export async function seedOrbitalSummitDatabase() {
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
    // ── HARD SAFETY: only ever operate on slug orbital-summit-2026 ──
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
      },
    });

    if (event && event.slug !== EVENT_SLUG) {
      throw new Error(
        `HARD SAFETY: resolved event slug is '${event.slug}', expected '${EVENT_SLUG}'. Aborting.`
      );
    }

    console.log("🏟️  Resolving venue…");
    const venue = await resolveVenue(prisma);

    const seedBatch = makeSeedBatch("seed-orbital-summit-2026");
    const eventData = {
      name: EVENT_NAME,
      description: EVENT_DESCRIPTION,
      startDate: utc(DAY1, "08:00"),
      endDate: utc(DAY2, "18:00"),
      venueId: venue.id,
      status: "COMPLETED" as const,
      eventType: "CONFERENCE" as const,
      eventFormat: "IN_PERSON" as const,
      scheduleStatus: "PUBLISHED" as const,
      schedulePublishedAt: new Date("2026-03-01T00:00:00.000Z"),
      timezone: "UTC",
      demoMode: true,
      totalCapacity: SOLD_OUT_CAPACITY,
      hashtag: "#OrbitalSummit",
      logoUrl: "/events/orbital-summit-2026/logo.svg",
      themePrimaryColor: "#307FE2",
      themeAccentColor: "#EF8B39",
      themeDarkBg: "#0B1220",
      agentName: "Aiden",
      agentContext: AGENT_CONTEXT,
      agentGreeting:
        "Orbital Summit 2026 is a completed archive event. Ask about tracks, speakers, or the recap.",
      ticketSaleOpen: false,
      scholarshipOpen: false,
      cfpOpen: false,
      supportEmail: "sponsors@orbital-summit.example.invalid",
      codeOfConduct: `Orbital Summit Code of Conduct\n\nWe are committed to a harassment-free conference for everyone. Be excellent to each other. Report concerns to sponsors@orbital-summit.example.invalid. Sample past-event policy content.`,
      privacyPolicy: `Orbital Summit Privacy Policy\n\nWe collected registration data only to operate the event. Contact sponsors@orbital-summit.example.invalid for data requests. Sample past-event policy content.`,
      termsOfService: `Orbital Summit Terms of Service\n\nTickets and sponsorships were subject to these demo terms. Not a real commercial offer.`,
      refundPolicy: `Orbital Summit Refund Policy\n\nPast event — registration is closed. Refund windows closed with the event.`,
    };

    if (!event) {
      console.log(
        `\n✨ Creating event slug='${EVENT_SLUG}' (past COMPLETED archive event)…`
      );
      event = await prisma.event.create({
        data: {
          seedBatch,
          slug: EVENT_SLUG,
          ...eventData,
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
        data: { seedBatch, ...eventData },
      });
      console.log("✏️  Updated event scalars (slug preserved).");
    }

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
      `   "${EVENT_NAME}" (${utc(DAY1, "08:00").toISOString()} → ${utc(DAY2, "18:00").toISOString()})\n`
    );

    // Rooms from the event venue
    const rooms = await prisma.room.findMany({
      where: { venueId: venue.id, isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, roomType: true, capacity: true },
    });
    const roomByName = new Map(rooms.map((r) => [r.name, r]));

    // ═══════════════════════════════════════════════════════
    // INSERT — tracks
    // ═══════════════════════════════════════════════════════
    console.log("🛰️  Creating tracks…");
    const trackByName = new Map<string, string>();
    const trackRoomHints = [
      "Starwell Observation Dome",
      "Morrow Junction",
      "Tangle Junction",
      "Cloudspindle Cargo Bay",
      "Lumenweave Lab",
      "Farstep Airlock",
    ];
    for (let i = 0; i < TRACKS.length; i++) {
      const t = TRACKS[i]!;
      const hint = trackRoomHints[i];
      const roomId = (hint && roomByName.get(hint)?.id) ?? rooms[0]?.id ?? null;
      const created = await prisma.track.create({
        data: {
          eventId,
          name: t.name,
          description: t.description,
          color: t.color,
          roomId,
          seedBatch,
        },
      });
      trackByName.set(t.name, created.id);
      console.log(`   + ${t.name} (${t.color})`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — sessions + SessionSpeakers
    // ═══════════════════════════════════════════════════════
    console.log("\n Speakers & sessions…");
    for (const [key, speaker] of Object.entries(SPEAKERS)) {
      assertSeedSpeakerCompanyAllowed(speaker.company, {
        label: `SPEAKERS.${key}`,
        bio: speaker.bio,
      });
    }
    let sessionCount = 0;
    let speakerRowCount = 0;
    const allSessionIds: string[] = [];
    const speakerKeysUsed = new Set<string>();

    for (const blueprint of SESSIONS) {
      const trackId = trackByName.get(blueprint.track);
      if (!trackId) {
        throw new Error(`Internal: unknown track '${blueprint.track}'`);
      }

      const primary = SPEAKERS[blueprint.speakerKey];
      speakerKeysUsed.add(blueprint.speakerKey);
      const room = roomByName.get(blueprint.roomName);
      if (!room) {
        throw new Error(
          `Internal: unknown room '${blueprint.roomName}' — ensure venue rooms were seeded`
        );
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
          roomId: room.id,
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
          startTime: utc(blueprint.day, blueprint.start),
          endTime: utc(blueprint.day, blueprint.end),
          sessionType: blueprint.sessionType,
          tags: blueprint.tags ?? [],
          isPublished: true,
          capacityOverride: room.capacity,
          recapSummary: blueprint.recapSummary ?? null,
          recapPublished: Boolean(blueprint.recapSummary),
        },
      });
      sessionCount += 1;
      allSessionIds.push(session.id);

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
          speakerKeysUsed.add(key);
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
    console.log(`   unique speaker keys used: ${speakerKeysUsed.size}`);

    // Ensure any speaker not yet primary on a session still appears on the
    // grid via a published SessionSpeaker (Jonas may only be a co-speaker).
    for (const key of Object.keys(SPEAKERS) as Array<keyof typeof SPEAKERS>) {
      if (speakerKeysUsed.has(key)) continue;
      // Attach unused speakers as co-speakers on the opening keynote.
      const anchorId = allSessionIds[0];
      if (!anchorId) break;
      const sp = SPEAKERS[key];
      assertSeedSpeakerCompanyAllowed(sp.company, {
        label: `orphan speaker ${sp.name}`,
        bio: sp.bio,
      });
      await prisma.sessionSpeaker.create({
        data: {
          seedBatch,
          sessionId: anchorId,
          name: sp.name,
          title: sp.title,
          company: sp.company,
          bio: sp.bio,
          imageUrl: speakerPhotoUrl(sp.name),
          linkedinUrl: sp.linkedinUrl ?? null,
          displayOrder: 50,
        },
      });
      speakerRowCount += 1;
      speakerKeysUsed.add(key);
      console.log(`   + orphan speaker attached: ${sp.name}`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — session reviews (for recap highlights)
    // ═══════════════════════════════════════════════════════
    console.log("\n⭐ Session reviews…");
    let reviewCount = 0;
    const reviewTarget = Math.min(allSessionIds.length, 8);
    for (let i = 0; i < reviewTarget; i++) {
      const sessionId = allSessionIds[i]!;
      const n = 2 + (i % 2);
      for (let r = 0; r < n; r++) {
        await prisma.sessionReview.create({
          data: {
            sessionId,
            rating: 4 + ((i + r) % 2),
            comment: REVIEW_COMMENTS[(i + r) % REVIEW_COMMENTS.length]!,
            attendeeName: REVIEW_ATTENDEES[(i + r) % REVIEW_ATTENDEES.length]!,
            status: "APPROVED",
            source: "WEB",
            isHighlighted: r === 0 && i % 3 === 0,
          },
        });
        reviewCount += 1;
      }
    }
    console.log(`   session reviews: ${reviewCount}`);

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
          createdAt: new Date(`2026-03-${String(14 + (eventReviewCount % 14)).padStart(2, "0")}T12:00:00Z`),
        },
      });
      eventReviewCount += 1;
    }
    const ratingSpread = EVENT_REVIEWS.reduce<Record<number, number>>((acc, r) => {
      acc[r.rating] = (acc[r.rating] ?? 0) + 1;
      return acc;
    }, {});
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
    // INSERT — ticket types (sold-out story)
    // ═══════════════════════════════════════════════════════
    console.log("\n🎫 Ticket types…");
    let soldTotal = 0;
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
          isScholarship: t.name.toLowerCase().includes("scholarship"),
          saleStartsAt: t.saleStartsAt,
          saleEndsAt: t.saleEndsAt,
        },
      });
      ticketByName.set(t.name, { id: created.id, price: t.price });
      soldTotal += t.sold;
      console.log(
        `   + ${t.name} @ ${t.price}¢ (sold ${t.sold}/${t.quantity})`
      );
    }
    console.log(`   ticket sold total: ${soldTotal} (target ${SOLD_OUT_CAPACITY})`);

    // ═══════════════════════════════════════════════════════
    // INSERT — registrations (check-in volume for a COMPLETED event)
    // ═══════════════════════════════════════════════════════
    console.log("\n🧍 Registrations (check-in sample)…");
    let checkedInCount = 0;
    for (let i = 0; i < ORBITAL_REGISTRATIONS.length; i++) {
      const r = ORBITAL_REGISTRATIONS[i]!;
      const ticket = ticketByName.get(r.ticketName);
      if (!ticket) {
        throw new Error(`Unknown ticket type '${r.ticketName}'`);
      }
      await prisma.registration.create({
        data: {
          eventId,
          ticketTypeId: ticket.id,
          clerkUserId: `user_orbital_summit_${String(i + 1).padStart(3, "0")}`,
          firstName: r.firstName,
          lastName: r.lastName,
          email: r.email,
          organization: r.organization,
          jobTitle: r.jobTitle,
          avatarUrl: speakerPhotoUrl(`${r.firstName} ${r.lastName}`),
          status: r.status,
          paidAmountCents: r.paidAmountCents,
          checkInAt: r.checkInAt,
        },
      });
      if (r.status === "CHECKED_IN") checkedInCount += 1;
      console.log(
        `   + [${r.status}] ${r.firstName} ${r.lastName} → ${r.ticketName}`
      );
    }
    console.log(
      `   registrations: ${ORBITAL_REGISTRATIONS.length} (checked in: ${checkedInCount})`
    );

    // ═══════════════════════════════════════════════════════
    // INSERT — sponsor tiers + EventSponsors
    // ═══════════════════════════════════════════════════════
    console.log("\n🚀 Sponsor tiers & companies…");
    const tierByName = new Map<string, string>();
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
          notes: "Orbital Summit 2026 sample seed — fictional sponsor.",
          seedBatch,
        },
      });
      console.log(`   + ${s.companyName} → ${s.tierName}`);
    }

    await seedOrbitalSummitSponsorsInbox(prisma, eventId, EVENT_SLUG);

    // ═══════════════════════════════════════════════════════
    // INSERT — offsite events (published social / venue extras)
    // ═══════════════════════════════════════════════════════
    // This fictional event has no terrestrial map or postal address.
    console.log("\n🛸 Offsite events…");
    let offsiteCount = 0;
    for (const o of OFFSITE_EVENTS) {
      await prisma.offsiteEvent.create({
        data: {
          eventId,
          title: o.title,
          description: o.description,
          locationName: o.locationName,
          startTime: utc(o.day, o.start),
          endTime: utc(o.day, o.end),
          isPublished: o.isPublished,
          // mapsUrl: leave null — unmappable fictional LEO venue
        },
      });
      offsiteCount += 1;
      console.log(
        `   + ${o.title} @ ${o.locationName} (${o.day} ${o.start}–${o.end} UTC)`
      );
    }
    console.log(`   offsite events: ${offsiteCount}`);

    // ═══════════════════════════════════════════════════════
    // Summary
    // ═══════════════════════════════════════════════════════
    const sessionTypeCounts = await prisma.session.groupBy({
      by: ["sessionType"],
      where: { eventId },
      _count: { _all: true },
    });

    console.log("\n════════════════════════════════════════");
    console.log("✨ Orbital Summit 2026 seed complete (event-scoped)");
    console.log(`   event: ${EVENT_SLUG} (${eventId})`);
    console.log(`   status: COMPLETED | demoMode: true | capacity: ${SOLD_OUT_CAPACITY}`);
    console.log(`   venue: ${VENUE_NAME} (${venue.id})`);
    console.log(`   rooms: ${ROOMS.length}`);
    console.log(`   tracks: ${TRACKS.length}`);
    console.log(`   sessions: ${sessionCount}`);
    console.log(`   session types: ${JSON.stringify(sessionTypeCounts)}`);
    console.log(`   unique speakers: ${speakerKeysUsed.size}`);
    console.log(`   ticket sold total: ${soldTotal}`);
    console.log(`   registrations: ${ORBITAL_REGISTRATIONS.length}`);
    console.log(`   checked in: ${checkedInCount}`);
    console.log(`   sponsors: ${SPONSORS.length}`);
    console.log(`   session reviews: ${reviewCount}`);
    console.log(`   event reviews: ${EVENT_REVIEWS.length}`);
    console.log(`   event members: ${EVENT_MEMBERS.length}`);
    console.log(`   offsite events: ${offsiteCount}`);
    console.log("════════════════════════════════════════\n");
  } finally {
    await prisma.$disconnect();
  }
}

if (isMainModule(import.meta.url)) seedOrbitalSummitDatabase().catch((err: unknown) => {
  console.error("\n💥 Seed failed:", err);
  process.exit(1);
});
