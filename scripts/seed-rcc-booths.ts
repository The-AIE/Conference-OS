/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/*
 * seed-rcc-booths.ts
 *
 * Seeds the real Raleigh Convention Center sponsor booth inventory (#287,
 * the data-population child of #276's venue booth-layout model) from
 * prisma/seed-data/rcc-booth-inventory.csv (columns booth,floor,zone,status,
 * note — 86 booths total, a sample inventory for the committed floor-plan
 * assets under public/venues/raleigh-convention-center/).
 *
 * Two layers, matching #276's model:
 *   1. VenueBoothLayout + VenueBooth — one reusable layout row per floor
 *      (3 = "Main Level", 4 = "Ballroom Level", matching the existing
 *      /public/venues/raleigh-convention-center/*.webp map images) on the
 *      venue named by --venue-name (default "Raleigh Convention Center",
 *      because the committed floor-plan assets and CSV belong to that venue).
 *   2. BoothSpace — instantiated onto the event named by --event-slug,
 *      provenance-linked back to its VenueBooth via sourceVenueBoothId.
 *      Active CSV rows become AVAILABLE; retired-prior-vintage rows
 *      (booths 89-92) become RETIRED so the numbering exists in the DB.
 *
 * SIZE DATA: the source CSV has no booth dimensions (booth/floor/zone/
 * status/note only — the cleaned floor-plan PDF is a visual reference, not
 * itself parsed for geometry this pass). sizeLabel uses '10x10', this
 * repo's own existing fallback for an unknown booth size (see
 * src/lib/venue-booth-layout.ts's planVenueBoothInstantiation, which already
 * falls back to the same value) — not a real measurement. Gap 1 (real
 * size data) is out of scope for #992; re-runs do not rewrite sizeLabel.
 *
 * RETIRED BOOTHS (89-92, status "retired-prior-vintage" in the CSV): seeded
 * as VenueBooth.archived = true and BoothSpace.status = RETIRED. Archived
 * templates are hard-excluded from future event instantiation.
 *
 * IDEMPOTENT: re-runs create missing rows and may archive / set RETIRED
 * plus geometry when a geometry payload is supplied. Archive is monotonic
 * (seed never unarchives an organizer-archived template). Live assignment
 * status on an active booth is never clobbered. Retiring a HELD/ASSIGNED
 * or sponsor-linked BoothSpace is a reported conflict: that row is left
 * unchanged, other rows still apply, and --apply exits non-zero.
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
 *   npx tsx scripts/seed-rcc-booths.ts --event-slug=<slug>
 *   npx tsx scripts/seed-rcc-booths.ts --event-slug=<slug> --apply
 *   npx tsx scripts/seed-rcc-booths.ts --event-slug=<slug> --apply --i-know-this-is-production
 *
 * --event-slug is required. A missing or malformed slug exits 1 before
 * any database write. There is no default event.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Prisma } from '@prisma/client';
import { createPrismaClient } from '@/lib/prisma-factory';
import {
  DISPOSABLE_STAMP_HINT,
  overriddenByDisposableStamp,
  type DisposableStampClient,
} from '@/lib/disposable-database-stamp';
import { isProductionDatabaseHost } from './database-env-guard.mjs';
import { makeSeedBatch } from './seed-batch';
import { isMainModule } from './lib/is-main.mjs';
import {
  activeRccBoothRows,
  applyBoothSpaceRetirementWrite,
  desiredRccBooth,
  groupRccBoothsByFloor,
  parseRccBoothCsv,
  planBoothSpaceSeedWrite,
  planVenueBoothSeedWrite,
  rccBoothNotes,
  RCC_UNKNOWN_SIZE_LABEL,
  retiredRccBoothRows,
} from '@/lib/rcc-booth-seed';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CSV_PATH = path.join(__dirname, '..', 'prisma', 'seed-data', 'rcc-booth-inventory.csv');

const EVENT_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DEFAULT_VENUE_NAME = 'Raleigh Convention Center';

/**
 * Event slug from argv. Missing, blank, and non-slug values throw.
 * There is no default event.
 */
