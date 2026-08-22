/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * seed-rcc-booths.ts
 *
 * Seeds the real Raleigh Convention Center sponsor booth inventory (#287,
 * the data-population child of #276's venue booth-layout model) from
 * prisma/seed-data/rcc-booth-inventory.csv (columns booth,floor,zone,status,
 * note — 86 booths total, derived from the venue's 2025 expo floor plan,
 * ATO-2025 branding stripped and re-verified before this file was added).
 *
 * Two layers, matching #276's model:
 *   1. VenueBoothLayout + VenueBooth — one reusable layout row per floor
 *      (3 = "Main Level", 4 = "Ballroom Level", matching the existing
 *      /public/venues/raleigh-convention-center/*.webp map images) on the
 *      venue this repo already has configured for the Raleigh Convention
 *      Center (see configure-all-things-ai-2027-venue.mjs).
 *   2. BoothSpace — instantiated onto the all-things-ai-2027 event's
 *      sellable inventory, one row per active booth, provenance-linked back
 *      to its VenueBooth via sourceVenueBoothId (the field #276 added for
 *      exactly this purpose).
 *
 * SIZE DATA: the source CSV has no booth dimensions (booth/floor/zone/
 * status/note only — the cleaned floor-plan PDF is a visual reference, not
 * itself parsed for geometry this pass). sizeLabel uses '10x10', this
 * repo's own existing fallback for an unknown booth size (see
 * src/lib/venue-booth-layout.ts's planVenueBoothInstantiation, which already
 * falls back to the same value) — not a real measurement. Fine for a
 * structural reference seed; correct once real dimensions exist. No
 * geometry (x/y/w/h) is set for the same reason.
 *
 * RETIRED BOOTHS (89-92, status "retired-prior-vintage" in the CSV): NEITHER
 * VenueBooth NOR BoothSpace has a retired/archived concept today (BoothStatus
 * is AVAILABLE | HELD | ASSIGNED | BLOCKED — none of those mean "doesn't
 * exist"), so this script deliberately does not create rows for them at
 * either layer. Their numbering is preserved only in the source CSV and in
 * this file's own log output. See the #287 follow-up issue this PR files.
 *
 * IDEMPOTENT / NON-DESTRUCTIVE: every write is create-only (no update, no
 * delete) — a layout, venue booth, or booth space that already exists by its
 * natural key is left untouched and reported as "reused"/"skipped". Safe to
 * re-run any number of times.
 *
 * Dry-run by default (house convention — see docs/runbooks/
 * release-manager-protocol.md: "All mutating scripts default to dry-run
 * unless --apply is passed."); pass --apply to write.
 *
 * SAFETY GUARDS (added after cross-vendor review found the naive version
 * didn't fail closed on a wrong target):
 *   - If DATABASE_URL resolves to the protected production host, --apply
 *     refuses to run unless --i-know-this-is-production is also passed —
 *     mirrors this repo's existing protected-host convention
 *     (scripts/database-env-guard.mjs) rather than inventing a new one.
 *   - The resolved venue's name must match --venue-name (default "Raleigh
 *     Convention Center") — an unrelated --event-slug can no longer
 *     silently write RCC inventory onto a different venue.
 *   - If a floor's layout already exists and already has VenueBooth rows
 *     whose booth numbers aren't in this CSV (e.g. prisma/seed.ts's own
 *     placeholder "B-101"/"M-101"-style dev-seed booths on the same
 *     layout names), this script refuses to mix real and placeholder
 *     inventory and aborts with the conflicting numbers listed.
 *
 * Usage:
 *   npx tsx scripts/seed-rcc-booths.ts                # dry run, no writes
 *   npx tsx scripts/seed-rcc-booths.ts --apply         # writes
 *   npx tsx scripts/seed-rcc-booths.ts --apply --event-slug=some-other-event
 *   npx tsx scripts/seed-rcc-booths.ts --apply --i-know-this-is-production
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPrismaClient } from '@/lib/prisma-factory';
import { isProductionDatabaseHost } from './database-env-guard.mjs';
import { makeSeedBatch } from './seed-batch';
import {
  activeRccBoothRows,
  groupRccBoothsByFloor,
  parseRccBoothCsv,
  rccBoothNotes,
  retiredRccBoothRows,
} from '@/lib/rcc-booth-seed';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CSV_PATH = path.join(__dirname, '..', 'prisma', 'seed-data', 'rcc-booth-inventory.csv');

const DEFAULT_EVENT_SLUG = 'all-things-ai-2027';
const DEFAULT_VENUE_NAME = 'Raleigh Convention Center';
/** Real dimensions unknown for this pass — see file header. */
const UNKNOWN_SIZE_LABEL = '10x10';

/** Floor -> venue-level layout. Matches the two map images already committed. */
const FLOOR_LAYOUTS: Record<number, { name: string; floorPlanUrl: string }> = {
  3: { name: 'Main Level', floorPlanUrl: '/venues/raleigh-convention-center/main-level.webp' },
  4: { name: 'Ballroom Level', floorPlanUrl: '/venues/raleigh-convention-center/ballroom-level.webp' },
};

function parseArgs(argv: string[]) {
  const apply = argv.includes('--apply');
  const iKnowThisIsProduction = argv.includes('--i-know-this-is-production');
  const slugArg = argv.find((a) => a.startsWith('--event-slug='));
  const eventSlug = slugArg ? slugArg.slice('--event-slug='.length) : DEFAULT_EVENT_SLUG;
  const venueNameArg = argv.find((a) => a.startsWith('--venue-name='));
  const venueName = venueNameArg ? venueNameArg.slice('--venue-name='.length) : DEFAULT_VENUE_NAME;
  return { apply, iKnowThisIsProduction, eventSlug, venueName };
}

async function main() {
  const { apply, iKnowThisIsProduction, eventSlug, venueName } = parseArgs(process.argv.slice(2));

  let host = '';
  try {
    host = new URL(process.env.DATABASE_URL || '').hostname;
  } catch {
    // let Prisma surface the connection error below
  }
  const seedBatch = makeSeedBatch('seed-rcc-booths');
  console.log(`Target DB host: ${host || '(unknown — check DATABASE_URL)'}`);
  console.log(`Target event:   ${eventSlug}`);
  console.log(`Target venue:   ${venueName}`);
  console.log(apply ? 'Mode: APPLY (writes enabled)' : 'Mode: DRY RUN (no writes — pass --apply to write)');
  console.log(
    `seedBatch: ${seedBatch} (this script does not stamp Event/Session/SessionSpeaker/TicketType/Sponsor/FaqItem)`
  );
  console.log('');

  if (apply && isProductionDatabaseHost(process.env.DATABASE_URL) && !iKnowThisIsProduction) {
    console.error(
      `🛑 DATABASE_URL resolves to the protected production host (${host}). Refusing to --apply ` +
        'without --i-know-this-is-production. This is intentional — see the PR for #287: pulling ' +
        'production credentials into a shared local env is avoided by default; pass this flag only ' +
        'when you deliberately sourced a real production DATABASE_URL for this one run.'
    );
    process.exitCode = 1;
    return;
  }

  const csvText = fs.readFileSync(CSV_PATH, 'utf-8');
  const { rows, malformed } = parseRccBoothCsv(csvText);

  if (malformed.length > 0) {
    console.error(`🛑 ${malformed.length} malformed row(s) in ${CSV_PATH}:`);
    for (const m of malformed) {
      console.error(`   line ${m.lineNumber}: ${m.reason}`);
    }
    console.error('Aborting — fix the CSV before seeding.');
    process.exitCode = 1;
    return;
  }

  const active = activeRccBoothRows(rows);
  const retired = retiredRccBoothRows(rows);
  console.log(`Parsed ${rows.length} booths from CSV: ${active.length} active, ${retired.length} retired.`);
  if (retired.length > 0) {
    console.log(
      `  Retired (not seeded at either layer — no retired/archived concept exists on ` +
        `VenueBooth/BoothSpace yet): ${retired.map((r) => r.boothNumber).join(', ')}`
    );
  }

  const byFloor = groupRccBoothsByFloor(active);
  for (const floor of byFloor.keys()) {
    if (!FLOOR_LAYOUTS[floor]) {
      console.error(`🛑 No known layout mapping for floor ${floor}. Aborting.`);
      process.exitCode = 1;
      return;
    }
  }

  const prisma = createPrismaClient();
  try {
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, name: true, venueId: true },
    });
    if (!event) {
      console.error(`🛑 Event "${eventSlug}" not found. Aborting.`);
      process.exitCode = 1;
      return;
    }
    if (!event.venueId) {
      console.error(
        `🛑 Event "${eventSlug}" has no venue assigned. Run configure-all-things-ai-2027-venue.mjs ` +
          'first, or assign the Raleigh Convention Center venue before seeding booths.'
      );
      process.exitCode = 1;
      return;
    }

    const venue = await prisma.venue.findUnique({ where: { id: event.venueId } });
    if (!venue) {
      console.error(`🛑 Venue ${event.venueId} not found. Aborting.`);
      process.exitCode = 1;
      return;
    }
    if (venue.name.trim().toLowerCase() !== venueName.trim().toLowerCase()) {
      console.error(
        `🛑 Event "${eventSlug}"'s venue is "${venue.name}", not "${venueName}". Refusing to seed RCC ` +
          'booth data onto an unrelated venue. Pass --venue-name=<actual name> only if you deliberately ' +
          'want that (e.g. testing against a differently-named venue row).'
      );
      process.exitCode = 1;
      return;
    }
    console.log(`Event: ${event.name} (${event.id}) — venue: ${venue.name} (${venue.id})`);
    console.log('');

    let layoutsCreated = 0;
    let layoutsReused = 0;
    let venueBoothsCreated = 0;
    let venueBoothsReused = 0;
    let boothSpacesCreated = 0;
    let boothSpacesSkipped = 0;

    for (const [floor, floorRows] of [...byFloor.entries()].sort((a, b) => a[0] - b[0])) {
      const layoutSpec = FLOOR_LAYOUTS[floor]!;
      console.log(`Floor ${floor} -> layout "${layoutSpec.name}" (${floorRows.length} active booths)`);

      let layout = await prisma.venueBoothLayout.findFirst({
        where: { venueId: venue.id, name: layoutSpec.name },
      });
      if (layout) {
        layoutsReused += 1;
        console.log(`  Layout "${layout.name}" already exists (${layout.id}) — reusing, not overwriting.`);

        // Fail loudly rather than silently mixing real RCC inventory with
        // an unrelated seed's placeholder booths on the same layout name
        // (e.g. prisma/seed.ts's dev-bootstrap "B-101"/"M-101"-style rows).
        const csvBoothNumbers = new Set(floorRows.map((r) => r.boothNumber));
        const existingBooths = await prisma.venueBooth.findMany({
          where: { layoutId: layout.id },
          select: { boothNumber: true },
        });
        const foreign = existingBooths
          .map((b) => b.boothNumber)
          .filter((n) => !csvBoothNumbers.has(n));
        if (foreign.length > 0) {
          console.error(
            `🛑 Layout "${layout.name}" (${layout.id}) already has ${foreign.length} venue booth(s) ` +
              `not in this CSV: ${foreign.slice(0, 10).join(', ')}${foreign.length > 10 ? ', …' : ''}. ` +
              'Refusing to mix real RCC inventory with unrelated/placeholder booths on the same layout ' +
              '— resolve the collision manually (e.g. remove the placeholder rows) before re-running.'
          );
          process.exitCode = 1;
          return;
        }
      } else {
        layoutsCreated += 1;
        if (apply) {
          layout = await prisma.venueBoothLayout.create({
            data: {
              venueId: venue.id,
              name: layoutSpec.name,
              floorPlanUrl: layoutSpec.floorPlanUrl,
              displayOrder: floor,
            },
          });
          console.log(`  Created layout "${layout.name}" (${layout.id}).`);
        } else {
          console.log(`  Would create layout "${layoutSpec.name}" (floorPlanUrl: ${layoutSpec.floorPlanUrl}).`);
        }
      }

      let displayOrder = 0;
      for (const row of floorRows) {
        const layoutId = layout?.id ?? null;

        let venueBooth = layoutId
          ? await prisma.venueBooth.findUnique({
              where: { layoutId_boothNumber: { layoutId, boothNumber: row.boothNumber } },
            })
          : null;

        if (venueBooth) {
          venueBoothsReused += 1;
        } else {
          venueBoothsCreated += 1;
          if (apply && layoutId) {
            venueBooth = await prisma.venueBooth.create({
              data: {
                layoutId,
                boothNumber: row.boothNumber,
                sizeLabel: UNKNOWN_SIZE_LABEL,
                displayOrder,
              },
            });
          } else {
            console.log(`    Would create VenueBooth #${row.boothNumber} (displayOrder ${displayOrder}).`);
          }
        }
        displayOrder += 1;

        const existingBoothSpace = await prisma.boothSpace.findUnique({
          where: { eventId_boothNumber: { eventId: event.id, boothNumber: row.boothNumber } },
        });
        if (existingBoothSpace) {
          boothSpacesSkipped += 1;
          continue;
        }

        boothSpacesCreated += 1;
        if (apply && venueBooth) {
          await prisma.boothSpace.create({
            data: {
              eventId: event.id,
              boothNumber: row.boothNumber,
              sizeLabel: UNKNOWN_SIZE_LABEL,
              mapUrl: layoutSpec.floorPlanUrl,
              notes: rccBoothNotes(row),
              sourceVenueBoothId: venueBooth.id,
            },
          });
        } else if (!apply) {
          console.log(`    Would create BoothSpace #${row.boothNumber} on ${eventSlug}.`);
        }
      }
    }

    console.log('');
    console.log('Summary:');
    console.log(`  VenueBoothLayout: ${layoutsCreated} ${apply ? 'created' : 'to create'}, ${layoutsReused} reused`);
    console.log(`  VenueBooth:       ${venueBoothsCreated} ${apply ? 'created' : 'to create'}, ${venueBoothsReused} reused`);
    console.log(`  BoothSpace:       ${boothSpacesCreated} ${apply ? 'created' : 'to create'}, ${boothSpacesSkipped} already present (skipped)`);
    if (!apply) {
      console.log('\nDry run only — re-run with --apply to write.');
    } else {
      console.log('\n✅ Done.');
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error('❌ Seed failed:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
