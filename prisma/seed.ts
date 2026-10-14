/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import type { PrismaClient } from '@prisma/client';
import fs from 'fs';
import { parseTimeRange } from '../src/lib/parse-time-range';
import { isProductionDatabaseHost } from '../scripts/database-env-guard.mjs';
import {
  assertRealArchiveCompanyAllowed,
  assertRealArchiveTextAllowed,
  assertSeedSpeakerCompanyAllowed,
  assertSeedTicketTypeAllowed,
} from '../src/lib/seed-fixture-guards';
import path from 'path';
import { createPrismaClient } from "@/lib/prisma-factory";
import { makeSeedBatch } from '../scripts/seed-batch';

// ─── SEED GUARD (BACKLOG B-5, NEXT.md 1.3, #1481) ──────────────
// This script is destructive (see the deleteMany() calls in main() below —
// it wipes every table it touches). Refuse every production fingerprint
// via the shared hardened guard (pg-connection-string host precedence,
// fail-closed on unknown/malformed hosts, demo production included)
// unless the operator explicitly opts in with SEED_FORCE=1.

/**
 * True when DATABASE_URL points at a production host and SEED_FORCE is
 * not exactly `"1"`. Pure — no side effects; unit-tested.
 */
export function isForbiddenProductionHost(
  databaseUrl: string | undefined,
  seedForce: string | undefined
): boolean {
  return isProductionDatabaseHost(databaseUrl) && seedForce !== '1';
}

/**
 * Refuse to seed against a production Neon host. Injectable args for
 * unit tests; defaults read process.env / process.exit.
 */
export function assertNotProductionDatabase(
  databaseUrl: string | undefined = process.env.DATABASE_URL,
  seedForce: string | undefined = process.env.SEED_FORCE,
  exitFn: (code: number) => void = (code) => process.exit(code)
): void {
  if (isForbiddenProductionHost(databaseUrl, seedForce)) {
    let host = '';
    try {
      host = new URL(databaseUrl || '').hostname;
    } catch {
      host = '(unparseable)';
    }
    console.error(
      '\n🛑 Refusing to seed: DATABASE_URL points at the production Neon host ' +
        `(${host}).\n` +
        '   This script deletes all rows in every table it touches. Point\n' +
        '   DATABASE_URL at a dev/staging branch instead, or set SEED_FORCE=1\n' +
        '   to override (only ever do this deliberately, never as a habit).\n'
    );
    exitFn(1);
  }
}

/**
 * Minimal Prisma surface the extracted seeders write through. Tests pass a
 * recording mock; `main()` passes the real client.
 */
export type SeedBatchWriteClient = {
  venue: { create: (args: { data: object }) => Promise<{ id: string }> };
  room: { create: (args: { data: object }) => Promise<{ id: string }> };
  event: { create: (args: { data: object }) => Promise<{ id: string }> };
  track: { create: (args: { data: object }) => Promise<{ id: string }> };
  session: { create: (args: { data: object }) => Promise<{ id: string }> };
};

export type ArchiveSpeakerFixture = {
  slug: string;
  name: string;
  title: string;
  company: string;
  bio: string;
  image: string;
  linkedinUrl?: string;
  twitterUrl?: string;
  website?: string;
};

export type ArchiveSessionFixture = {
  slug: string;
  title: string;
  speakers: Array<{
    name: string;
    title: string;
    company: string;
    speakerSlug: string;
    imageUrl?: string;
    linkedinUrl?: string;
    bio?: string;
  }>;
  day: string;
  date: string;
  time: string;
  duration: string;
  track: string;
  room: string;
  type: string;
  description?: string;
  tags: string[];
  slideCount: number;
  slidesBaseUrl?: string;
  downloadUrl?: string;
  recordingUrl?: string;
};

/** Invented 2027 fixture event — stamped with the script batch id. */
export async function seedAllThingsAi2027Event(
  db: SeedBatchWriteClient,
  params: { seedBatch: string; venueId: string }
): Promise<{ id: string }> {
  return db.event.create({
    data: {
      seedBatch: params.seedBatch,
      name: 'All Things AI 2027',
      slug: 'all-things-ai-2027',
      description: 'The premier conference for AI practitioners, business leaders, and builders. Two days of keynotes, deep-dive sessions, hands-on workshops, and community.',
      // Match production configure script (Mar 23–24 2027, America/New_York).
      startDate: new Date('2027-03-23T12:00:00.000Z'),
      endDate: new Date('2027-03-24T22:00:00.000Z'),
      venueId: params.venueId,
      status: 'PUBLISHED',
      scheduleStatus: 'PUBLISHED',
      schedulePublishedAt: new Date('2026-07-19T00:00:00Z'),
      totalCapacity: 500,
      hashtag: '#AllThingsAI2027',
      websiteUrl: 'https://allthingsai.org',
      xHandle: '@AllThingsAI_',
      linkedinUrl: 'https://linkedin.com/company/allthingsai',
      cfpOpen: true,
      cfpCloseDate: new Date('2027-01-31T23:59:59-05:00'),
      scholarshipOpen: true,
      // Non-demo real event: never open a live ticket sale from fixtures (#1425).
      ticketSaleOpen: false,
      agentEnabled: true,
      agentName: 'Aiden',
      agentContext: 'All Things AI 2027 is held March 23-24 in Raleigh, NC at the Raleigh Convention Center (500 S Salisbury St, downtown Raleigh). It features keynotes, breakout sessions, hands-on workshops, and an expo hall. Meals (breakfast + lunch) are included. The event is organized by The AIE Network. Contact info@allthingsai.org for help.',
      eventFormat: 'IN_PERSON',
      codeOfConduct: 'We are dedicated to providing a harassment-free conference experience for everyone. We do not tolerate harassment of conference participants in any form.',
      refundPolicy: 'Full refund up to 30 days before the event. 50% refund 15-30 days before. No refunds within 14 days.',
      privacyPolicy: 'Your personal data is used solely for event management and communication. We do not sell your information.',
      espProvider: 'BEEHIIV',
      espEnabled: true,
      espListId: 'pub_allthingsai',
    },
  });
}

export type SeedAllThingsAi2027SessionIds = {
  seedBatch: string;
  eventId: string;
  trackEngId: string;
  trackBizId: string;
  trackWorkshopId: string;
  mainHallId: string;
  breakoutAId: string;
  breakoutBId: string;
  expoHallId: string;
  workshopLabId: string;
};

