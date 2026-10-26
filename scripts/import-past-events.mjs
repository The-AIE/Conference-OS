#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * import-past-events.mjs
 *
 * Upserts fictional or operator-supplied past events into the archive at
 * /events. prisma/seed-data/past-events.json in this tree is a fictional
 * Example Conf sample, not a sourced history.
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
 * Each entry needs name, slug, startDate, and endDate as non-empty
 * strings. startDate and endDate must parse to dates, and startDate
 * must be on or before endDate. A missing field, a non-string, a bad
 * date, a reversed range, a non-array document, or unreadable JSON
 * throws and the process exits non-zero before a dry run can report
 * success. An empty array is a valid import of nothing.
 *
 * PAST_EVENTS_PATH, when set to a non-empty path, replaces the default
 * JSON file. Tests use it to feed a malformed document.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createPrismaClient } from "./lib/prisma-client.mjs";
import { isMainModule } from "./lib/is-main.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATA_PATH = path.join(__dirname, '..', 'prisma', 'seed-data', 'past-events.json');
const isDryRun = process.argv.includes('--dry-run');

const REQUIRED_STRING_FIELDS = ['name', 'slug', 'startDate', 'endDate'];

function requireNonEmptyString(entry, key) {
  const value = entry[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(
      `past-events.json entry is missing name, slug, startDate, or endDate (${key} must be a non-empty string): ${JSON.stringify(entry)}`
    );
  }
  return value;
}

function parsePastEventDate(value, field, entry) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error(
      `past-events.json entry has invalid ${field} (not a date): ${JSON.stringify(entry)}`
    );
  }
  return date;
}

/**
 * Resolve the JSON path. An empty override is ignored so a blank env
 * var cannot point the importer at the current directory.
 */
export function pastEventsDataPath(env = process.env) {
  const override = env.PAST_EVENTS_PATH;
  if (typeof override === 'string' && override.trim() !== '') {
    return path.resolve(override);
  }
  return DEFAULT_DATA_PATH;
}

export function requirePastEventEntry(entry) {
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`past-events.json entry is not an object: ${JSON.stringify(entry)}`);
  }
  for (const key of REQUIRED_STRING_FIELDS) {
    requireNonEmptyString(entry, key);
  }
  const start = parsePastEventDate(entry.startDate, 'startDate', entry);
  const end = parsePastEventDate(entry.endDate, 'endDate', entry);
  if (start.getTime() > end.getTime()) {
    throw new Error(
      `past-events.json entry startDate is after endDate: ${JSON.stringify(entry)}`
    );
  }
}

/**
 * Whole document. A non-array throws. Every row is checked before the
 * caller writes, so one bad row refuses the file.
 */
export function requirePastEventsDocument(value) {
  if (!Array.isArray(value)) {
    throw new Error('past-events.json must be a JSON array');
  }
  for (const entry of value) requirePastEventEntry(entry);
  return value;
}

async function main() {
  const url = process.env.DATABASE_URL || '';
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch {
    // fall through — a missing or unusable URL is reported when the client is built
  }
  console.log(`📚 Importing past events into ${host || '(unknown host)'}${isDryRun ? ' [dry run]' : ''}...\n`);

  const raw = fs.readFileSync(pastEventsDataPath(), 'utf-8');
  const pastEvents = JSON.parse(raw);
  // Refuse the whole file before any write. A later bad row must not
  // leave the earlier rows committed.
  requirePastEventsDocument(pastEvents);

  for (const entry of pastEvents) {
    console.log(`— ${entry.name} (${entry.slug})`);
    if (entry.source) console.log(`  source: ${entry.source}`);
  }

  if (isDryRun) {
    console.log('\n✅ Dry run complete — no changes written.');
    return;
  }

  const prisma = createPrismaClient();
  try {
    for (const entry of pastEvents) {
      const { name, slug, description, startDate, endDate, websiteUrl, venue } = entry;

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
      `\n✅ Imported ${pastEvents.length} historical event(s). They'll appear in the /events archive.`
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error('❌ Import failed:', err);
    process.exitCode = 1;
  });
}
