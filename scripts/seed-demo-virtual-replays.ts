/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Demo past virtual event with real session replays (issue #915).
 *
 * Why a sibling script (not an extension of seed-demo.ts):
 * - seed-demo.ts owns the single future-dated role/ticket fixture
 *   (`conferenceos-demo`) for non-admin role coverage. Mixing a COMPLETED
 *   virtual archive into that seeder would blur two different demo jobs.
 * - This seeder is intentionally small and focused: one past VIRTUAL event,
 *   3 published sessions with real public YouTube recording URLs + matching
 *   VirtualSession rows so recap + virtual-session surfaces both work.
 * - Idempotent, event-scoped deletes only, @example.com emails, same prod
 *   host guard as seed-demo.ts (SEED_FORCE=1 override).
 *
 * Do NOT confuse with AI Space Jam (ai-space-jam) — this is clearly named
 * ConferenceOS Demo Virtual Replays.
 *
 * Usage:
 *   DATABASE_URL="..." npx tsx scripts/seed-demo-virtual-replays.ts
 */

import type { PrismaClient } from "@prisma/client";
import { createPrismaClient } from "@/lib/prisma-factory";
import {
  DISPOSABLE_STAMP_HINT,
  overriddenByDisposableStamp,
  type DisposableStampClient,
} from "@/lib/disposable-database-stamp";
import { makeSeedBatch } from "./seed-batch";
import { DEFAULT_PROTECTED_DATABASE_HOSTS } from "../src/lib/protected-database-hosts";
import { isProductionDatabaseHost } from "./database-env-guard.mjs";
import { assertSeedSpeakerCompanyAllowed } from "../src/lib/seed-fixture-guards";
import { isMainModule } from "./lib/is-main.mjs";

// ─── Prod host guard (B-5 — same pattern as scripts/seed-demo.ts) ─────

export const PRODUCTION_HOST_MARKER: string =
  DEFAULT_PROTECTED_DATABASE_HOSTS()[0];

/**
 * True when DATABASE_URL is not proven disposable and SEED_FORCE is not
 * exactly "1". Uses the same strict, driver-accurate guard as
 * scripts/seed-demo.ts (#45): unknown, ambiguous, or unparseable hosts are
 * refused, not just the protected list. Previously this matched only the
 * protected list on the URL authority, so any unlisted host (and any URL
 * `new URL()` could not parse) was allowed.
 */
export function isForbiddenProductionHost(
  databaseUrl: string | undefined,
  seedForce: string | undefined
): boolean {
  return isProductionDatabaseHost(databaseUrl) && seedForce !== "1";
}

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

/**
 * The guard main() runs (#45): the strict host guard, except that a
 * database stamped disposable through this same connection target may be
 * seeded. A stamp never unlocks a known production host.
 */
export async function assertSeedTargetAllowed(
  client: DisposableStampClient | (() => DisposableStampClient),
  databaseUrl: string | undefined = process.env.DATABASE_URL,
  seedForce: string | undefined = process.env.SEED_FORCE,
  exitFn: (code: number) => void = (code) => process.exit(code)
): Promise<void> {
  if (!isForbiddenProductionHost(databaseUrl, seedForce)) return;
  if (await overriddenByDisposableStamp(databaseUrl, client, console.log)) return;
  assertNotProductionDatabase(databaseUrl, seedForce, exitFn);
}

// ─── Constants / fixture catalog (exported for unit tests) ─────

export const DEMO_VIRTUAL_REPLAYS_SLUG =
  "conferenceos-demo-virtual-replays" as const;
export const DEMO_VIRTUAL_REPLAYS_NAME =
  "ConferenceOS Demo Virtual Replays (Past)";
export const DEMO_EMAIL_DOMAIN = "example.com" as const;

/**
 * Real public YouTube recordings (hard rule #397: no placeholder hosts).
 * Educational CC/public talks that stay reliably available for demo embeds.
 */
export const DEMO_RECORDING_URLS = [
  "https://www.youtube.com/watch?v=aircAruvnKk", // 3Blue1Brown — neural networks
  "https://www.youtube.com/watch?v=IHZwWFHWa-w", // 3Blue1Brown — gradient descent
  "https://www.youtube.com/watch?v=Ilg3gGewQ5U", // 3Blue1Brown — backprop
] as const;

export type DemoVirtualSessionFixture = {
  slug: string;
  title: string;
  description: string;
  speakerName: string;
  speakerTitle: string;
  speakerCompany: string;
  sessionType: "KEYNOTE" | "TALK" | "PANEL";
  dayOffsetHours: number;
  durationMinutes: number;
  recordingUrl: string;
  youtubeVideoId: string;
};

export const DEMO_VIRTUAL_SESSIONS: DemoVirtualSessionFixture[] = [
  {
    slug: "conferenceos-demo-virtual-replays-keynote",
    title: "Opening Keynote: Running Virtual Events That People Actually Watch",
    description:
      "Demo keynote for ConferenceOS virtual-replay seeding. Fictional talk; real public recording URL for end-to-end embed testing.",
    speakerName: "Morgan Replay",
    speakerTitle: "Head of Virtual Programs",
    speakerCompany: "Demo Stream Labs",
    sessionType: "KEYNOTE",
    dayOffsetHours: 9,
    durationMinutes: 45,
    recordingUrl: DEMO_RECORDING_URLS[0],
    youtubeVideoId: "aircAruvnKk",
  },
  {
    slug: "conferenceos-demo-virtual-replays-ops",
    title: "Ops Panel: Replays, Attendance, and the Day-After Recap",
    description:
      "Demo panel on post-event recap surfaces. Fictional speakers; real public YouTube URL for the recording host.",
    speakerName: "Alex Archive",
    speakerTitle: "Event Ops Lead",
    speakerCompany: "Replay Collective",
    sessionType: "PANEL",
    dayOffsetHours: 11,
    durationMinutes: 50,
    recordingUrl: DEMO_RECORDING_URLS[1],
    youtubeVideoId: "IHZwWFHWa-w",
  },
  {
    slug: "conferenceos-demo-virtual-replays-deep-dive",
    title: "Deep Dive: Designing a Replay-First Agenda",
    description:
      "Demo deep-dive session with a published recording. Used to exercise the events-directory Watch replays badge and /recap embeds.",
    speakerName: "Sam Session",
    speakerTitle: "Program Architect",
    speakerCompany: "ConferenceOS Demo Studio",
    sessionType: "TALK",
    dayOffsetHours: 14,
    durationMinutes: 40,
    recordingUrl: DEMO_RECORDING_URLS[2],
    youtubeVideoId: "Ilg3gGewQ5U",
  },
];

/** Past event window: completed virtual day in 2025 (America/New_York, EST). */
const EVENT_DAY = "2025-11-12";

function et(day: string, hhmm: string): Date {
  return new Date(`${day}T${hhmm}:00-05:00`);
}

function hoursToHhmm(hours: number): string {
  const h = Math.floor(hours);
  const m = Math.round((hours - h) * 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

// ─── Clear children (event-scoped only) ────────────────────

export async function clearDemoVirtualReplaysChildren(
  prisma: PrismaClient,
  eventId: string
): Promise<void> {
  console.log(
    `🧹 Clearing existing rows for ${DEMO_VIRTUAL_REPLAYS_SLUG} only…`
  );

  const sessionIds = (
    await prisma.session.findMany({
      where: { eventId },
      select: { id: true },
    })
  ).map((s) => s.id);

  if (sessionIds.length > 0) {
    const virtualIds = (
      await prisma.virtualSession.findMany({
        where: { sessionId: { in: sessionIds } },
        select: { id: true },
      })
    ).map((v) => v.id);

    if (virtualIds.length > 0) {
      const delVr = await prisma.virtualRegistration.deleteMany({
        where: { virtualSessionId: { in: virtualIds } },
      });
      console.log(`   virtualRegistration: ${delVr.count}`);
      const delVs = await prisma.virtualSession.deleteMany({
        where: { id: { in: virtualIds } },
      });
      console.log(`   virtualSession: ${delVs.count}`);
    }

    await prisma.sessionSpeaker.deleteMany({
      where: { sessionId: { in: sessionIds } },
    });
    await prisma.sessionReview.deleteMany({
      where: { sessionId: { in: sessionIds } },
    });
  }

  const delSessions = await prisma.session.deleteMany({ where: { eventId } });
  console.log(`   session: ${delSessions.count}`);
  await prisma.track.deleteMany({ where: { eventId } });
  await prisma.ticketType.deleteMany({ where: { eventId } });
  await prisma.registration.deleteMany({ where: { eventId } });
}

// ─── Seed body ─────────────────────────────────────────────

export async function seedDemoVirtualReplays(prisma: PrismaClient): Promise<{
  eventId: string;
  slug: string;
  sessionCount: number;
}> {
  let event = await prisma.event.findUnique({
    where: { slug: DEMO_VIRTUAL_REPLAYS_SLUG },
    select: { id: true, slug: true },
  });

  if (event && event.slug !== DEMO_VIRTUAL_REPLAYS_SLUG) {
    throw new Error(
      `HARD SAFETY: resolved event slug is '${event.slug}', expected '${DEMO_VIRTUAL_REPLAYS_SLUG}'. Aborting.`
    );
  }

  const seedBatch = makeSeedBatch("seed-demo-virtual-replays");
  const eventData = {
    name: DEMO_VIRTUAL_REPLAYS_NAME,
    description:
      "ConferenceOS Demo Virtual Replays — a fictional COMPLETED past virtual event with real public YouTube recordings on every session. Demo seed for issue #915 (directory badge + recap embeds). Not AI Space Jam.",
    startDate: et(EVENT_DAY, "09:00"),
    endDate: et(EVENT_DAY, "17:00"),
    venueId: null as string | null,
    status: "COMPLETED" as const,
    eventType: "VIRTUAL" as const,
    eventFormat: "VIRTUAL" as const,
    scheduleStatus: "PUBLISHED" as const,
    schedulePublishedAt: new Date("2025-10-01T00:00:00.000Z"),
    timezone: "America/New_York",
    demoMode: true,
    visibility: "PUBLIC" as const,
    hashtag: "#ConferenceOSDemoReplays",
    themePrimaryColor: "#307FE2",
    themeAccentColor: "#EF8B39",
    themeDarkBg: "#0B1220",
    agentName: "Aiden",
    agentContext:
      "ConferenceOS Demo Virtual Replays (slug conferenceos-demo-virtual-replays) is a fictional past virtual event used only to exercise session replay surfaces. All people and orgs are demo fiction; recording URLs are real public YouTube videos.",
    agentGreeting:
      "This is a demo past virtual event. Open the recap to watch session replays.",
    ticketSaleOpen: false,
    scholarshipOpen: false,
    cfpOpen: false,
    supportEmail: `support@${DEMO_EMAIL_DOMAIN}`,
  };

  if (!event) {
    console.log(
      `\n✨ Creating event slug='${DEMO_VIRTUAL_REPLAYS_SLUG}' (past VIRTUAL demo with replays)…`
    );
    event = await prisma.event.create({
      data: {
        seedBatch,
        slug: DEMO_VIRTUAL_REPLAYS_SLUG,
        ...eventData,
      },
      select: { id: true, slug: true },
    });
    console.log(`   created event id=${event.id}`);
  } else {
    console.log(
      `\n✅ Found existing event id=${event.id} slug=${event.slug} — clearing children and repopulating`
    );
    await clearDemoVirtualReplaysChildren(prisma, event.id);
    await prisma.event.update({
      where: { id: event.id },
      data: { seedBatch, ...eventData },
    });
  }

  if (event.slug !== DEMO_VIRTUAL_REPLAYS_SLUG) {
    throw new Error(
      `HARD SAFETY: event slug mismatch ('${event.slug}' !== '${DEMO_VIRTUAL_REPLAYS_SLUG}'). Aborting.`
    );
  }

  const eventId = event.id;

  console.log("\n📚 Track + virtual sessions with real recording URLs…");
  const track = await prisma.track.create({
    data: {
      eventId,
      name: "Main Stage (Virtual)",
      description: "Single virtual track for the ConferenceOS replay demo.",
      color: "#307FE2",
      seedBatch,
    },
  });

  let sessionCount = 0;
  for (const fixture of DEMO_VIRTUAL_SESSIONS) {
    const startHhmm = hoursToHhmm(fixture.dayOffsetHours);
    const endMinutes =
      fixture.dayOffsetHours * 60 + fixture.durationMinutes;
    const endH = Math.floor(endMinutes / 60);
    const endM = endMinutes % 60;
    const endHhmm = `${String(endH).padStart(2, "0")}:${String(endM).padStart(2, "0")}`;

    assertSeedSpeakerCompanyAllowed(fixture.speakerCompany, {
      label: fixture.title,
      bio: `Demo speaker bio for ${fixture.speakerName} — fictional ConferenceOS seed content.`,
    });
    const session = await prisma.session.create({
      data: {
        seedBatch,
        eventId,
        trackId: track.id,
        title: fixture.title,
        slug: fixture.slug,
        description: fixture.description,
        speakerName: fixture.speakerName,
        speakerTitle: fixture.speakerTitle,
        speakerCompany: fixture.speakerCompany,
        speakerBio: `Demo speaker bio for ${fixture.speakerName} — fictional ConferenceOS seed content.`,
        startTime: et(EVENT_DAY, startHhmm),
        endTime: et(EVENT_DAY, endHhmm),
        sessionType: fixture.sessionType,
        tags: ["demo", "virtual", "replay"],
        isPublished: true,
        recordingUrl: fixture.recordingUrl,
        recapSummary: `Demo recap: ${fixture.title} covered the replay story for organizers testing ConferenceOS. Recording is a real public YouTube video.`,
        recapPublished: true,
      },
    });

    await prisma.sessionSpeaker.create({
      data: {
        seedBatch,
        sessionId: session.id,
        name: fixture.speakerName,
        title: fixture.speakerTitle,
        company: fixture.speakerCompany,
        bio: `Demo speaker bio for ${fixture.speakerName} — fictional ConferenceOS seed content.`,
        displayOrder: 0,
      },
    });

    await prisma.virtualSession.create({
      data: {
        sessionId: session.id,
        provider: "YOUTUBE_LIVE",
        youtubeVideoId: fixture.youtubeVideoId,
        recordingUrl: fixture.recordingUrl,
        status: "ENDED",
        joinUrl: fixture.recordingUrl,
        attendeeCount: 120 + sessionCount * 40,
        peakConcurrent: 80 + sessionCount * 15,
        avgWatchTime: 18 * 60,
      },
    });

    sessionCount += 1;
    console.log(`   + ${fixture.title}`);
    console.log(`     recordingUrl: ${fixture.recordingUrl}`);
  }

  console.log("\n════════════════════════════════════════");
  console.log("✨ ConferenceOS demo virtual-replays seed complete");
  console.log(`   event: ${DEMO_VIRTUAL_REPLAYS_SLUG} (${eventId})`);
  console.log(`   sessions with recordings: ${sessionCount}`);
  console.log(`   recap: /events/${DEMO_VIRTUAL_REPLAYS_SLUG}/recap`);
  console.log("════════════════════════════════════════\n");

  return { eventId, slug: DEMO_VIRTUAL_REPLAYS_SLUG, sessionCount };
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
  await assertSeedTargetAllowed(prisma as unknown as DisposableStampClient);
  try {
    await seedDemoVirtualReplays(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

const isDirectRun = isMainModule(import.meta.url);

if (isDirectRun) {
  main().catch((err: unknown) => {
    console.error("\n💥 Demo virtual-replays seed failed:", err);
    process.exit(1);
  });
}