/** Invented 2027 sessions — stamped with the script batch id. */
export async function seedAllThingsAi2027Sessions(
  db: SeedBatchWriteClient,
  ids: SeedAllThingsAi2027SessionIds
): Promise<Array<{ id: string }>> {
  const { seedBatch, eventId } = ids;
  const day1 = '2027-03-23';
  const day2 = '2027-03-24';

  // Fictional companies only — never attribute fixture speakers to real orgs (#1425).
  const seedSpeakers2027 = [
    {
      title: 'The Future of AI Agents',
      description:
        'How autonomous AI agents are reshaping software, business, and society — and what builders need to know.',
      speakerName: 'Dr. Sarah Chen',
      speakerTitle: 'VP of Research',
      speakerCompany: 'Northstar Cognition Labs',
      speakerBio:
        'VP of Research at Northstar Cognition Labs. Previously led an independent agent-systems research group. Author of "Agentic AI" (fixture press, 2025).',
      sessionType: 'KEYNOTE' as const,
      trackId: ids.trackEngId,
      roomId: ids.mainHallId,
      startTime: new Date(`${day1}T09:00:00-04:00`),
      endTime: new Date(`${day1}T10:00:00-04:00`),
    },
    {
      title: 'Building Production RAG Systems',
      description:
        'Architecture patterns, chunking strategies, and retrieval optimization for enterprise RAG.',
      speakerName: 'Marcus Rivera',
      speakerTitle: 'Principal Engineer',
      speakerCompany: 'Vectorgrove Systems',
      speakerBio:
        'Principal Engineer at Vectorgrove Systems. Built RAG systems processing 10B+ queries/month.',
      sessionType: 'TALK' as const,
      trackId: ids.trackEngId,
      roomId: ids.mainHallId,
      startTime: new Date(`${day1}T10:30:00-04:00`),
      endTime: new Date(`${day1}T11:15:00-04:00`),
    },
    {
      title: 'Fine-tuning LLMs on Enterprise Data',
      description:
        'Practical approaches to fine-tuning: when, why, and how to adapt foundation models to your domain.',
      speakerName: 'Dr. Priya Patel',
      speakerTitle: 'Head of ML',
      speakerCompany: 'Lakebench Analytics',
      speakerBio:
        'Head of ML at Lakebench Analytics. Led development of an internal fine-tuning platform.',
      sessionType: 'TALK' as const,
      trackId: ids.trackEngId,
      roomId: ids.mainHallId,
      startTime: new Date(`${day1}T11:30:00-04:00`),
      endTime: new Date(`${day1}T12:15:00-04:00`),
    },
    {
      title: 'AI Strategy for the C-Suite',
      description:
        'Frameworks for building an AI strategy that aligns with business objectives and delivers measurable ROI.',
      speakerName: 'James Morrison',
      speakerTitle: 'Managing Director',
      speakerCompany: 'Meridian Strategy Group',
      speakerBio:
        'Managing Director at Meridian Strategy Group. Advises enterprise leaders on AI transformation.',
      sessionType: 'TALK' as const,
      trackId: ids.trackBizId,
      roomId: ids.breakoutAId,
      startTime: new Date(`${day1}T10:30:00-04:00`),
      endTime: new Date(`${day1}T11:15:00-04:00`),
    },
    {
      title: 'Measuring AI ROI',
      description:
        'Beyond hype: concrete metrics and measurement frameworks for proving AI value to stakeholders.',
      speakerName: 'Amanda Brooks',
      speakerTitle: 'CFO',
      speakerCompany: 'Labelcraft AI',
      speakerBio:
        'CFO at Labelcraft AI. Previously led analytics at a fictional SaaS fixture company.',
      sessionType: 'TALK' as const,
      trackId: ids.trackBizId,
      roomId: ids.breakoutAId,
      startTime: new Date(`${day1}T11:30:00-04:00`),
      endTime: new Date(`${day1}T12:15:00-04:00`),
    },
    {
      title: 'Hands-On: Building AI Agents with Tool Use',
      description:
        'Build a working AI agent from scratch using tool use and the agent loop pattern. Laptops required.',
      speakerName: 'Elena Vasquez',
      speakerTitle: 'Developer Advocate',
      speakerCompany: 'Northstar Cognition Labs',
      speakerBio:
        'Developer Advocate at Northstar Cognition Labs. Previously a senior engineer at a payments fixture company.',
      sessionType: 'WORKSHOP' as const,
      trackId: ids.trackWorkshopId,
      roomId: ids.workshopLabId,
      capacityOverride: 40,
      startTime: new Date(`${day1}T14:00:00-04:00`),
      endTime: new Date(`${day1}T16:00:00-04:00`),
    },
    {
      title: 'Responsible AI at Scale',
      description:
        'What it really takes to deploy AI responsibly in production — from safety testing to governance.',
      speakerName: 'James Park',
      speakerTitle: 'Chief AI Officer',
      speakerCompany: 'Cascade Compute',
      speakerBio:
        'Chief AI Officer at Cascade Compute. Leads responsible AI practices across cloud and productivity products.',
      sessionType: 'KEYNOTE' as const,
      trackId: ids.trackEngId,
      roomId: ids.mainHallId,
      startTime: new Date(`${day2}T09:00:00-04:00`),
      endTime: new Date(`${day2}T10:00:00-04:00`),
    },
    {
      title: 'Vector Databases Deep Dive',
      description:
        'Benchmarks, architecture decisions, and lessons learned running vector search at scale.',
      speakerName: 'Chris Wu',
      speakerTitle: 'Co-founder & CTO',
      speakerCompany: 'Embedtree Inc',
      speakerBio:
        'Co-founder & CTO of Embedtree Inc. Built vector infrastructure serving 50K+ deployments.',
      sessionType: 'TALK' as const,
      trackId: ids.trackEngId,
      roomId: ids.breakoutBId,
      startTime: new Date(`${day2}T10:30:00-04:00`),
      endTime: new Date(`${day2}T11:15:00-04:00`),
    },
    {
      title: 'AI-Powered Customer Experience',
      description:
        'Case studies from companies that transformed customer support, sales, and engagement with AI.',
      speakerName: 'Rachel Torres',
      speakerTitle: 'VP of CX',
      speakerCompany: 'Helpwave CX',
      speakerBio:
        'VP of CX at Helpwave CX. Led their AI-first customer service transformation.',
      sessionType: 'TALK' as const,
      trackId: ids.trackBizId,
      roomId: ids.breakoutAId,
      startTime: new Date(`${day2}T10:30:00-04:00`),
      endTime: new Date(`${day2}T11:15:00-04:00`),
    },
  ];

  for (const s of seedSpeakers2027) {
    assertSeedSpeakerCompanyAllowed(s.speakerCompany, {
      label: s.title,
      bio: s.speakerBio,
    });
  }

  return Promise.all([
    ...seedSpeakers2027.map((s) =>
      db.session.create({
        data: {
          seedBatch,
          eventId,
          trackId: s.trackId,
          roomId: s.roomId,
          title: s.title,
          description: s.description,
          speakerName: s.speakerName,
          speakerTitle: s.speakerTitle,
          speakerCompany: s.speakerCompany,
          speakerBio: s.speakerBio,
          sessionType: s.sessionType,
          isPublished: true,
          capacityOverride:
            'capacityOverride' in s ? s.capacityOverride : undefined,
          startTime: s.startTime,
          endTime: s.endTime,
        },
      })
    ),
    db.session.create({
      data: {
        seedBatch, eventId, roomId: ids.expoHallId,
        title: 'Lunch & Expo Hall',
        description: 'Catered lunch in the Expo Hall. Visit sponsor booths and demos.',
        sessionType: 'LUNCH', isPublished: true,
        startTime: new Date(`${day1}T12:15:00-04:00`),
        endTime: new Date(`${day1}T13:30:00-04:00`),
      },
    }),
    db.session.create({
      data: (() => {
        const panelCompany = 'Fixture Ventures Roundtable';
        assertSeedSpeakerCompanyAllowed(panelCompany, {
          label: 'The AI Startup Landscape',
          bio: 'Avery Quinn (Fixture Ventures), Jordan Hale (angel investor), Remy Okonkwo (founder). Moderated by a ConferenceOS fixture host.',
        });
        return {
          seedBatch,
          eventId, trackId: ids.trackBizId, roomId: ids.mainHallId,
          title: 'The AI Startup Landscape',
          description: 'VCs and founders discuss what\'s working, what\'s overhyped, and where the next wave is heading.',
          speakerName: 'Panel: Avery Quinn, Jordan Hale, Remy Okonkwo',
          speakerCompany: panelCompany,
          speakerBio: 'Avery Quinn (Fixture Ventures), Jordan Hale (angel investor), Remy Okonkwo (founder). Moderated by a ConferenceOS fixture host.',
          sessionType: 'PANEL' as const, isPublished: true,
          startTime: new Date(`${day2}T14:00:00-04:00`),
          endTime: new Date(`${day2}T15:00:00-04:00`),
        };
      })(),
    }),
    db.session.create({
      data: {
        seedBatch, eventId, roomId: ids.mainHallId,
        title: 'Lightning Talks',
        description: '10 speakers, 5 minutes each. The most exciting ideas in AI, rapid-fire.',
        sessionType: 'LIGHTNING', isPublished: true,
        startTime: new Date(`${day2}T15:30:00-04:00`),
        endTime: new Date(`${day2}T16:30:00-04:00`),
      },
    }),
  ]);
}