export function eventSlugFromArgv(argv: readonly string[]): string {
  const slugArg = argv.find((arg) => arg.startsWith('--event-slug='));
  const eventSlug = slugArg ? slugArg.slice('--event-slug='.length).trim() : '';
  if (!EVENT_SLUG_RE.test(eventSlug)) {
    throw new Error('--event-slug is not configured');
  }
  return eventSlug;
}

/** Floor -> venue-level layout. Matches the two map images already committed. */
const FLOOR_LAYOUTS: Record<number, { name: string; floorPlanUrl: string }> = {
  3: { name: 'Main Level', floorPlanUrl: '/venues/raleigh-convention-center/main-level.webp' },
  4: { name: 'Ballroom Level', floorPlanUrl: '/venues/raleigh-convention-center/ballroom-level.webp' },
};

function jsonWrite(value: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (value === null || value === undefined) return Prisma.JsonNull;
  return value as Prisma.InputJsonValue;
}

function parseArgs(argv: readonly string[]) {
  const apply = argv.includes('--apply');
  const iKnowThisIsProduction = argv.includes('--i-know-this-is-production');
  const eventSlug = eventSlugFromArgv(argv);
  const venueNameArg = argv.find((a) => a.startsWith('--venue-name='));
  const venueName = venueNameArg ? venueNameArg.slice('--venue-name='.length) : DEFAULT_VENUE_NAME;
  return { apply, iKnowThisIsProduction, eventSlug, venueName };
}

type RccPrisma = ReturnType<typeof createPrismaClient>;

/** Injected inputs for unit tests. Defaults preserve the CLI. */
export type RunSeedRccBoothsOptions = {
  argv?: readonly string[];
  env?: Record<string, string | undefined>;
  createPrisma?: () => RccPrisma;
  log?: (message: string) => void;
  error?: (message: string) => void;
};

/**
 * Seed RCC booth inventory for one event.
 *
 * Returns the process exit code. The CLI assigns a non-zero code to
 * `process.exitCode`. A client is constructed only once this run needs one,
 * and any client created is disconnected on the way out.
 */
