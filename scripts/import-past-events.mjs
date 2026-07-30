#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * import-past-events.mjs
 *
 * Assimilates conferences/meetups that happened BEFORE this platform
 * existed into the archive at /events — so All Things AI's full history
 * shows up in one place, not just the events ConferenceOS itself ran.
 *
 * Unlike prisma/seed.ts, this script is NON-DESTRUCTIVE: it only
 * upserts by slug (create if missing, refresh fields if present) and
 * never deletes anything. Safe to re-run any time you add a new entry
 * to prisma/seed-data/past-events.json.
 *
 * Each imported event is created with status COMPLETED and no
 * sessions/registrations — the /events archive card detects that
 * ("no ConferenceOS activity + has a websiteUrl") and links out to the
 * original recap/listing instead of into an empty in-app event page.
 *
 * Usage:
 *   node scripts/import-past-events.mjs             # import everything in past-events.json
 *   node scripts/import-past-events.mjs --dry-run    # print what would happen, write nothing
 *
 * To add another historical event, append an entry to
 * prisma/seed-data/past-events.json with real, sourced info (name, slug,
 * description, startDate, endDate, websiteUrl, venue, source) — don't
 * invent numbers or dates that can't be traced back to a real listing.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createPrismaClient } from "./lib/prisma-client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_PATH = path.join(__dirname, '..', 'prisma', 'seed-data', 'past-events.json');
const isDryRun = process.argv.includes('--dry-run');

const prisma = createPrismaClient();

async function main() {
  const url = process.env.DATABASE_URL || '';
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    // fall through — let Prisma's own connection error surface it
  }
  console.log(`📚 Importing past events into ${host || '(unknown host)'}${isDryRun ? ' [dry run]' : ''}...\n`);

  const raw = fs.readFileSync(DATA_PATH, 'utf-8');
  const pastEvents = JSON.parse(raw);

  for (const entry of pastEvents) {
    const { name, slug, description, startDate, endDate, websiteUrl, venue, source } = entry;

    if (!name || !slug || !startDate || !endDate) {
      console.warn(`⚠️  Skipping entry missing required fields: ${JSON.stringify(entry)}`);
      continue;
    }

    console.log(`— ${name} (${slug})`);
    if (source) console.log(`  source: ${source}`);

    if (isDryRun) {
      continue;
    }

    let venueId;
    if (venue) {
      const existingVenue = await prisma.venue.findFirst({
        where: { name: venue.name, city: venue.city },
      });
      const savedVenue = existingVenue
        ? existingVenue
        : await prisma.venue.create({
            data: {
              name: venue.name,
              address: venue.address,
              city: venue.city,
              state: venue.state,
              zip: venue.zip,
            },
          });
      venueId = savedVenue.id;
    }

    await prisma.event.upsert({
      where: { slug },
      update: {
        name,
        description,
        startDate: new Date(startDate),
        endDate: new Date(endDate),
        websiteUrl,
        venueId,
        status: 'COMPLETED',
        scheduleStatus: 'PUBLISHED',
        schedulePublishedAt: new Date(endDate),
      },
      create: {
        name,
        slug,
        description,
        startDate: new Date(startDate),
        endDate: new Date(endDate),
        websiteUrl,
        venueId,
        status: 'COMPLETED',
        scheduleStatus: 'PUBLISHED',
        schedulePublishedAt: new Date(endDate),
      },
    });
  }

  console.log(
    isDryRun
      ? '\n✅ Dry run complete — no changes written.'
      : `\n✅ Imported ${pastEvents.length} historical event(s). They'll appear in the /events archive.`
  );
}

main()
  .catch((err) => {
    console.error('❌ Import failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