/**
 * Real All Things AI 2026 archive (speakers/sessions from seed-data/*-2026.json).
 * Not a fixture: leave seedBatch unmarked (null). Speakers live on Session
 * rows (`speakerName`); this path does not create SessionSpeaker rows.
 */
export async function seedAllThingsAi2026Archive(
  db: SeedBatchWriteClient,
  fixtures?: {
    speakers: ArchiveSpeakerFixture[];
    sessions: ArchiveSessionFixture[];
  }
): Promise<{
  archiveEvent: { id: string };
  speakerCount: number;
  archiveCount: number;
}> {
  const speakers2026 = (fixtures?.speakers ??
    JSON.parse(
      fs.readFileSync(path.join(__dirname, 'seed-data', 'speakers-2026.json'), 'utf8')
    )) as ArchiveSpeakerFixture[];
  const sessions2026 = (fixtures?.sessions ??
    JSON.parse(
      fs.readFileSync(path.join(__dirname, 'seed-data', 'sessions-2026.json'), 'utf8')
    )) as ArchiveSessionFixture[];

  const dcc = await db.venue.create({
    data: {
      name: 'Durham Convention Center',
      address: '301 W Morgan St',
      city: 'Durham',
      state: 'NC',
      zip: '27701',
      country: 'US',
      website: 'https://durhamconventioncenter.com',
      mapUrl: 'https://maps.google.com/?q=Durham+Convention+Center',
      parkingInfo: 'Morgan-Rigsbee and Durham Centre garages adjacent; metered street parking nearby.',
      accessibilityInfo: 'Fully wheelchair accessible. Elevators to all levels. ASL interpreters available on request.',
      emergencyContact: 'DCC Security: (919) 956-9404',
    },
  });

  const roomSpecs: Record<string, { capacity: number; roomType: 'MAIN_STAGE' | 'KEYNOTE' | 'BREAKOUT' | 'WORKSHOP' }> = {
    'Grand Ballrooms 1, 2 & 3': { capacity: 1700, roomType: 'MAIN_STAGE' },
    'Grand Ballroom 1': { capacity: 450, roomType: 'BREAKOUT' },
    'Grand Ballroom 2': { capacity: 215, roomType: 'BREAKOUT' },
    'Grand Ballroom 3': { capacity: 530, roomType: 'BREAKOUT' },
    'Junior Ballrooms B & C': { capacity: 540, roomType: 'WORKSHOP' },
    'Junior Ballroom A': { capacity: 180, roomType: 'BREAKOUT' },
    'Junior Ballroom D': { capacity: 180, roomType: 'BREAKOUT' },
    'Fletcher Hall': { capacity: 1000, roomType: 'KEYNOTE' },
  };
  const roomsByName: Record<string, { id: string }> = {};
  for (const [name, spec] of Object.entries(roomSpecs)) {
    roomsByName[name] = await db.room.create({
      data: { venueId: dcc.id, name, capacity: spec.capacity, roomType: spec.roomType, building: 'Durham Convention Center', accessibleEntrance: true },
    });
  }

  const archiveEvent = await db.event.create({
    data: {
      seedBatch: null,
      name: 'All Things AI 2026',
      slug: 'all-things-ai-2026',
      description: "The Southeast's largest AI-for-business conference — 80+ speakers, 60 sponsors, keynotes, workshops, and deep dives across AI engineering, governance, and enterprise adoption.",
      startDate: new Date('2026-03-23T08:00:00-04:00'),
      endDate: new Date('2026-03-24T18:00:00-04:00'),
      venueId: dcc.id,
      status: 'COMPLETED',
      scheduleStatus: 'PUBLISHED',
      schedulePublishedAt: new Date('2026-03-01T12:00:00-05:00'),
      totalCapacity: 2000,
      hashtag: '#AllThingsAI2026',
      websiteUrl: 'https://allthingsai.org',
      xHandle: '@AllThingsAI_',
      linkedinUrl: 'https://linkedin.com/company/allthingsai',
      eventFormat: 'IN_PERSON',
      agentEnabled: false,
    },
  });

  const trackNames = [...new Set(sessions2026.map((x) => x.track))];
  const tracksByName: Record<string, { id: string }> = {};
  for (const name of trackNames) {
    tracksByName[name] = await db.track.create({ data: { eventId: archiveEvent.id, name } });
  }

  const typeMap: Record<string, 'WORKSHOP' | 'KEYNOTE' | 'TALK' | 'LIGHTNING' | 'NETWORKING'> = {
    workshop: 'WORKSHOP', keynote: 'KEYNOTE', session: 'TALK', 'deep-thoughts': 'TALK', demo: 'TALK', lightning: 'LIGHTNING', social: 'NETWORKING',
  };
  const speakersBySlug = Object.fromEntries(speakers2026.map((x) => [x.slug, x]));

  let archiveCount = 0;
  for (const sx of sessions2026) {
    const { start, end } = parseTimeRange(sx.date, sx.time);
    const primary = sx.speakers[0];
    const profile = primary ? speakersBySlug[primary.speakerSlug] : undefined;
    // Persist the assert *return*, not the local: whitespace-only / NBSP /
    // U+FEFF company, bio, and description become null by construction.
    // Local seeding only: the ordinary after-read / before-write race is
    // accepted — the source file is not locked between these lookups and
    // the session.create below.
    const speakerCompany = assertRealArchiveCompanyAllowed(
      primary?.company ?? profile?.company,
      {
        sourcePath: "prisma/seed-data/sessions-2026.json",
        label: sx.title,
      }
    );
    const speakerBio = assertRealArchiveTextAllowed(
      primary?.bio ?? profile?.bio,
      {
        sourcePath: "prisma/seed-data/sessions-2026.json",
        label: sx.title,
        kind: "bio",
      }
    );
    const description = assertRealArchiveTextAllowed(sx.description, {
      sourcePath: "prisma/seed-data/sessions-2026.json",
      label: sx.title,
      kind: "description",
    });
    await db.session.create({
      data: {
        seedBatch: null,
        eventId: archiveEvent.id,
        // The legacy 2026.allthingsai.org talk slug; the /talk/<slug>
        // redirect (src/lib/legacy-talk-redirect.ts) resolves by it.
        slug: sx.slug,
        trackId: tracksByName[sx.track]?.id,
        roomId: sx.room ? roomsByName[sx.room]?.id : undefined,
        title: sx.title,
        description,
        speakerName: sx.speakers.map((sp) => sp.name).join(' & ') || undefined,
        speakerTitle: primary?.title ?? profile?.title,
        speakerCompany,
        speakerBio,
        speakerPhoto: primary?.imageUrl ?? profile?.image,
        speakerLinkedin: primary?.linkedinUrl ?? profile?.linkedinUrl,
        startTime: start,
        endTime: end,
        sessionType: typeMap[sx.type] ?? 'TALK',
        slidesUrl: sx.downloadUrl ?? sx.slidesBaseUrl,
        recordingUrl: sx.recordingUrl,
        isPublished: true,
      },
    });
    archiveCount++;
  }

  return {
    archiveEvent,
    speakerCount: speakers2026.length,
    archiveCount,
  };
}

