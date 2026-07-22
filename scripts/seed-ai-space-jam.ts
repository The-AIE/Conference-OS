/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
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
 * HARD SAFETY
 * ───────────
 * - Only ever creates/populates the event with slug `ai-space-jam`.
 * - Every deleteMany / create for event children is filtered to THAT event id.
 * - Never touches all-things-ai-2026, all-things-ai-2027, or any other event.
 * - Never deletes global Sponsor or Venue rows used by other events.
 * - No unscoped deleteMany.
 *
 * Usage (operator-run only — agents must NOT execute this against a DB):
 *   DATABASE_URL="..." npx tsx scripts/seed-ai-space-jam.ts
 */

import {
  PrismaClient,
  type ScholarshipCategory,
  type SessionType,
} from "@prisma/client";

const EVENT_SLUG = "ai-space-jam" as const;
const EVENT_NAME = "AI Space Jam";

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

/** DiceBear bottts avatar — unique per speaker name (allowlisted in next.config). */
function speakerPhotoUrl(name: string): string {
  return `https://api.dicebear.com/9.x/bottts/png?seed=${encodeURIComponent(name)}`;
}

/** DiceBear shapes mark — unique per sponsor company name. */
function sponsorLogoUrl(companyName: string): string {
  return `https://api.dicebear.com/9.x/shapes/png?seed=${encodeURIComponent(companyName)}`;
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
    linkedinUrl: "https://linkedin.com/in/nebula-vex-demo",
  },
  quasar: {
    name: "Cmdr. Quasar Lune",
    title: "Mission Ops Director (ret.)",
    company: "Horizon Event Corps",
    bio: "Ran three mega-conferences with radios, spreadsheets, and grit. Now teaches agent swarms to do the boring half so humans keep the judgment calls.",
    xHandle: "@CmdrQuasarLune",
    linkedinUrl: "https://linkedin.com/in/quasar-lune-demo",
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
    linkedinUrl: "https://linkedin.com/in/solara-mink-demo",
  },
  zeno: {
    name: "Zeno Pulsar",
    title: "Founder & CEO",
    company: "Stellar Dynamics",
    bio: "Built an agent that booked 400 speakers from a messy CRM and a polite email voice. Still apologizes to the humans it looped.",
    xHandle: "@ZenoPulsar",
    linkedinUrl: "https://linkedin.com/in/zeno-pulsar-demo",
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
    linkedinUrl: "https://linkedin.com/in/orion-vale-demo",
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
    linkedinUrl: "https://linkedin.com/in/atlas-rinn-demo",
  },
  mira: {
    name: "Mira Quill",
    title: "Head of Scheduling Agents",
    company: "Nebula Compute",
    bio: "Zero-touch room assignment for people who still fight over 2 p.m. slots. Humans approve; agents do the sudoku.",
    linkedinUrl: "https://linkedin.com/in/mira-quill-demo",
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
    linkedinUrl: "https://linkedin.com/in/rio-celeste-demo",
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
    linkedinUrl: "https://linkedin.com/in/iris-kalu-demo",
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
};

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

  // ── Exactly 3 workshops ──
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