export async function runSeedRccBooths(
  options: RunSeedRccBoothsOptions = {},
): Promise<number> {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const log = options.log ?? ((message: string) => console.log(message));
  const error = options.error ?? ((message: string) => console.error(message));
  const { apply, iKnowThisIsProduction, eventSlug, venueName } = parseArgs(argv);
  const databaseUrl = env.DATABASE_URL;
  const createPrisma = options.createPrisma ?? (() => createPrismaClient(databaseUrl));
  let client: RccPrisma | null = null;
  let exitCode = 0;

  try {
  let host = '';
  try {
    host = new URL(databaseUrl || '').hostname;
  } catch {
    // let Prisma surface the connection error below
  }
  const seedBatch = makeSeedBatch('seed-rcc-booths');
  log(`Target DB host: ${host || '(unknown — check DATABASE_URL)'}`);
  log(`Target event:   ${eventSlug}`);
  log(`Target venue:   ${venueName}`);
  log(apply ? 'Mode: APPLY (writes enabled)' : 'Mode: DRY RUN (no writes — pass --apply to write)');
  log(
    `seedBatch: ${seedBatch} (this script does not stamp Event/Session/SessionSpeaker/TicketType/Sponsor/FaqItem)`
  );
  log('');

  if (apply && isProductionDatabaseHost(databaseUrl) && !iKnowThisIsProduction) {
    // The helper calls this factory only after the target is eligible.
    // A protected, malformed, ambiguous, null-target, or hostaddr URL
    // returns before the factory, and the helper does not disconnect.
    const allowed = await overriddenByDisposableStamp(
      databaseUrl,
      () => {
        if (!client) client = createPrisma();
        return client as unknown as DisposableStampClient;
      },
      log,
    );
    if (!allowed) {
      error(
        `🛑 DATABASE_URL resolves to the protected production host (${host}). Refusing to --apply ` +
          'without --i-know-this-is-production. This is intentional — see the PR for #287: pulling ' +
          'production credentials into a shared local env is avoided by default; pass this flag only ' +
          'when you deliberately sourced a real production DATABASE_URL for this one run.\n' +
          DISPOSABLE_STAMP_HINT,
      );
      return 1;
    }
  }

  const csvText = fs.readFileSync(CSV_PATH, 'utf-8');
  const { rows, malformed } = parseRccBoothCsv(csvText);

  if (malformed.length > 0) {
    error(`🛑 ${malformed.length} malformed row(s) in ${CSV_PATH}:`);
    for (const m of malformed) {
      error(`   line ${m.lineNumber}: ${m.reason}`);
    }
    error('Aborting — fix the CSV before seeding.');
    return 1;
  }

  const active = activeRccBoothRows(rows);
  const retired = retiredRccBoothRows(rows);
  log(`Parsed ${rows.length} booths from CSV: ${active.length} active, ${retired.length} retired.`);
  if (retired.length > 0) {
    log(
      `  Retired (VenueBooth.archived + BoothSpace RETIRED): ${retired.map((r) => r.boothNumber).join(', ')}`
    );
  }

  const byFloor = groupRccBoothsByFloor(rows);
  for (const floor of byFloor.keys()) {
    if (!FLOOR_LAYOUTS[floor]) {
      error(`🛑 No known layout mapping for floor ${floor}. Aborting.`);
      return 1;
    }
  }

  if (!client) client = createPrisma();
  const prisma = client;
    const event = await prisma.event.findUnique({
      where: { slug: eventSlug },
      select: { id: true, name: true, venueId: true },
    });
    if (!event) {
      error(`🛑 Event "${eventSlug}" not found. Aborting.`);
      return 1;
    }
    if (!event.venueId) {
      error(
        `🛑 Event "${eventSlug}" has no venue assigned. Assign a venue named "${venueName}" ` +
          'before seeding booths.'
      );
      return 1;
    }

    const venue = await prisma.venue.findUnique({ where: { id: event.venueId } });
    if (!venue) {
      error(`🛑 Venue ${event.venueId} not found. Aborting.`);
      return 1;
    }
    if (venue.name.trim().toLowerCase() !== venueName.trim().toLowerCase()) {
      error(
        `🛑 Event "${eventSlug}"'s venue is "${venue.name}", not "${venueName}". Refusing to seed RCC ` +
          'booth data onto an unrelated venue. Pass --venue-name=<actual name> only if you deliberately ' +
          'want that (e.g. testing against a differently-named venue row).'
      );
      return 1;
    }
    log(`Event: ${event.name} (${event.id}) — venue: ${venue.name} (${venue.id})`);
    log('');

    let layoutsCreated = 0;
    let layoutsReused = 0;
    let venueBoothsCreated = 0;
    let venueBoothsUpdated = 0;
    let venueBoothsReused = 0;
    let boothSpacesCreated = 0;
    let boothSpacesUpdated = 0;
    let boothSpacesReused = 0;
    const boothSpaceConflicts: Array<{ boothNumber: string; reason: string }> = [];

    for (const [floor, floorRows] of [...byFloor.entries()].sort((a, b) => a[0] - b[0])) {
      const layoutSpec = FLOOR_LAYOUTS[floor]!;
      const activeOnFloor = floorRows.filter((r) => r.status === 'active').length;
      const retiredOnFloor = floorRows.length - activeOnFloor;
      log(
        `Floor ${floor} -> layout "${layoutSpec.name}" (${activeOnFloor} active, ${retiredOnFloor} retired)`
      );

      let layout = await prisma.venueBoothLayout.findFirst({
        where: { venueId: venue.id, name: layoutSpec.name },
      });
      if (layout) {
        layoutsReused += 1;
        log(`  Layout "${layout.name}" already exists (${layout.id}) — reusing, not overwriting.`);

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
          error(
            `🛑 Layout "${layout.name}" (${layout.id}) already has ${foreign.length} venue booth(s) ` +
              `not in this CSV: ${foreign.slice(0, 10).join(', ')}${foreign.length > 10 ? ', …' : ''}. ` +
              'Refusing to mix real RCC inventory with unrelated/placeholder booths on the same layout ' +
              '— resolve the collision manually (e.g. remove the placeholder rows) before re-running.'
          );
          return 1;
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
          log(`  Created layout "${layout.name}" (${layout.id}).`);
        } else {
          log(`  Would create layout "${layoutSpec.name}" (floorPlanUrl: ${layoutSpec.floorPlanUrl}).`);
        }
      }

      let displayOrder = 0;
      for (const row of floorRows) {
        const desired = desiredRccBooth(row);
        const layoutId = layout?.id ?? null;

        let venueBooth = layoutId
          ? await prisma.venueBooth.findUnique({
              where: { layoutId_boothNumber: { layoutId, boothNumber: row.boothNumber } },
            })
          : null;

        const venueDecision = planVenueBoothSeedWrite({
          existing: venueBooth
            ? { archived: venueBooth.archived, geometry: venueBooth.geometry }
            : null,
          desired: { archived: desired.archived },
        });

        if (venueDecision.action === 'create') {
          venueBoothsCreated += 1;
          if (apply && layoutId) {
            venueBooth = await prisma.venueBooth.create({
              data: {
                layoutId,
                boothNumber: row.boothNumber,
                sizeLabel: RCC_UNKNOWN_SIZE_LABEL,
                displayOrder,
                archived: desired.archived,
              },
            });
          } else {
            log(
              `    Would create VenueBooth #${row.boothNumber} (displayOrder ${displayOrder}` +
                `${desired.archived ? ', archived' : ''}).`
            );
          }
        } else if (venueDecision.action === 'update') {
          venueBoothsUpdated += 1;
          if (apply && venueBooth) {
            venueBooth = await prisma.venueBooth.update({
              where: { id: venueBooth.id },
              data: {
                archived: venueDecision.archived,
                ...(venueDecision.geometry !== undefined
                  ? { geometry: jsonWrite(venueDecision.geometry) }
                  : {}),
              },
            });
          } else {
            log(
              `    Would update VenueBooth #${row.boothNumber}` +
                `${desired.archived ? ' (archived)' : ''}.`
            );
          }
        } else {
          venueBoothsReused += 1;
        }
        displayOrder += 1;

        const existingBoothSpace = await prisma.boothSpace.findUnique({
          where: { eventId_boothNumber: { eventId: event.id, boothNumber: row.boothNumber } },
        });
        const spaceDecision = planBoothSpaceSeedWrite({
          existing: existingBoothSpace
            ? {
                status: existingBoothSpace.status,
                geometry: existingBoothSpace.geometry,
                eventSponsorId: existingBoothSpace.eventSponsorId,
              }
            : null,
          desired: { status: desired.boothSpaceStatus },
        });

        if (spaceDecision.action === 'create') {
          boothSpacesCreated += 1;
          if (apply && venueBooth) {
            await prisma.boothSpace.create({
              data: {
                eventId: event.id,
                boothNumber: row.boothNumber,
                sizeLabel: RCC_UNKNOWN_SIZE_LABEL,
                mapUrl: layoutSpec.floorPlanUrl,
                notes: rccBoothNotes(row),
                sourceVenueBoothId: venueBooth.id,
                status: desired.boothSpaceStatus,
              },
            });
          } else if (!apply) {
            log(
              `    Would create BoothSpace #${row.boothNumber} on ${eventSlug}` +
                ` (${desired.boothSpaceStatus}).`
            );
          }
        } else if (spaceDecision.action === 'update') {
          if (apply && existingBoothSpace && spaceDecision.status === 'RETIRED') {
            // Static pre-check already allowed this retirement (UX). The
            // count-checked updateMany is the correctness guarantee: a
            // concurrent hold/assign must miss the write and conflict.
            const retirement = await applyBoothSpaceRetirementWrite({
              db: {
                updateMany: (casArgs) => prisma.boothSpace.updateMany(casArgs),
                findUnique: (casArgs) => prisma.boothSpace.findUnique(casArgs),
              },
              id: existingBoothSpace.id,
              boothNumber: row.boothNumber,
            });
            boothSpacesUpdated += retirement.updated;
            for (const conflict of retirement.conflicts) {
              boothSpaceConflicts.push(conflict);
              error(
                `    🛑 CONFLICT: BoothSpace #${conflict.boothNumber} left unchanged — ${conflict.reason}`
              );
            }
            if (retirement.exitCode) {
              exitCode = retirement.exitCode;
            }
          } else if (apply && existingBoothSpace) {
            boothSpacesUpdated += 1;
            await prisma.boothSpace.update({
              where: { id: existingBoothSpace.id },
              data: {
                ...(spaceDecision.status ? { status: spaceDecision.status } : {}),
                ...(spaceDecision.geometry !== undefined
                  ? { geometry: jsonWrite(spaceDecision.geometry) }
                  : {}),
              },
            });
          } else {
            boothSpacesUpdated += 1;
            if (!apply) {
              log(
                `    Would update BoothSpace #${row.boothNumber}` +
                  `${spaceDecision.status ? ` → ${spaceDecision.status}` : ''}.`
              );
            }
          }
        } else if (spaceDecision.action === 'conflict') {
          boothSpaceConflicts.push({
            boothNumber: row.boothNumber,
            reason: spaceDecision.reason,
          });
          error(
            `    🛑 CONFLICT: BoothSpace #${row.boothNumber} left unchanged — ${spaceDecision.reason}`
          );
        } else {
          boothSpacesReused += 1;
        }
      }
    }

    log('');
    log('Summary:');
    log(`  VenueBoothLayout: ${layoutsCreated} ${apply ? 'created' : 'to create'}, ${layoutsReused} reused`);
    log(
      `  VenueBooth:       ${venueBoothsCreated} ${apply ? 'created' : 'to create'}, ` +
        `${venueBoothsUpdated} ${apply ? 'updated' : 'to update'}, ${venueBoothsReused} reused`
    );
    log(
      `  BoothSpace:       ${boothSpacesCreated} ${apply ? 'created' : 'to create'}, ` +
        `${boothSpacesUpdated} ${apply ? 'updated' : 'to update'}, ${boothSpacesReused} reused` +
        (boothSpaceConflicts.length > 0
          ? `, ${boothSpaceConflicts.length} conflict(s) left unchanged`
          : '')
    );
    if (boothSpaceConflicts.length > 0) {
      error('');
      error(
        `🛑 ${boothSpaceConflicts.length} BoothSpace row(s) were not changed because they are ` +
          'HELD/ASSIGNED or still linked to a sponsor. Resolve those assignments manually, then re-run:'
      );
      for (const conflict of boothSpaceConflicts) {
        error(`   #${conflict.boothNumber}: ${conflict.reason}`);
      }
      if (apply) {
        exitCode = 1;
      }
    }
    if (!apply) {
      log('\nDry run only — re-run with --apply to write.');
    } else if (boothSpaceConflicts.length === 0) {
      log('\n✅ Done.');
    } else {
      error('\nApplied non-conflicted rows; conflicted rows were left unchanged.');
    }
    return exitCode;
  } finally {
    if (client) await client.$disconnect();
  }
}

if (isMainModule(import.meta.url)) {
  runSeedRccBooths()
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((err) => {
      console.error('❌ Seed failed:', err instanceof Error ? err.message : err);
      process.exitCode = 1;
    });
}