async function seedDatabase(prisma: PrismaClient) {
  const seedBatch = makeSeedBatch('seed');
  console.log('🌱 Seeding All Things AI sample data (2026 archive + 2027 upcoming)...');

  // Clean up in reverse dependency order
  await prisma.supportMessage.deleteMany();
  await prisma.supportChat.deleteMany();
  await prisma.faqItem.deleteMany();
  await prisma.virtualRegistration.deleteMany();
  await prisma.virtualSession.deleteMany();
  await prisma.espSync.deleteMany();
  await prisma.promoterReport.deleteMany();
  await prisma.cfpScore.deleteMany();
  await prisma.speakerComm.deleteMany();
  await prisma.cfpSubmission.deleteMany();
  await prisma.registration.deleteMany();
  await prisma.discountCode.deleteMany();
  await prisma.scholarshipApplication.deleteMany();
  await prisma.eventSponsor.deleteMany();
  await prisma.sponsor.deleteMany();
  await prisma.sponsorTier.deleteMany();
  await prisma.session.deleteMany();
  await prisma.ticketType.deleteMany();
  await prisma.track.deleteMany();
  await prisma.apiKey.deleteMany();
  await prisma.eventPolicy.deleteMany();
  await prisma.event.deleteMany();
  await prisma.boothSpace.deleteMany().catch(() => undefined);
  await prisma.venueBooth.deleteMany().catch(() => undefined);
  await prisma.venueBoothLayout.deleteMany().catch(() => undefined);
  await prisma.room.deleteMany();
  await prisma.venue.deleteMany();

  // RCC floor plans shipped under public/venues/raleigh-convention-center/
  // (Ballroom Level + Main Level). Exact per-booth map coordinates are NOT in
  // the repo yet — seed uses a representative grid; import real geometry later.
  const RCC_BALLROOM_FLOOR =
    '/venues/raleigh-convention-center/ballroom-level.webp';
  const RCC_MAIN_FLOOR = '/venues/raleigh-convention-center/main-level.webp';

  // ─── VENUE ──────────────────────────────────────────────
  const venue = await prisma.venue.create({
    data: {
      name: 'Raleigh Convention Center',
      address: '500 S Salisbury St',
      city: 'Raleigh',
      state: 'NC',
      zip: '27601',
      country: 'US',
      website: 'https://www.raleighconvention.com',
      mapUrl: 'https://maps.google.com/?q=Raleigh+Convention+Center',
      parkingInfo: 'City parking decks adjacent to the center (Salisbury and Lenoir St decks); dozens more within a short walk. EV charging available in city decks. Ride-share drop-off on Salisbury St.',
      accessibilityInfo: 'Fully wheelchair accessible. Elevators to all levels. ASL interpreters available on request. Service animals welcome.',
      wifiNetwork: 'AllThingsAI-2027',
      wifiPassword: 'AI@Raleigh2027!',
      emergencyContact: 'RCC Security: (919) 996-8500',
      floorPlanUrl: RCC_BALLROOM_FLOOR,
      floorPlanUrls: [RCC_BALLROOM_FLOOR, RCC_MAIN_FLOOR],
    },
  });

  // ─── RCC VENUE BOOTH LAYOUTS (#276) ─────────────────────
  // Idempotent helper also usable against an existing RCC venue row.
  await seedRccBoothLayouts(prisma, venue.id, {
    ballroomFloorPlanUrl: RCC_BALLROOM_FLOOR,
    mainFloorPlanUrl: RCC_MAIN_FLOOR,
  });

  // ─── ROOMS ──────────────────────────────────────────────
  const mainHall = await prisma.room.create({
    data: {
      venueId: venue.id,
      name: 'Grand Ballroom (A–C)',
      capacity: 2000,
      softCapacity: 1800,
      roomType: 'MAIN_STAGE',
      floor: '1',
      building: 'Raleigh Convention Center',
      avEquipment: { projector: true, microphone: true, livestream: true, stageMonitors: true },
      accessibleEntrance: true,
      notes: '32,617 sq ft divisible ballroom. Full stage with LED backdrop; green room access backstage.',
    },
  });

  const breakoutA = await prisma.room.create({
    data: {
      venueId: venue.id,
      name: 'Meeting Room 201',
      capacity: 80,
      softCapacity: 70,
      roomType: 'BREAKOUT',
      floor: '2',
      avEquipment: { projector: true, microphone: true, whiteboard: true },
      accessibleEntrance: true,
    },
  });

  const breakoutB = await prisma.room.create({
    data: {
      venueId: venue.id,
      name: 'Meeting Room 202',
      capacity: 80,
      softCapacity: 70,
      roomType: 'BREAKOUT',
      floor: '2',
      avEquipment: { projector: true, microphone: true, whiteboard: true },
      accessibleEntrance: true,
    },
  });

  const workshopLab = await prisma.room.create({
    data: {
      venueId: venue.id,
      name: 'Meeting Room 301 (Workshop Lab)',
      capacity: 40,
      softCapacity: 35,
      roomType: 'WORKSHOP',
      floor: '3',
      avEquipment: { projector: true, microphone: true, laptopStations: true, powerStrips: true },
      accessibleEntrance: true,
      notes: 'Tables arranged in pairs. Power at every seat.',
    },
  });

  const expoHall = await prisma.room.create({
    data: {
      venueId: venue.id,
      name: 'Exhibit Hall A',
      capacity: 200,
      roomType: 'EXPO',
      floor: '1',
      avEquipment: { speakers: true, boothPower: true },
      accessibleEntrance: true,
      notes: 'Part of the 150,000 sq ft contiguous exhibit hall. Open floor plan; 30 booth spaces configured, 12 covered loading docks.',
    },
  });

  // ─── EVENT ──────────────────────────────────────────────
  const writes = prisma as unknown as SeedBatchWriteClient;
  const event = await seedAllThingsAi2027Event(writes, {
    seedBatch,
    venueId: venue.id,
  });

  // ─── TRACKS ─────────────────────────────────────────────
  const trackEng = await prisma.track.create({
    data: {
      eventId: event.id,
      roomId: mainHall.id,
      name: 'AI Engineering',
      description: 'Technical deep dives into AI infrastructure, models, and deployment',
      color: '#3B82F6',
      seedBatch,
    },
  });

  const trackBiz = await prisma.track.create({
    data: {
      eventId: event.id,
      roomId: breakoutA.id,
      name: 'AI for Business',
      description: 'Strategy, ROI, adoption, and organizational transformation',
      color: '#10B981',
      seedBatch,
    },
  });

  const trackWorkshop = await prisma.track.create({
    data: {
      eventId: event.id,
      roomId: workshopLab.id,
      name: 'Hands-On Workshops',
      description: 'Interactive coding sessions and hands-on labs',
      color: '#F59E0B',
      seedBatch,
    },
  });

  // ─── TICKET TYPES ──────────────────────────────────────
  // Non-demo event: price 0 + closed past sale windows only (#1425).
  // Row shapes (names, quantities, sold) still exercise catalog/UI paths.
  const closedSaleStart = new Date('2025-01-01T00:00:00.000Z');
  const closedSaleEnd = new Date('2025-01-02T00:00:00.000Z');
  const eventDemoMode = false;

  const earlyBirdTicket = {
    name: 'Early Bird',
    description: 'Limited early bird pricing — full conference access',
    price: 0,
    quantity: 100,
    sold: 67,
    saleStartsAt: closedSaleStart,
    saleEndsAt: closedSaleEnd,
  };
  assertSeedTicketTypeAllowed({
    ...earlyBirdTicket,
    eventDemoMode,
    label: earlyBirdTicket.name,
  });
  const earlyBird = await prisma.ticketType.create({
    data: { seedBatch, eventId: event.id, ...earlyBirdTicket },
  });

  const generalTicket = {
    name: 'General Admission',
    description: 'Full conference access — all sessions, expo, and meals',
    price: 0,
    quantity: 200,
    sold: 42,
    saleStartsAt: closedSaleStart,
    saleEndsAt: closedSaleEnd,
  };
  assertSeedTicketTypeAllowed({
    ...generalTicket,
    eventDemoMode,
    label: generalTicket.name,
  });
  const general = await prisma.ticketType.create({
    data: { seedBatch, eventId: event.id, ...generalTicket },
  });

  const vipTicket = {
    name: 'VIP',
    description: 'Front-row keynote seating, speaker dinner, VIP lounge',
    price: 0,
    quantity: 50,
    sold: 12,
    saleStartsAt: closedSaleStart,
    saleEndsAt: closedSaleEnd,
  };
  assertSeedTicketTypeAllowed({
    ...vipTicket,
    eventDemoMode,
    label: vipTicket.name,
  });
  const vip = await prisma.ticketType.create({
    data: { seedBatch, eventId: event.id, ...vipTicket },
  });

  const virtualTicket = {
    name: 'Virtual Pass',
    description: 'Livestream access to all Main Hall sessions + recordings',
    price: 0,
    quantity: 500,
    sold: 89,
    isVirtual: true as const,
    saleStartsAt: closedSaleStart,
    saleEndsAt: closedSaleEnd,
  };
  assertSeedTicketTypeAllowed({
    price: virtualTicket.price,
    saleStartsAt: virtualTicket.saleStartsAt,
    saleEndsAt: virtualTicket.saleEndsAt,
    eventDemoMode,
    label: virtualTicket.name,
  });
  const virtual = await prisma.ticketType.create({
    data: { seedBatch, eventId: event.id, ...virtualTicket },
  });
  void virtual; // retained for row-shape parity; no registrations use it yet

  // ─── SESSIONS (Day 1 Mar 23 / Day 2 Mar 24, EDT) ───────
  const sessions = await seedAllThingsAi2027Sessions(writes, {
    seedBatch,
    eventId: event.id,
    trackEngId: trackEng.id,
    trackBizId: trackBiz.id,
    trackWorkshopId: trackWorkshop.id,
    mainHallId: mainHall.id,
    breakoutAId: breakoutA.id,
    breakoutBId: breakoutB.id,
    expoHallId: expoHall.id,
    workshopLabId: workshopLab.id,
  });
  void sessions;


  // ─── SPONSOR TIERS ─────────────────────────────────────
  const platinum = await prisma.sponsorTier.create({
    data: {
      name: 'Platinum', price: 2500000, logoSize: 'large',
      benefits: { booth: true, keynoteSlot: true, tickets: 10, logoOnStage: true, emailBlast: true },
      maxSponsors: 5, boothIncluded: true, ticketsIncluded: 10, displayOrder: 1,
      seedBatch,
    },
  });

  const gold = await prisma.sponsorTier.create({
    data: {
      name: 'Gold', price: 1000000, logoSize: 'medium',
      benefits: { booth: true, tickets: 5, logoOnScreen: true },
      maxSponsors: 10, boothIncluded: true, ticketsIncluded: 5, displayOrder: 2,
      seedBatch,
    },
  });

  const silver = await prisma.sponsorTier.create({
    data: {
      name: 'Silver', price: 500000, logoSize: 'small',
      benefits: { tickets: 2, logoOnWebsite: true },
      maxSponsors: 20, boothIncluded: false, ticketsIncluded: 2, displayOrder: 3,
      seedBatch,
    },
  });

  // ─── SPONSORS ──────────────────────────────────────────
  const aether = await prisma.sponsor.create({
    data: {
      seedBatch,
      companyName: 'Aether Compute', website: 'https://example.com/aether-compute',
      logoUrl: '/sponsors/space-jam/aether-compute.svg',
      description: 'Fictional GPU cloud for model training and inference',
      contactName: 'Dana Li', contactEmail: 'events@aether-compute.example.com',
    },
  });

  const kepler = await prisma.sponsor.create({
    data: {
      seedBatch,
      companyName: 'Kepler Intelligence', website: 'https://example.com/kepler-intelligence',
      logoUrl: '/sponsors/space-jam/kepler-intelligence.svg',
      description: 'Fictional applied AI lab building reliable assistants',
      contactName: 'Tom Nguyen', contactEmail: 'partnerships@kepler-intelligence.example.com',
    },
  });

  const nova = await prisma.sponsor.create({
    data: {
      seedBatch,
      companyName: 'Nova Foundry', website: 'https://example.com/nova-foundry',
      logoUrl: '/sponsors/space-jam/nova-foundry.svg',
      description: 'Fictional data and AI platform',
      contactName: 'Nina Patel', contactEmail: 'events@nova-foundry.example.com',
    },
  });

  // ─── EVENT SPONSORS ────────────────────────────────────
  await prisma.eventSponsor.createMany({
    data: [
      { eventId: event.id, sponsorId: aether.id, tierId: platinum.id, boothNumber: 'A-1', paid: true, seedBatch },
      { eventId: event.id, sponsorId: kepler.id, tierId: gold.id, boothNumber: 'B-1', paid: true, seedBatch },
      { eventId: event.id, sponsorId: nova.id, tierId: silver.id, paid: true, seedBatch },
    ],
  });

  // ─── DISCOUNT CODES ────────────────────────────────────
  await prisma.discountCode.createMany({
    data: [
      { eventId: event.id, code: 'EARLYBIRD20', discountPercent: 20, maxUses: 50, uses: 35, expiresAt: new Date('2026-06-30') },
      { eventId: event.id, code: 'SPEAKER100', discountPercent: 100, maxUses: 20, uses: 8, isScholarship: true },
      { eventId: event.id, code: 'SPONSOR50', discountPercent: 50, maxUses: 100, uses: 0, expiresAt: new Date('2027-03-24') },
    ],
  });

  // ─── CFP SUBMISSIONS ──────────────────────────────────
  await prisma.cfpSubmission.createMany({
    data: [
      {
        eventId: event.id, firstName: 'Raj', lastName: 'Patel', email: 'raj@mlstartup.com',
        bio: 'ML researcher with 10 years experience in distributed systems.',
        talkTitle: 'Scaling LLM Fine-tuning with Distributed Training', talkAbstract: 'Deep dive into distributed training techniques for large language models at enterprise scale.',
        talkFormat: 'SESSION', talkLevel: 'ADVANCED', trackPreference: 'AI Engineering', status: 'ACCEPTED',
      },
      {
        eventId: event.id, firstName: 'Sophie', lastName: 'Turner', email: 'sophie@consulting.com',
        bio: 'Strategy consultant specializing in AI adoption for startups.',
        talkTitle: 'AI Adoption Roadmap for Startups', talkAbstract: 'Practical guide for early-stage companies integrating AI into products without breaking the bank.',
        talkFormat: 'SESSION', talkLevel: 'BEGINNER', trackPreference: 'AI for Business', status: 'ACCEPTED',
      },
      {
        eventId: event.id, firstName: 'Wei', lastName: 'Liu', email: 'w.liu@university.edu',
        bio: 'Professor of Computer Science focusing on computer vision.',
        talkTitle: 'Vision Transformers in Medical Imaging', talkAbstract: 'Exploring ViT architectures and their applications in healthcare diagnostics.',
        talkFormat: 'SESSION', talkLevel: 'ADVANCED', trackPreference: 'AI Engineering', status: 'UNDER_REVIEW',
      },
      {
        eventId: event.id, firstName: 'Amanda', lastName: 'Jackson', email: 'a.jackson@ethicslab.org',
        bio: 'AI Ethics researcher and author.',
        talkTitle: 'Measuring AI Fairness in Production', talkAbstract: 'Tools, metrics, and organizational practices for ensuring fairness in deployed AI systems.',
        talkFormat: 'SESSION', talkLevel: 'INTERMEDIATE', trackPreference: 'AI for Business', status: 'SUBMITTED',
      },
      {
        eventId: event.id, firstName: 'Tom', lastName: 'Roberts', email: 'tom@securityresearch.io',
        bio: 'Security researcher specializing in LLM vulnerabilities.',
        talkTitle: 'Prompt Injection: Attacks and Defenses', talkAbstract: 'A security engineer\'s guide to hardening LLM-powered applications against prompt injection.',
        talkFormat: 'LIGHTNING', talkLevel: 'INTERMEDIATE', trackPreference: 'AI Engineering', status: 'SUBMITTED',
      },
    ],
  });

  // ─── SCHOLARSHIP APPLICATIONS ──────────────────────────
  await prisma.scholarshipApplication.createMany({
    data: [
      {
        eventId: event.id, firstName: 'Jessica', lastName: 'Martinez', email: 'jessica.m@student.edu',
        category: 'STUDENT', careerSituation: 'Final year CS student at UT Austin',
        whyAttending: 'I\'m writing my thesis on AI agents and want to learn from practitioners.',
        status: 'APPROVED',
      },
      {
        eventId: event.id, firstName: 'Ahmed', lastName: 'Hassan', email: 'ahmed@nonprofit.org',
        category: 'NONPROFIT_PARTNER', careerSituation: 'Program Director at AI for Social Good',
        whyAttending: 'Our nonprofit uses AI to improve education access in underserved communities. This conference will help us stay current.',
        status: 'APPROVED',
      },
      {
        eventId: event.id, firstName: 'Maria', lastName: 'Silva', email: 'maria.s@bootcamp.io',
        category: 'CAREER_TRANSITION', careerSituation: 'Former teacher transitioning to ML engineering via bootcamp',
        whyAttending: 'I\'m pivoting my career to AI/ML and can\'t afford the ticket on a bootcamp budget.',
        status: 'PENDING',
      },
      {
        eventId: event.id, firstName: 'Kevin', lastName: 'Wong', email: 'kevin.w@veteran.org',
        category: 'VETERAN', careerSituation: 'US Army veteran now studying AI at Georgia Tech',
        whyAttending: 'The hands-on workshops would accelerate my transition from military to tech.',
        status: 'DENIED', reviewNotes: 'Strong candidate but scholarship fund exhausted for this category.',
      },
    ],
  });

  // ─── REGISTRATIONS ─────────────────────────────────────
  const day1 = '2027-03-23';
  const attendees = [
    { first: 'John', last: 'Smith', email: 'john.smith@bigcorp.com', org: 'BigCorp', job: 'VP Engineering', ticket: general, status: 'CHECKED_IN' as const, checkIn: new Date(`${day1}T08:30:00-04:00`) },
    { first: 'Rachel', last: 'Green', email: 'rachel.g@techco.com', org: 'TechCo', job: 'CTO', ticket: vip, status: 'CHECKED_IN' as const, checkIn: new Date(`${day1}T08:15:00-04:00`) },
    { first: 'David', last: 'Kim', email: 'david.kim@startup.io', org: 'LaunchPad AI', job: 'Founder', ticket: general, status: 'CONFIRMED' as const, checkIn: null },
    { first: 'Lisa', last: 'Anderson', email: 'lisa.a@enterprise.com', org: 'Enterprise Inc', job: 'Director of AI', ticket: vip, status: 'CHECKED_IN' as const, checkIn: new Date(`${day1}T08:45:00-04:00`) },
    { first: 'Marcus', last: 'Brown', email: 'marcus.b@research.org', org: 'AI Research Lab', job: 'Research Scientist', ticket: earlyBird, status: 'CONFIRMED' as const, checkIn: null },
    { first: 'Sofia', last: 'Rodriguez', email: 'sofia.r@edu.com', org: 'State University', job: 'PhD Candidate', ticket: earlyBird, status: 'CONFIRMED' as const, checkIn: null },
    { first: 'James', last: 'Wilson', email: 'james.w@fortune500.com', org: 'MegaCorp', job: 'Chief Data Officer', ticket: vip, status: 'CONFIRMED' as const, checkIn: null },
    { first: 'Emma', last: 'Thompson', email: 'emma.t@devshop.io', org: 'DevShop', job: 'Senior ML Engineer', ticket: general, status: 'CHECKED_IN' as const, checkIn: new Date(`${day1}T09:00:00-04:00`) },
    { first: 'Christopher', last: 'Lee', email: 'chris.l@company.org', org: 'Company Org', job: 'Product Manager', ticket: general, status: 'CANCELLED' as const, checkIn: null },
    { first: 'Natalie', last: 'Jackson', email: 'natalie.j@bigtech.com', org: 'BigTech', job: 'AI Platform Lead', ticket: vip, status: 'CHECKED_IN' as const, checkIn: new Date(`${day1}T08:20:00-04:00`) },
  ];

  for (const a of attendees) {
    await prisma.registration.create({
      data: {
        eventId: event.id,
        ticketTypeId: a.ticket.id,
        clerkUserId: `user_seed_${a.email.replace(/[@.]/g, '_')}`,
        firstName: a.first,
        lastName: a.last,
        email: a.email,
        organization: a.org,
        jobTitle: a.job,
        status: a.status,
        checkInAt: a.checkIn,
      },
    });
  }

  // ─── FAQ ITEMS ─────────────────────────────────────────
  await prisma.faqItem.createMany({
    data: [
      { seedBatch, eventId: event.id, question: 'Is parking available?', answer: 'Yes — city parking decks sit adjacent to the Raleigh Convention Center on Salisbury and Lenoir St, with many more decks within a short walk. EV charging is available in city decks. Ride-share drop-off is on Salisbury St.', category: 'Venue', displayOrder: 1 },
      { seedBatch, eventId: event.id, question: 'What is the WiFi password?', answer: 'Network: AllThingsAI-2027, Password: AI@Raleigh2027! — available throughout the venue.', category: 'Venue', displayOrder: 2 },
      { seedBatch, eventId: event.id, question: 'Are meals included?', answer: 'Yes. Continental breakfast and catered lunch are included both days for all in-person ticket holders. VIP ticket holders also receive access to the speaker dinner on Sept 15.', category: 'Food', displayOrder: 3 },
      { seedBatch, eventId: event.id, question: 'What is the dress code?', answer: 'Smart casual. Raleigh in March is mild (50-70°F); bring a light jacket. The venue is climate controlled.', category: 'General', displayOrder: 4 },
      { seedBatch, eventId: event.id, question: 'Will sessions be recorded?', answer: 'Yes. All Main Hall sessions (keynotes, panels, lightning talks) will be recorded and available to all registered attendees within one week. Breakout sessions are not recorded.', category: 'Sessions', displayOrder: 5 },
      { seedBatch, eventId: event.id, question: 'What accessibility services are available?', answer: 'The venue is fully wheelchair accessible with elevators on every floor. ASL interpreters are available on request — please note this during registration. Service animals are welcome.', category: 'Accessibility', displayOrder: 6 },
    ],
  });

  // ─── SUPPORT CHAT ──────────────────────────────────────
  const chat = await prisma.supportChat.create({
    data: {
      eventId: event.id,
      visitorEmail: 'curious.visitor@example.com',
      visitorName: 'Alex',
      topic: 'Parking',
    },
  });

  await prisma.supportMessage.createMany({
    data: [
      { chatId: chat.id, role: 'USER', content: 'Hi! Is there parking at the venue?' },
      { chatId: chat.id, role: 'ASSISTANT', content: 'Hi Alex! Yes — there are city parking decks right next to the Raleigh Convention Center on Salisbury and Lenoir St, and plenty more within a short walk downtown. EV charging is available in the city decks. Ride-share works great too; drop-off is on Salisbury St. Anything else I can help with?' },
      { chatId: chat.id, role: 'USER', content: 'That\'s perfect, thanks!' },
    ],
  });

  // ─── 2026 ARCHIVE EVENT (real All Things AI 2026 content — showcase/recap mode) ───
  // Speakers & sessions sourced from allthingsai.org 2026 site data (prisma/seed-data/*.json)
  const { archiveEvent, speakerCount, archiveCount } = await seedAllThingsAi2026Archive(writes);
  void archiveEvent;

  // ─── KARMA + BADGES (idempotent catalog upserts; #54 / #244 / #245 / #1134 / #1066) ──
  // Mirror of DEFAULT_KARMA_ACTIVITIES in src/lib/karma.ts (keep in sync).
  // Runtime awards read the DB catalog; seed only ensures rows exist.
  // Community signup rows ship inactive until organizers set URLs/config.
  const karmaActivities: Array<{
    key: string;
    label: string;
    points: number;
    description: string;
    eventDescription?: string | null;
    isOneTime?: boolean;
    fulfillment?: 'CLICK_OUT' | 'IN_APP' | 'AUTOMATIC' | null;
    providerKey?: string | null;
    category?: string | null;
    incentiveCopy?: string | null;
    sortOrder?: number;
    isActive?: boolean;
  }> = [
    {
      key: 'profile_complete',
      label: 'Complete profile',
      points: 50,
      description: 'Fill out your attendee profile (once).',
      isOneTime: true,
      fulfillment: 'AUTOMATIC',
      category: 'profile',
      sortOrder: 0,
    },
    {
      key: 'session_signup',
      label: 'Session sign-up',
      points: 10,
      description: 'Reserve a seat for a capacity-limited session.',
      fulfillment: 'AUTOMATIC',
      category: 'session',
      sortOrder: 1,
    },
    {
      key: 'review_submit',
      label: 'Submit a review',
      points: 25,
      description: 'Leave a conference review for an event.',
      fulfillment: 'AUTOMATIC',
      category: 'review',
      sortOrder: 2,
    },
    {
      key: 'refer_click',
      label: 'Referral click',
      points: 5,
      description:
        'A unique signed-in visitor lands via your referral (up to 10 per event).',
      fulfillment: 'AUTOMATIC',
      category: 'referral',
      sortOrder: 3,
    },
    {
      key: 'refer_signup',
      label: 'Referral signup',
      points: 50,
      description: 'Someone registers using your referral.',
      fulfillment: 'AUTOMATIC',
      category: 'referral',
      sortOrder: 4,
    },
    {
      key: 'share_content',
      label: 'Share content',
      points: 15,
      description: 'Share a session or event (tracked share actions).',
      fulfillment: 'AUTOMATIC',
      category: 'share',
      sortOrder: 5,
    },
    {
      key: 'cfp_submit',
      label: 'CFP submission',
      points: 30,
      description: 'Submit a talk proposal through the CFP.',
      fulfillment: 'AUTOMATIC',
      category: 'cfp',
      sortOrder: 6,
    },
    {
      key: 'meetup_member',
      label: 'Meetup group member',
      points: 25,
      description: 'Link your Meetup membership (once).',
      eventDescription:
        'Link your Meetup membership to earn karma and stay in the community.',
      isOneTime: true,
      fulfillment: 'IN_APP',
      category: 'community',
      incentiveCopy: 'Join the community Meetup — members earn karma once.',
      sortOrder: 40,
    },
    {
      key: 'meetup_attendance',
      label: 'Meetup attended',
      points: 5,
      description: 'Attend a community Meetup (per event).',
      fulfillment: 'AUTOMATIC',
      category: 'community',
      sortOrder: 7,
    },
    {
      key: 'follow_x',
      label: 'Follow on X',
      points: 15,
      description: 'Follow the organizer on X (once).',
      eventDescription:
        'Follow the organizer on X. Points award when you open the follow link.',
      isOneTime: true,
      fulfillment: 'CLICK_OUT',
      category: 'social_follow',
      incentiveCopy: 'Stay in the loop on X — earn karma for following.',
      sortOrder: 10,
      isActive: false,
    },
    {
      key: 'follow_linkedin',
      label: 'Follow on LinkedIn',
      points: 15,
      description: 'Follow the organizer on LinkedIn (once).',
      eventDescription:
        'Follow the organizer company page on LinkedIn. Points award when you open the follow link.',
      isOneTime: true,
      fulfillment: 'CLICK_OUT',
      category: 'social_follow',
      incentiveCopy: 'Connect on LinkedIn — earn karma for following.',
      sortOrder: 20,
      isActive: false,
    },
    {
      key: 'newsletter_subscribe',
      label: 'Subscribe to the newsletter',
      points: 20,
      description: 'Subscribe to the organizer newsletter (once).',
      eventDescription:
        'Subscribe to the organizer newsletter with explicit consent. Karma awards only after a successful subscribe.',
      isOneTime: true,
      fulfillment: 'IN_APP',
      providerKey: 'beehiiv',
      category: 'newsletter',
      incentiveCopy: 'Get event updates by email — earn karma when you subscribe.',
      sortOrder: 30,
      isActive: false,
    },
    {
      key: 'follow_linkedin_person',
      label: 'Follow on LinkedIn (person)',
      points: 10,
      description: 'Follow a featured person on LinkedIn (once).',
      eventDescription:
        'Follow a featured person (e.g. organizer / founder) on LinkedIn. Points award when you open the follow link.',
      isOneTime: true,
      fulfillment: 'CLICK_OUT',
      category: 'social_follow',
      incentiveCopy: 'Follow a community leader on LinkedIn — earn karma once.',
      sortOrder: 50,
      isActive: false,
    },
    {
      key: 'newsletter_subscribe_alt',
      label: 'Subscribe to a second newsletter',
      points: 15,
      description: 'Subscribe to an alternate newsletter list (once).',
      eventDescription:
        'Subscribe to a second list (e.g. company newsletter) with explicit consent. Karma awards only after a successful subscribe.',
      isOneTime: true,
      fulfillment: 'IN_APP',
      providerKey: 'beehiiv',
      category: 'newsletter',
      incentiveCopy: 'Join the secondary list — earn karma when you subscribe.',
      sortOrder: 60,
      isActive: false,
    },
  ];

  for (const activity of karmaActivities) {
    await prisma.karmaActivity.upsert({
      where: { key: activity.key },
      create: {
        key: activity.key,
        label: activity.label,
        points: activity.points,
        description: activity.description,
        eventDescription: activity.eventDescription ?? null,
        isOneTime: activity.isOneTime ?? false,
        fulfillment: activity.fulfillment ?? null,
        providerKey: activity.providerKey ?? null,
        category: activity.category ?? null,
        incentiveCopy: activity.incentiveCopy ?? null,
        sortOrder: activity.sortOrder ?? 0,
        isActive: activity.isActive !== false,
      },
      // Preserve organizer edits on re-seed.
      update: {},
    });
  }

  const badges = [
    {
      key: 'liftoff',
      name: 'Liftoff',
      description: 'Earn 25 karma points.',
      criteria: { minKarma: 25 },
    },
    {
      key: 'orbit',
      name: 'Orbit',
      description: 'Earn 100 karma points.',
      criteria: { minKarma: 100 },
    },
    {
      key: 'moonwalker',
      name: 'Moonwalker',
      description: 'Earn 250 karma points.',
      criteria: { minKarma: 250 },
    },
    {
      key: 'voyager',
      name: 'Voyager',
      description: 'Earn 500 karma points.',
      criteria: { minKarma: 500 },
    },
    {
      key: 'interstellar',
      name: 'Interstellar',
      description: 'Earn 1,000 karma points.',
      criteria: { minKarma: 1000 },
    },
    {
      key: 'role_speaker',
      name: 'Speaker',
      description: 'Recognized as a conference speaker.',
      criteria: { role: 'speaker' },
    },
    {
      key: 'role_sponsor',
      name: 'Sponsor',
      description: 'Recognized as a sponsor contact.',
      criteria: { role: 'sponsor' },
    },
    {
      key: 'role_community_partner',
      name: 'Community Partner',
      description: 'Recognized as a community partner / promoter.',
      criteria: { role: 'promoter' },
    },
  ] as const;

  for (const badge of badges) {
    await prisma.badge.upsert({
      where: { key: badge.key },
      create: {
        key: badge.key,
        name: badge.name,
        description: badge.description,
        criteria: badge.criteria,
        isActive: true,
      },
      update: {},
    });
  }

  console.log('✅ Seed complete!');
  console.log(`   Archive: All Things AI 2026 (slug: all-things-ai-2026) — ${speakerCount} speakers, ${archiveCount} sessions, 8 rooms at Durham Convention Center`);
  console.log('   Event: All Things AI 2027 (slug: all-things-ai-2027)');
  console.log('   Venue: Raleigh Convention Center (5 rooms + Ballroom/Main booth layouts)');
  console.log('   3 tracks, 4 ticket types, 12 sessions (2027 placeholder schedule)');
  console.log('   3 sponsors, 5 CFP submissions, 4 scholarship apps');
  console.log('   10 registrations, 3 discount codes, 6 FAQs');
  console.log(
    `   Karma: ${karmaActivities.length} activities · Badges: ${badges.length} defaults`
  );
  console.log(
    '   NOTE: RCC booth geometry is a representative grid — real coordinates need importing.'
  );
}