const TIERS: TierSeed[] = [
  {
    name: "Presenting",
    description:
      "Title-level association with AI Space Jam — keynote co-branding, top billing, priority expo placement.",
    price: 7_500_000, // $75,000
    maxSponsors: 1,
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
        name: "Opening keynote slot",
        description: "Opening or closing keynote on the main stage.",
        quantity: 1,
      },
      {
        name: "20x10 expo booth",
        description: "Priority placement on the expo floor.",
        quantity: 1,
      },
      {
        name: "Conference passes",
        description: "All-access passes for both days.",
        quantity: 12,
      },
      {
        name: "Dedicated email sends",
        description: "Dedicated mailings to the attendee / community list.",
        quantity: 3,
      },
    ],
  },
  {
    name: "Gold",
    description: "Premium visibility, keynote or featured talk, large booth package.",
    price: 4_000_000, // $40,000
    maxSponsors: 3,
    logoSize: "medium",
    boothIncluded: true,
    boothSizeOptions: ["20x10", "10x10"],
    ticketsIncluded: 6,
    emailMailings: 2,
    displayOrder: 1,
    benefits: [
      {
        name: "Featured talk",
        description: "Featured session slot on the agenda.",
        quantity: 1,
      },
      {
        name: "Expo booth",
        description: "20x10 or 10x10 booth based on availability.",
        quantity: 1,
      },
      {
        name: "Conference passes",
        description: "All-access passes for both days.",
        quantity: 6,
      },
      {
        name: "Dedicated email send",
        description: "Dedicated mailing to the community list.",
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
        name: "Sponsored breakout",
        description: "Sponsored talk or lightning slot on the agenda.",
        quantity: 1,
      },
      {
        name: "10x10 expo booth",
        description: "Standard expo booth.",
        quantity: 1,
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
        name: "Logo on community wall",
        description: "Logo listed on the community partners page and signage.",
      },
      {
        name: "Conference passes",
        description: "All-access passes for both days.",
        quantity: 2,
      },
      {
        name: "Newsletter mention",
        description: "Mention in a pre-event community newsletter.",
        quantity: 1,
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
  boothNumber?: string;
};

const SPONSORS: SponsorSeed[] = [
  {
    companyName: "Mars Colonization Project",
    website: "https://example.com/mars-colonization-project",
    description:
      "Fictional research collective exploring long-duration habitat ops — and how agent swarms keep the colony (and the conference) on schedule.",
    contactName: "Cmdr. Quasar Lune",
    contactEmail: "quasar@mars-colonization.demo",
    xHandle: "@MarsColonyDemo",
    tierName: "Presenting",
    paid: true,
    boothNumber: "P1",
  },
  {
    companyName: "Stellar Dynamics",
    website: "https://example.com/stellar-dynamics",
    description: "Autonomy stacks for events that prefer to run themselves.",
    contactName: "Zeno Pulsar",
    contactEmail: "zeno@stellar-dynamics.demo",
    xHandle: "@StellarDynamics",
    tierName: "Gold",
    paid: true,
    boothNumber: "G1",
  },
  {
    companyName: "Nebula Compute",
    website: "https://example.com/nebula-compute",
    description: "Scheduling agents and edge inference for venue-constrained Wi-Fi.",
    contactName: "Mira Quill",
    contactEmail: "mira@nebula-compute.demo",
    xHandle: "@NebulaCompute",
    tierName: "Gold",
    paid: true,
    boothNumber: "G2",
  },
  {
    companyName: "Apollo Ventures",
    website: "https://example.com/apollo-ventures",
    description: "Early-stage capital for unsexy event-ops AI infrastructure.",
    contactName: "Atlas Rinn",
    contactEmail: "atlas@apollo-ventures.demo",
    xHandle: "@ApolloVentures",
    tierName: "Gold",
    paid: true,
    boothNumber: "G3",
  },
  {
    companyName: "Cosmos Cloud",
    website: "https://example.com/cosmos-cloud",
    description: "Live-event data platforms that tolerate latency and drama.",
    contactName: "Juno Drift",
    contactEmail: "juno@cosmos-cloud.demo",
    tierName: "Silver",
    paid: true,
    boothNumber: "S1",
  },
  {
    companyName: "Orbital Freight Co",
    website: "https://example.com/orbital-freight",
    description: "Booth crates, badge stock, and logistics agents for expo floors.",
    contactName: "Orion Vale",
    contactEmail: "orion@orbital-freight.demo",
    xHandle: "@OrbitalFreight",
    tierName: "Silver",
    paid: true,
    boothNumber: "S2",
  },
  {
    companyName: "Aether Ops",
    website: "https://example.com/aether-ops",
    description: "Reliability tooling for operators who sleep occasionally.",
    contactName: "Rio Celeste",
    contactEmail: "rio@aether-ops.demo",
    tierName: "Silver",
    paid: false,
    boothNumber: "S3",
  },
  {
    companyName: "Andromeda Galaxy Chamber of Commerce",
    website: "https://example.com/andromeda-chamber",
    description:
      "Fictional chamber promoting interstellar small business — and community partners who believe agents should still say please.",
    contactName: "Dr. Nova Helix",
    contactEmail: "nova@andromeda-chamber.demo",
    tierName: "Community",
    paid: true,
  },
  {
    companyName: "Outer Commons Institute",
    website: "https://example.com/outer-commons",
    description: "Policy and ethics research for AI that runs live events.",
    contactName: "Dr. Nova Helix",
    contactEmail: "ethics@outer-commons.demo",
    tierName: "Community",
    paid: true,
  },
  {
    companyName: "Ringside Analytics",
    website: "https://example.com/ringside",
    description: "Event retrospectives that become decisions, not binders.",
    contactName: "Titan Brooks",
    contactEmail: "titan@ringside.demo",
    xHandle: "@RingsideAI",
    tierName: "Silver",
    paid: true,
    boothNumber: "S4",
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
        vendor: "Raleigh Convention Center",
        budgetedCents: 5_500_000,
        actualCents: 5_200_000,
        paid: true,
      },
      {
        description: "Meeting rooms (breakouts + workshop lab)",
        vendor: "Raleigh Convention Center",
        budgetedCents: 1_800_000,
        actualCents: 1_750_000,
        paid: true,
      },
      {
        description: "Internet / dedicated uplink",
        vendor: "RCC Network Services",
        budgetedCents: 450_000,
        actualCents: 480_000,
        paid: false,
      },
      {
        description: "Security & overnight lockup",
        vendor: "RCC Security",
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
  status?: "CONFIRMED" | "CHECKED_IN" | "PENDING";
  paidAmountCents?: number;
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
  },
];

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

const VOLUNTEER_NEEDS: Array<{
  title: string;
  description: string;
  slotsNeeded: number;
  location: string;
  day: typeof DAY1 | typeof DAY2;
  start: string;
  end: string;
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
  },
  {
    title: "Workshop Lab Runners",
    description: "Help facilitators with power, Wi-Fi, and lost-laptops recovery.",
    slotsNeeded: 6,
    location: "Workshop lab",
    day: DAY1,
    start: "14:45",
    end: "17:30",
  },
  {
    title: "Expo Floor Rovers",
    description: "Point attendees at booths, restrooms, and the good coffee.",
    slotsNeeded: 5,
    location: "Exhibit Hall",
    day: DAY2,
    start: "09:00",
    end: "13:00",
  },
];

// ─── Venue helpers ─────────────────────────────────────────

async function resolveVenue(prisma: PrismaClient): Promise<{
  id: string;
  name: string;
}> {
  const existing = await prisma.venue.findFirst({
    where: { name: "Raleigh Convention Center" },
    select: { id: true, name: true },
  });
  if (existing) {
    console.log(`   reusing venue: ${existing.name} (${existing.id})`);
    return existing;
  }

  const created = await prisma.venue.create({
    data: {
      name: "Orbital Assembly Hall",
      address: "1 Agent Concourse",
      city: "Raleigh",
      state: "NC",
      zip: "27601",
      country: "US",
      website: "https://example.com/orbital-assembly-hall",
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

// ─── Clear children (event-scoped only) ────────────────────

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
    await prisma.cfpSubmission.updateMany({
      where: { eventId, sessionId: { in: sessionIds } },
      data: { sessionId: null },
    });
  }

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
  // NOTE: global Sponsor and Venue rows are intentionally NOT deleted.
}

// ─── Main ──────────────────────────────────────────────────

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error(
      "🛑 DATABASE_URL is not set. Export it explicitly before running this seeder."
    );
    process.exit(1);
  }

  const prisma = new PrismaClient();

  try {
    // ── HARD SAFETY: only ever operate on slug ai-space-jam ──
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

    if (!event) {
      console.log(
        `\n✨ Creating event slug='${EVENT_SLUG}' (self-contained sample demo)…`
      );
      event = await prisma.event.create({
        data: {
          name: EVENT_NAME,
          slug: EVENT_SLUG,
          description:
            "AI Space Jam — a playful two-day sample conference where autonomous agents run check-in, scheduling, logistics, and concierge, while humans keep the judgment calls. Fictional, copyright-safe demo content for ConferenceOS; not a real speaker lineup.",
          startDate: et(DAY1, "08:00"),
          endDate: et(DAY2, "18:00"),
          venueId: venue.id,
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
          supportEmail: "demo@ai-space-jam.example",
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
        data: {
          name: EVENT_NAME,
          description:
            "AI Space Jam — a playful two-day sample conference where autonomous agents run check-in, scheduling, logistics, and concierge, while humans keep the judgment calls. Fictional, copyright-safe demo content for ConferenceOS; not a real speaker lineup.",
          startDate: et(DAY1, "08:00"),
          endDate: et(DAY2, "18:00"),
          venueId: venue.id,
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
          supportEmail: "demo@ai-space-jam.example",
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
        },
      });
      trackByName.set(t.name, created.id);
      console.log(`   + ${t.name} (${t.color})`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — sessions + SessionSpeakers (with DiceBear photos)
    // ═══════════════════════════════════════════════════════
    console.log("\n Speakers & sessions…");
    const workshopSessionIds: string[] = [];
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
      if (blueprint.sessionType === "KEYNOTE") {
        roomId = mainRoom?.id ?? null;
      } else if (blueprint.sessionType === "WORKSHOP") {
        roomId = workshopRoom?.id ?? null;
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

      const session = await prisma.session.create({
        data: {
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
      if (blueprint.sessionType === "WORKSHOP") {
        workshopSessionIds.push(session.id);
      }

      await prisma.sessionSpeaker.create({
        data: {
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
          await prisma.sessionSpeaker.create({
            data: {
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
    // INSERT — ticket types + discount codes
    // ═══════════════════════════════════════════════════════
    console.log("\n🎫 Ticket types…");
    const ticketByName = new Map<string, { id: string; price: number }>();
    for (const t of TICKET_TYPES) {
      const created = await prisma.ticketType.create({
        data: {
          eventId,
          name: t.name,
          description: t.description,
          price: t.price,
          quantity: t.quantity,
          sold: t.sold,
          isScholarship: t.isScholarship ?? false,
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
    console.log(`   discount codes: ${jamCode.code}, ${agentCode.code}`);

    // ═══════════════════════════════════════════════════════
    // INSERT — sponsor tiers, benefits, sponsors, eventSponsors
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

      // Reuse global Sponsor by company name when present; never delete globals
      let sponsor = await prisma.sponsor.findFirst({
        where: { companyName: s.companyName },
      });
      if (!sponsor) {
        sponsor = await prisma.sponsor.create({
          data: {
            companyName: s.companyName,
            website: s.website,
            description: s.description,
            contactName: s.contactName,
            contactEmail: s.contactEmail,
            xHandle: s.xHandle ?? null,
            logoUrl,
          },
        });
      } else if (!sponsor.logoUrl) {
        sponsor = await prisma.sponsor.update({
          where: { id: sponsor.id },
          data: { logoUrl },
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
          notes: "AI Space Jam sample seed — fictional sponsor for site review.",
        },
      });
      console.log(`   + ${s.companyName} → ${s.tierName}`);
    }

    // ═══════════════════════════════════════════════════════
    // INSERT — expenses
    // ═══════════════════════════════════════════════════════
    console.log("\n💸 Expense categories & items…");
    let expenseItemCount = 0;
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
        await prisma.expenseItem.create({
          data: {
            categoryId: category.id,
            description: item.description,
            vendor: item.vendor ?? null,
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

    // ═══════════════════════════════════════════════════════
    // INSERT — registrations
    // ═══════════════════════════════════════════════════════
    console.log("\n🧍 Registrations…");
    const createdRegistrationIds: string[] = [];
    for (let i = 0; i < REGISTRATIONS.length; i++) {
      const r = REGISTRATIONS[i]!;
      const ticket = ticketByName.get(r.ticketName);
      if (!ticket) {
        throw new Error(`Unknown ticket type '${r.ticketName}'`);
      }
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
          status: r.status ?? "CONFIRMED",
          paidAmountCents: r.paidAmountCents ?? ticket.price,
          checkInAt:
            r.status === "CHECKED_IN"
              ? new Date("2027-06-15T08:15:00-04:00")
              : null,
        },
      });
      createdRegistrationIds.push(reg.id);
      console.log(`   + ${r.firstName} ${r.lastName} (${r.ticketName})`);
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
    // INSERT — volunteer needs (+ a couple signups)
    // ═══════════════════════════════════════════════════════
    console.log("\n🙋 Volunteer needs…");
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
        },
      });
      if (i === 0) {
        await prisma.volunteerSignup.create({
          data: {
            needId: need.id,
            eventId,
            name: "Pip Nova",
            email: "pip.nova@demo.space",
            notes: "Happy to print badges for hours.",
            status: "CONFIRMED",
          },
        });
      }
      console.log(`   + ${v.title}`);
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

    console.log("\n════════════════════════════════════════");
    console.log("✨ AI Space Jam sample seed complete (event-scoped)");
    console.log(`   event: ${EVENT_SLUG} (${eventId})`);
    console.log(`   tracks: ${TRACKS.length}`);
    console.log(`   sessions: ${sessionCount} (workshops: ${workshopCount})`);
    console.log(`   sessions per trackId: ${JSON.stringify(trackCounts)}`);
    console.log(`   ticket types: ${TICKET_TYPES.length}`);
    console.log(`   sponsors: ${SPONSORS.length}`);
    console.log(`   expense categories: ${EXPENSES.length}`);
    console.log(`   registrations: ${REGISTRATIONS.length}`);
    console.log(`   scholarships: ${SCHOLARSHIPS.length}`);
    console.log("════════════════════════════════════════\n");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err: unknown) => {
  console.error("\n💥 Seed failed:", err);
  process.exit(1);
});
