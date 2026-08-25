#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * import-ata-2025.mjs
 *
 * Populates the historical "all-things-open-ai-2025" event with its
 * real program (tracks, rooms, sessions, speakers) and real sponsor
 * roster, and installs the real 2026 sponsor roster on
 * "all-things-ai-2026" (whose sessions were already imported by
 * import-ata-2026-sessions.mjs but whose sponsors were still demo
 * seed rows).
 *
 * NON-DESTRUCTIVE by design, same contract as the 2026 importer:
 *   - every entity is upserted by a stable natural key (Session.slug,
 *     Track/Room/SponsorTier by (parent, name), Sponsor by
 *     companyName) — re-running is always safe;
 *   - the ONLY deletions ever performed are (a) SessionSpeaker rows of
 *     a session this import owns, immediately re-created from source
 *     (refresh semantics), and (b) with the explicit
 *     --replace-demo-2026-sponsors flag, the three demo EventSponsor
 *     LINKS (OpenAI/Anthropic/Databricks on the 2026 event, global
 *     seed tiers) — the Sponsor rows and global tiers themselves are
 *     never touched.
 *
 * PREREQUISITE: the 2025 event row must exist — run
 *   node scripts/import-past-events.mjs
 * first (creates the event + Carolina Theatre venue from
 * prisma/seed-data/past-events.json).
 *
 * TARGET EVENTS: exactly "all-things-open-ai-2025" (program+sponsors)
 * and "all-things-ai-2026" (sponsors only). It refuses to run against
 * anything else and will never touch "all-things-ai-2027".
 *
 * Source data: prisma/seed-data/ata-2025-import.json, regenerated live
 * from the allthingsai-org repo + cached WP scrapes when possible
 * (npx tsx scripts/extract-ata-2025-source.mjs) with fallback to the
 * committed cache. See extract-ata-2025-source.mjs for provenance.
 * Live extraction uses SOURCE_REPO (this importer has no
 * ATA_SOURCE_PATH). Refreshing with genuinely NEW archive content (a
 * speaker, talk, or sponsor not already in the committed cache)
 * requires updating prisma/seed-data/ata-2025-import.json FIRST, then
 * importing. Every published identity value must be reviewable in the
 * repo (#1475). There is no per-session catch: one provenance refusal
 * aborts the remaining program import and both sponsor passes.
 * importProgram validates the entire source.sessions set BEFORE any
 * ensureRoom/ensureTrack, so a refusal persists ZERO lookup rows (#1509).
 *
 * Usage:
 *   node scripts/import-ata-2025.mjs --dry-run
 *   node scripts/import-ata-2025.mjs
 *   node scripts/import-ata-2025.mjs --replace-demo-2026-sponsors
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOMS_2025, tierMeta } from './ata-2025-mapping.mjs';
import { isMainModule } from "./lib/is-main.mjs";
import { createPrismaClient } from "./lib/prisma-client.mjs";
import {
  assertRealArchiveCompanyAllowed,
  assertRealArchiveTextAllowed,
  assertRequiredArchiveValue,
} from "./lib/seed-fixture-guards.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CACHE_PATH = path.join(__dirname, '..', 'prisma', 'seed-data', 'ata-2025-import.json');
const SOURCE_REPO = '/Users/mrhinkle/allthingsai-org';

const isDryRun = process.argv.includes('--dry-run');
const replaceDemoSponsors = process.argv.includes('--replace-demo-2026-sponsors');

const EVENT_2025 = 'all-things-open-ai-2025';
const EVENT_2026 = 'all-things-ai-2026';
const FORBIDDEN_SLUG = 'all-things-ai-2027'; // staged future event — never touch

const DEMO_SPONSORS_2026 = ['OpenAI', 'Anthropic', 'Databricks'];

const TRACK_COLORS = {
  'AI Users': '#2563eb',
  'AI Engineers': '#7c3aed',
  'AI Builders': '#059669',
  Keynote: '#dc2626',
  'Ignite Talks': '#ea580c',
  Workshop: '#0891b2',
  'Guest Lectures': '#4f46e5',
};

let prisma;

function loadSource() {
  try {
    const raw = execFileSync(
      'npx',
      ['tsx', path.join(__dirname, 'extract-ata-2025-source.mjs'), SOURCE_REPO],
      { encoding: 'utf-8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }
    );
    console.log('Source: live extraction from allthingsai-org repo');
    return JSON.parse(raw);
  } catch {
    console.log(`Source: cached ${path.relative(process.cwd(), CACHE_PATH)}`);
    return JSON.parse(fs.readFileSync(CACHE_PATH, 'utf-8'));
  }
}

async function getTargetEvent(slug) {
  const event = await prisma.event.findUnique({
    where: { slug },
    include: { venue: true },
  });
  if (!event) {
    throw new Error(
      `Event "${slug}" not found.` +
        (slug === EVENT_2025
          ? ' Run `node scripts/import-past-events.mjs` first to create it.'
          : '')
    );
  }
  if (event.slug === FORBIDDEN_SLUG) {
    throw new Error(`Refusing to touch ${FORBIDDEN_SLUG}.`);
  }
  return event;
}

/** Upsert-by-name helpers (no unique constraints on these natural keys). */
async function ensureRoom(venueId, name, db = prisma, dryRun = isDryRun) {
  const existing = await db.room.findFirst({ where: { venueId, name } });
  if (existing) return existing;
  if (dryRun) return { id: `dry-room-${name}`, name };
  return db.room.create({ data: { venueId, name, capacity: 0 } });
}

async function ensureTrack(eventId, name, roomId, db = prisma, dryRun = isDryRun) {
  const existing = await db.track.findFirst({ where: { eventId, name } });
  if (existing) return existing;
  if (dryRun) return { id: `dry-track-${name}`, name };
  return db.track.create({
    data: { eventId, name, roomId: roomId || null, color: TRACK_COLORS[name] || null },
  });
}

async function ensureTier(eventId, name) {
  const existing = await prisma.sponsorTier.findFirst({ where: { eventId, name } });
  if (existing) return existing;
  const { displayOrder, logoSize } = tierMeta(name);
  if (isDryRun) return { id: `dry-tier-${name}`, name };
  return prisma.sponsorTier.create({
    data: {
      eventId,
      name,
      kind: 'LEVEL',
      // Historical roster import — real prices weren't part of the public
      // record, and these tiers aren't for sale; 0 keeps them out of any
      // prospectus math.
      price: 0,
      benefits: {},
      logoSize,
      displayOrder,
      isPublished: true,
    },
  });
}

/**
 * Per-record provenance / required-column validation. Pure — no Prisma.
 * importProgram runs this over the entire source.sessions set BEFORE
 * any ensureRoom/ensureTrack so a refusal persists ZERO lookup rows
 * (#1509). importSessionRecord still calls it so a direct write cannot
 * skip the guard.
 */
export function validateSessionRecord(s) {
  const primary = s.speakers[0] || null;
  // Persist the assert *return*, not the local. Local seeding only: the
  // ordinary after-read / before-write race is accepted.
  const desired = {
    title: assertRealArchiveTextAllowed(s.title, {
      sourcePath: "prisma/seed-data/ata-2025-import.json",
      label: s.title,
    }),
    description: assertRealArchiveTextAllowed(s.description || null, {
      sourcePath: "prisma/seed-data/ata-2025-import.json",
      label: s.title,
      kind: "description",
    }),
    speakerName: assertRealArchiveTextAllowed(primary?.name || null, {
      sourcePath: "prisma/seed-data/ata-2025-import.json",
      label: s.title,
    }),
    speakerTitle: assertRealArchiveTextAllowed(primary?.title || null, {
      sourcePath: "prisma/seed-data/ata-2025-import.json",
      label: s.title,
    }),
    speakerCompany: assertRealArchiveCompanyAllowed(primary?.company || null, {
      sourcePath: "prisma/seed-data/ata-2025-import.json",
      label: s.title,
    }),
    speakerBio: assertRealArchiveTextAllowed(primary?.bio || null, {
      sourcePath: "prisma/seed-data/ata-2025-import.json",
      label: s.title,
      kind: "bio",
    }),
  };
  assertRequiredArchiveValue(desired.title, {
    field: "Session.title",
    sourcePath: "prisma/seed-data/ata-2025-import.json",
    label: s.title,
  });
  // Per-speaker asserts run before dry-run continue and deleteMany.
  // sessionId is the only field that waits for the upsert.
  const speakerRows = s.speakers.map((sp, i) => ({
    name: assertRealArchiveTextAllowed(sp.name, {
      sourcePath: "prisma/seed-data/ata-2025-import.json",
      label: s.title,
    }),
    title: assertRealArchiveTextAllowed(sp.title || null, {
      sourcePath: "prisma/seed-data/ata-2025-import.json",
      label: s.title,
    }),
    company: assertRealArchiveCompanyAllowed(sp.company || null, {
      sourcePath: "prisma/seed-data/ata-2025-import.json",
      label: s.title,
    }),
    imageUrl: sp.image || null,
    linkedinUrl: sp.linkedinUrl || null,
    bio: assertRealArchiveTextAllowed(sp.bio || null, {
      sourcePath: "prisma/seed-data/ata-2025-import.json",
      label: s.title,
      kind: "bio",
    }),
    displayOrder: i,
  }));
  for (const row of speakerRows) {
    assertRequiredArchiveValue(row.name, {
      field: "SessionSpeaker.name",
      sourcePath: "prisma/seed-data/ata-2025-import.json",
      label: s.title,
    });
  }
  return { desired, speakerRows, primary };
}

export async function importSessionRecord({
  prisma,
  session: s,
  event,
  isDryRun,
  trackIds,
  roomIds,
  stats,
}) {
  const { desired: identity, speakerRows, primary } = validateSessionRecord(s);
  const desired = {
    ...identity,
    trackId: s.track ? trackIds[s.track] : null,
    roomId: s.room ? roomIds[s.room] : null,
    startTime: new Date(s.startTime),
    endTime: new Date(s.endTime),
    sessionType: s.sessionType,
    isPublished: true,
    speakerPhoto: primary?.image || null,
    speakerLinkedin: primary?.linkedinUrl || null,
  };
  const existing = await prisma.session.findUnique({ where: { slug: s.slug } });
  if (existing && existing.eventId !== event.id) {
    throw new Error(`Slug collision outside target event: ${s.slug}`);
  }
  if (isDryRun) {
    console.log(`[dry-run] would ${existing ? 'update' : 'create'} "${s.title}" (${s.slug})`);
    return;
  }
  let sessionId;
  if (existing) {
    await prisma.session.update({ where: { id: existing.id }, data: desired });
    sessionId = existing.id;
    stats.updated += 1;
  } else {
    const row = await prisma.session.create({
      data: { ...desired, eventId: event.id, slug: s.slug },
    });
    sessionId = row.id;
    stats.created += 1;
  }
  // Refresh import-owned multi-speaker rows from source.
  await prisma.sessionSpeaker.deleteMany({ where: { sessionId } });
  if (s.speakers.length) {
    await prisma.sessionSpeaker.createMany({
      data: speakerRows.map((r) => ({ ...r, sessionId })),
    });
  }
}

export async function importProgram(source, options = {}) {
  const db = options.prisma ?? prisma;
  const dryRun = options.isDryRun ?? isDryRun;
  const event = options.event ?? await getTargetEvent(EVENT_2025);
  console.log(`\n═══ 2025 program → "${event.name}" (${event.id}), status=${event.status}`);
  if (!event.venueId) throw new Error('2025 event has no venue — expected Carolina Theatre from import-past-events.');

  // Whole-set provenance validation BEFORE any mutation, including
  // ensureRoom/ensureTrack: a refusal must not leave lookup rows (#1509).
  // Mirrors importSponsors' guardedRoster (validate the entire set, then write).
  for (const s of source.sessions) {
    validateSessionRecord(s);
  }

  // Rooms (Carolina Theatre): Fletcher Hall, Cinema 1, Cinema 2
  const roomIds = {};
  for (const name of ROOMS_2025) {
    roomIds[name] = (await ensureRoom(event.venueId, name, db, dryRun)).id;
  }

  // Tracks, each homed to its dominant room from the timetable
  const trackRoom = {};
  for (const s of source.sessions) {
    if (s.track && s.room && !trackRoom[s.track]) trackRoom[s.track] = s.room;
  }
  const trackIds = {};
  for (const [name, room] of Object.entries(trackRoom)) {
    trackIds[name] = (await ensureTrack(event.id, name, roomIds[room], db, dryRun)).id;
  }

  const stats = { created: 0, updated: 0 };
  for (const s of source.sessions) {
    await importSessionRecord({
      prisma: db,
      session: s,
      event,
      isDryRun: dryRun,
      trackIds,
      roomIds,
      stats,
    });
  }
  console.log(`Sessions: +${stats.created} created, ~${stats.updated} updated, ${source.sessions.length} in source`);
  if (source.skipped?.length) {
    console.log(`Skipped (unscheduled/placeholder archive pages): ${source.skipped.join(', ')}`);
  }
}

async function importSponsors(eventSlug, roster, { replaceDemo = false } = {}) {
  const event = await getTargetEvent(eventSlug);
  console.log(`\n═══ Sponsors → "${event.name}" (${roster.length} in source)`);

  // Whole-roster provenance validation BEFORE any mutation, including the
  // demo unlink below: a refusal must not leave demo links deleted (#1475).
  const guardedRoster = roster.map((sp) => {
    const tierName = sp.tier || 'Community Partner';
    const companyName = assertRealArchiveCompanyAllowed(sp.name, {
      sourcePath: "prisma/seed-data/ata-2025-import.json",
      label: tierName,
    });
    assertRequiredArchiveValue(companyName, {
      field: "Sponsor.companyName",
      sourcePath: "prisma/seed-data/ata-2025-import.json",
      label: tierName,
    });
    return { sp, tierName, companyName };
  });

  if (replaceDemo) {
    const demoLinks = await prisma.eventSponsor.findMany({
      where: {
        eventId: event.id,
        sponsor: { companyName: { in: DEMO_SPONSORS_2026 } },
        tier: { eventId: null }, // global seed tiers only — never event-scoped ones
      },
      include: { sponsor: true, tier: true },
    });
    for (const link of demoLinks) {
      console.log(
        `${isDryRun ? '[dry-run] would unlink' : '− unlinking'} demo sponsor ` +
          `${link.sponsor.companyName} (${link.tier.name}) from ${eventSlug}`
      );
      if (!isDryRun) await prisma.eventSponsor.delete({ where: { id: link.id } });
    }
  }

  let linked = 0;
  for (const { sp, tierName, companyName } of guardedRoster) {
    const tier = await ensureTier(event.id, tierName);
    let sponsor = await prisma.sponsor.findFirst({ where: { companyName } });
    if (!sponsor) {
      if (isDryRun) {
        console.log(`[dry-run] would create sponsor "${companyName}" (${tierName})`);
        continue;
      }
      sponsor = await prisma.sponsor.create({
        data: {
          companyName,
          website: sp.website || null,
          logoUrl: sp.logo || null,
          description: sp.description || null,
          // Historical import — no sponsor contact was part of the public
          // record; organizers fill these in if the sponsor returns.
          contactName: '',
          contactEmail: '',
        },
      });
    } else if (!isDryRun) {
      await prisma.sponsor.update({
        where: { id: sponsor.id },
        data: {
          website: sp.website || sponsor.website,
          logoUrl: sp.logo || sponsor.logoUrl,
          description: sp.description || sponsor.description,
        },
      });
    }
    if (isDryRun) continue;
    const existingLink = await prisma.eventSponsor.findFirst({
      where: { eventId: event.id, sponsorId: sponsor.id },
    });
    if (existingLink) {
      if (existingLink.tierId !== tier.id) {
        await prisma.eventSponsor.update({
          where: { id: existingLink.id },
          data: { tierId: tier.id, logoUrl: sp.logo || existingLink.logoUrl },
        });
      }
    } else {
      await prisma.eventSponsor.create({
        data: { eventId: event.id, sponsorId: sponsor.id, tierId: tier.id, logoUrl: sp.logo || null },
      });
      linked += 1;
    }
  }
  console.log(`Sponsors: ${linked} newly linked on ${eventSlug}`);
}

async function main() {
  prisma ??= createPrismaClient();
  let host = '';
  try {
    host = new URL(process.env.DATABASE_URL || '').hostname;
  } catch {
    // let Prisma surface the connection error
  }
  console.log(`Importing into ${host || '(unknown host)'}${isDryRun ? ' [dry run]' : ''}`);

  const source = loadSource();
  await importProgram(source);
  await importSponsors(EVENT_2025, source.sponsors2025);
  await importSponsors(EVENT_2026, source.sponsors2026, { replaceDemo: replaceDemoSponsors });
  console.log('\n✅ Done.');
}

const isMain = isMainModule(import.meta.url);
if (isMain) {
  prisma = createPrismaClient();
  main()
    .catch((err) => {
      console.error('❌ Import failed:', err.message || err);
      process.exitCode = 1;
    })
    .finally(() => prisma?.$disconnect());
}