async function main() {
  assertNotProductionDatabase();
  const prisma = createPrismaClient();
  try {
    await seedDatabase(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

/**
 * Upsert Ballroom Level + Main Level VenueBoothLayout rows and a representative
 * booth set for the Raleigh Convention Center. Safe to re-run (keyed by layout
 * name + boothNumber). Geometry is approximate placeholders — the floor-plan
 * images are real assets under public/venues/raleigh-convention-center/.
 */
async function seedRccBoothLayouts(
  db: PrismaClient,
  venueId: string,
  urls: { ballroomFloorPlanUrl: string; mainFloorPlanUrl: string }
) {
  type Spec = {
    name: string;
    floorPlanUrl: string;
    displayOrder: number;
    prefix: string;
    count: number;
    cols: number;
  };

  const specs: Spec[] = [
    {
      name: 'Ballroom Level',
      floorPlanUrl: urls.ballroomFloorPlanUrl,
      displayOrder: 0,
      prefix: 'B',
      count: 20,
      cols: 10,
    },
    {
      name: 'Main Level',
      floorPlanUrl: urls.mainFloorPlanUrl,
      displayOrder: 1,
      prefix: 'M',
      count: 30,
      cols: 10,
    },
  ];

  for (const spec of specs) {
    let layout = await db.venueBoothLayout.findFirst({
      where: { venueId, name: spec.name },
    });
    if (!layout) {
      layout = await db.venueBoothLayout.create({
        data: {
          venueId,
          name: spec.name,
          floorPlanUrl: spec.floorPlanUrl,
          displayOrder: spec.displayOrder,
        },
      });
    } else if (layout.floorPlanUrl !== spec.floorPlanUrl) {
      layout = await db.venueBoothLayout.update({
        where: { id: layout.id },
        data: {
          floorPlanUrl: spec.floorPlanUrl,
          displayOrder: spec.displayOrder,
        },
      });
    }

    // Representative grid: ~4%×3% booths in two rows (Ballroom) or three (Main).
    const cellW = 8;
    const cellH = 6;
    const startX = 8;
    const startY = 18;
    const gapX = 1;
    const gapY = 4;

    for (let i = 0; i < spec.count; i++) {
      const boothNumber = `${spec.prefix}-${String(101 + i)}`;
      const col = i % spec.cols;
      const row = Math.floor(i / spec.cols);
      const geometry = {
        x: startX + col * (cellW + gapX),
        y: startY + row * (cellH + gapY),
        w: cellW,
        h: cellH,
      };
      const sizeLabel = i % 7 === 0 ? '10x12' : '10x10';

      const existing = await db.venueBooth.findUnique({
        where: {
          layoutId_boothNumber: { layoutId: layout.id, boothNumber },
        },
      });
      if (existing) {
        // Keep organizer edits on re-seed of a non-wipe path; only fill blanks.
        if (existing.geometry == null) {
          await db.venueBooth.update({
            where: { id: existing.id },
            data: { geometry, sizeLabel: existing.sizeLabel || sizeLabel },
          });
        }
        continue;
      }
      await db.venueBooth.create({
        data: {
          layoutId: layout.id,
          boothNumber,
          sizeLabel,
          geometry,
          displayOrder: i,
        },
      });
    }
  }
}

// Only run when executed as a script (not when imported by unit tests).
// `seed-demo.ts`.endsWith('seed.ts') is true, so match the prisma/ path.
const isDirectRun =
  typeof process.argv[1] === 'string' &&
  /(?:^|[\\/])prisma[\\/]seed\.(ts|js)$/.test(process.argv[1]);

if (isDirectRun) {
  main().catch((e) => {
    console.error('Seed failed:', e);
    process.exit(1);
  });
}
