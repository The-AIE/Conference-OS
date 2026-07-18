/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * configure-all-things-ai-2027-venue.mjs
 *
 * Configures the "all-things-ai-2027" event (currently a dev/staging
 * seed placeholder imported into prod on 2026-07-17, see
 * import-all-things-ai-2027-event.mjs) to act as an experimentation
 * sandbox for event configuration:
 *
 *  1. Moves its dates to mirror the all-things-ai-2026 event's
 *     month/day AND time-of-day (2026-03-23T12:00:00Z ->
 *     2026-03-24T22:00:00Z) but in 2027. Per Mark: "replicate it with
 *     the same date as 2026 so we can start to experiment with
 *     configuring an event."
 *
 *  2. Reuses the existing Venue record for the Raleigh Convention
 *     Center (already present on prod, id cmrppagxh0000cb5rl4d0o5d6,
 *     already well-populated with real address/wifi/emergency-contact
 *     data from the original dev/staging seed) — does NOT overwrite
 *     its existing fields, only links it to the event (already
 *     linked) and adds Rooms.
 *
 *  3. Creates five Rooms under that Venue per Mark's explicit specs
 *     (capacities confirmed against
 *     https://www.raleighconvention.com/assets/doc/CAP-CHART-BALLROOM-af5d30f89f.pdf
 *     where possible; AB/302ABC/306ABC figures per Mark directly):
 *       - "Ballroom ABC" — MAIN_STAGE — capacity 3690 (theater, full
 *         combined Ballroom A+B+C) — keynotes and lightning talks
 *       - "Ballroom AB"  — WORKSHOP   — capacity 2440 (classroom) — Monday
 *       - "Ballroom C"   — WORKSHOP   — capacity 720  (classroom) — Monday
 *       - "302ABC"       — WORKSHOP   — capacity 420  — Monday classes
 *       - "306ABC"       — WORKSHOP   — capacity 426  — Monday classes
 *
 * Idempotent: Rooms upserted by (venueId, name). Only touches the
 * all-things-ai-2027 Event row (dates) and adds Rooms — no other
 * event, no destructive deletes, no Venue field overwrites.
 *
 * SAFETY: TARGET_DATABASE_URL must be passed explicitly by the caller
 * (no .env reading, no defaults) so this can never accidentally run
 * against the wrong database.
 *
 * Usage:
 *   TARGET_DATABASE_URL="<prod-url>" node configure-all-things-ai-2027-venue.mjs --dry-run
 *   TARGET_DATABASE_URL="<prod-url>" node configure-all-things-ai-2027-venue.mjs
 */

import { PrismaClient } from '@prisma/client';

const isDryRun = process.argv.includes('--dry-run');
const EVENT_SLUG = 'all-things-ai-2027';
const VENUE_ID = 'cmrppagxh0000cb5rl4d0o5d6'; // existing "Raleigh Convention Center" Venue row

const targetUrl = process.env.TARGET_DATABASE_URL;

if (!targetUrl) {
  console.error(
    '🛑 TARGET_DATABASE_URL must be set explicitly.\n' +
      '   This script never reads .env files and never assumes a default DB.'
  );
  process.exit(1);
}

const prisma = new PrismaClient({ datasources: { db: { url: targetUrl } } });

const ROOMS = [
  {
    name: 'Ballroom ABC',
    capacity: 3690, // theater-style, full combined Ballroom A+B+C (32,617 sq ft)
    roomType: 'MAIN_STAGE',
    notes:
      'Combined Ballroom A+B+C. Theater-style capacity 3,690 (banquet 1,960). Used for keynotes and lightning talks.',
  },
  {
    name: 'Ballroom AB',
    capacity: 2440,
    roomType: 'WORKSHOP',
    notes: 'Classroom-style setup. Monday classes capacity: 2,440 learners.',
  },
  {
    name: 'Ballroom C',
    capacity: 720,
    roomType: 'WORKSHOP',
    notes: 'Classroom-style setup. Monday classes capacity: 720 learners.',
  },
  {
    name: '302ABC',
    capacity: 420,
    roomType: 'WORKSHOP',
    notes: 'Monday classes/training capacity: 420 learners.',
  },
  {
    name: '306ABC',
    capacity: 426,
    roomType: 'WORKSHOP',
    notes: 'Monday classes/training capacity: 426 learners.',
  },
];

// Mirror all-things-ai-2026's exact stored startDate/endDate time-of-day,
// shifted forward one year (2026-03-23T12:00:00Z -> 2026-03-24T22:00:00Z).
const START_DATE = new Date('2027-03-23T12:00:00.000Z');
const END_DATE = new Date('2027-03-24T22:00:00.000Z');

async function main() {
  const event = await prisma.event.findUnique({ where: { slug: EVENT_SLUG } });
  if (!event) {
    console.error(`🛑 Event with slug "${EVENT_SLUG}" not found. Aborting.`);
    process.exit(1);
  }

  const venue = await prisma.venue.findUnique({ where: { id: VENUE_ID } });
  if (!venue) {
    console.error(`🛑 Venue ${VENUE_ID} not found. Aborting.`);
    process.exit(1);
  }

  console.log(`Found event: ${event.name} (${event.id})`);
  console.log(`  current status:   ${event.status}`);
  console.log(`  current dates:    ${event.startDate.toISOString()} -> ${event.endDate.toISOString()}`);
  console.log(`  current venueId:  ${event.venueId ?? '(none)'}`);
  console.log(`Found venue: ${venue.name}, ${venue.city} (${venue.id}) — leaving existing fields untouched`);
  console.log('');
  console.log(`Target dates: ${START_DATE.toISOString()} -> ${END_DATE.toISOString()}`);

  if (isDryRun) {
    console.log('\n--dry-run: no writes performed. Plan:');
    console.log('  Would upsert Rooms:', ROOMS.map((r) => `${r.name} (${r.roomType}, cap ${r.capacity})`));
    console.log(`  Would set Event.venueId=${venue.id} + dates on ${EVENT_SLUG}`);
    return;
  }

  for (const roomData of ROOMS) {
    const existing = await prisma.room.findFirst({
      where: { venueId: venue.id, name: roomData.name },
    });
    if (existing) {
      const updated = await prisma.room.update({
        where: { id: existing.id },
        data: {
          capacity: roomData.capacity,
          roomType: roomData.roomType,
          notes: roomData.notes,
        },
      });
      console.log(`  Updated Room "${updated.name}" (${updated.id}) — capacity ${updated.capacity}`);
    } else {
      const created = await prisma.room.create({
        data: { ...roomData, venueId: venue.id },
      });
      console.log(`  Created Room "${created.name}" (${created.id}) — capacity ${created.capacity}`);
    }
  }

  const updatedEvent = await prisma.event.update({
    where: { id: event.id },
    data: {
      venueId: venue.id,
      startDate: START_DATE,
      endDate: END_DATE,
    },
  });

  console.log('\nEvent updated:');
  console.log(`  venueId:   ${updatedEvent.venueId}`);
  console.log(`  startDate: ${updatedEvent.startDate.toISOString()}`);
  console.log(`  endDate:   ${updatedEvent.endDate.toISOString()}`);
}

main()
  .catch((e) => {
    console.error('🛑 Error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
