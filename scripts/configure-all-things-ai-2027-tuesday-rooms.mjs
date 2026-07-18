/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * configure-all-things-ai-2027-tuesday-rooms.mjs
 *
 * Follow-up to configure-all-things-ai-2027-venue.mjs. Adds Tuesday's
 * airwalled Ballroom configuration and additional classroom meeting
 * rooms to the existing Raleigh Convention Center Venue
 * (cmrppagxh0000cb5rl4d0o5d6), and corrects one capacity figure.
 *
 * All numbers verified against the official Raleigh Convention Center
 * capacity charts (Ballroom Capacity Chart + Main Lobby + Meeting
 * Space Capacity Chart, provided directly by Mark):
 *
 *  CORRECTION: the existing "Ballroom AB" Room was created with
 *  classroom capacity 2440 — that figure is actually BALLROOM ABC's
 *  classroom capacity per the official chart. BALLROOM AB's real
 *  classroom capacity is 1720. Fixing it here.
 *
 *  RENAME: the existing "Ballroom C" Room (classroom, 720, used
 *  Monday) is renamed to "Ballroom C (Classroom)" to disambiguate
 *  from the new Tuesday theatre configuration of the same physical
 *  room (airwalls inserted into Ballroom ABC to make it three
 *  separate rooms for speaker sessions).
 *
 *  NEW — Tuesday airwalled Ballroom, theatre style, for speakers:
 *    - "Ballroom A"          — BREAKOUT — theatre 1152
 *    - "Ballroom B"          — BREAKOUT — theatre 1440
 *    - "Ballroom C (Theatre)"— BREAKOUT — theatre 1102
 *
 *  NEW — additional classroom meeting rooms (302 ABC and 306 ABC
 *  already exist from the prior script and match the official chart
 *  exactly, so they're left alone):
 *    - "303" — WORKSHOP — classroom 114
 *    - "304" — WORKSHOP — classroom 159
 *
 * Idempotent: everything upserted by (venueId, name) except the
 * "Ballroom C" -> "Ballroom C (Classroom)" rename, which is a
 * one-time targeted update (safe to re-run — no-ops once renamed).
 *
 * SAFETY: TARGET_DATABASE_URL must be passed explicitly by the caller
 * (no .env reading, no defaults) so this can never accidentally run
 * against the wrong database.
 *
 * Usage:
 *   TARGET_DATABASE_URL="<prod-url>" node configure-all-things-ai-2027-tuesday-rooms.mjs --dry-run
 *   TARGET_DATABASE_URL="<prod-url>" node configure-all-things-ai-2027-tuesday-rooms.mjs
 */

import { PrismaClient } from '@prisma/client';

const isDryRun = process.argv.includes('--dry-run');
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

const NEW_ROOMS = [
  {
    name: 'Ballroom A',
    capacity: 1152,
    roomType: 'BREAKOUT',
    notes: 'Airwalled from Ballroom ABC. Theatre-style capacity 1,152. Tuesday speaker sessions.',
  },
  {
    name: 'Ballroom B',
    capacity: 1440,
    roomType: 'BREAKOUT',
    notes: 'Airwalled from Ballroom ABC. Theatre-style capacity 1,440. Tuesday speaker sessions.',
  },
  {
    name: 'Ballroom C (Theatre)',
    capacity: 1102,
    roomType: 'BREAKOUT',
    notes: 'Airwalled from Ballroom ABC. Theatre-style capacity 1,102. Tuesday speaker sessions.',
  },
  {
    name: '303',
    capacity: 114,
    roomType: 'WORKSHOP',
    notes: 'Classroom-style capacity 114.',
  },
  {
    name: '304',
    capacity: 159,
    roomType: 'WORKSHOP',
    notes: 'Classroom-style capacity 159.',
  },
];

async function main() {
  const venue = await prisma.venue.findUnique({ where: { id: VENUE_ID } });
  if (!venue) {
    console.error(`🛑 Venue ${VENUE_ID} not found. Aborting.`);
    process.exit(1);
  }
  console.log(`Venue: ${venue.name}, ${venue.city} (${venue.id})`);

  const existingAB = await prisma.room.findFirst({ where: { venueId: venue.id, name: 'Ballroom AB' } });
  const existingC = await prisma.room.findFirst({ where: { venueId: venue.id, name: 'Ballroom C' } });

  console.log('\nCurrent state:');
  console.log(
    existingAB
      ? `  Ballroom AB: capacity ${existingAB.capacity} (will correct to 1720)`
      : '  Ballroom AB: NOT FOUND'
  );
  console.log(
    existingC
      ? `  Ballroom C: capacity ${existingC.capacity} (will rename to "Ballroom C (Classroom)")`
      : '  Ballroom C: NOT FOUND'
  );

  if (isDryRun) {
    console.log('\n--dry-run: no writes performed. Plan:');
    console.log('  Would upsert new Rooms:', NEW_ROOMS.map((r) => `${r.name} (${r.roomType}, cap ${r.capacity})`));
    if (existingAB) console.log(`  Would update "Ballroom AB" capacity: ${existingAB.capacity} -> 1720`);
    if (existingC) console.log('  Would rename "Ballroom C" -> "Ballroom C (Classroom)"');
    return;
  }

  if (existingAB) {
    const updated = await prisma.room.update({
      where: { id: existingAB.id },
      data: {
        capacity: 1720,
        notes: 'Airwalled from Ballroom ABC. Classroom-style capacity 1,720 (corrected from 2,440, which was actually the ABC-combined figure).',
      },
    });
    console.log(`\nCorrected "Ballroom AB" (${updated.id}) capacity -> ${updated.capacity}`);
  }

  if (existingC) {
    const renamed = await prisma.room.update({
      where: { id: existingC.id },
      data: {
        name: 'Ballroom C (Classroom)',
        notes: 'Classroom-style setup. Monday classes capacity: 720 learners.',
      },
    });
    console.log(`Renamed "Ballroom C" -> "${renamed.name}" (${renamed.id})`);
  }

  for (const roomData of NEW_ROOMS) {
    const existing = await prisma.room.findFirst({ where: { venueId: venue.id, name: roomData.name } });
    if (existing) {
      const updated = await prisma.room.update({
        where: { id: existing.id },
        data: { capacity: roomData.capacity, roomType: roomData.roomType, notes: roomData.notes },
      });
      console.log(`  Updated Room "${updated.name}" (${updated.id}) — capacity ${updated.capacity}`);
    } else {
      const created = await prisma.room.create({ data: { ...roomData, venueId: venue.id } });
      console.log(`  Created Room "${created.name}" (${created.id}) — capacity ${created.capacity}`);
    }
  }

  const allRooms = await prisma.room.findMany({ where: { venueId: venue.id }, orderBy: { name: 'asc' } });
  console.log('\nFinal room list for venue:');
  allRooms.forEach((r) => console.log(`  - ${r.name} (${r.roomType}) cap ${r.capacity}`));
}

main()
  .catch((e) => {
    console.error('🛑 Error:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
