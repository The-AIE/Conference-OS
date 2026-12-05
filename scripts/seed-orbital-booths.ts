/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Seed original fictional Orbital Assembly Hall inventory from
 * prisma/seed-data/orbital-booth-inventory.csv (booth,floor,zone,status,note).
 * Floors 1 and 2 use the original plaza.svg and loft.svg illustrations.
 * There are 16 booths: 12 active and four retired demonstration records.
 * Dimensions are illustrative; the CSV does not supply map coordinates.
 *
 * Dry-run by default; --event-slug=<slug> is required, --apply writes.
 * The venue name must match --venue-name (default Orbital Assembly Hall).
 * Existing unrelated booth numbers abort the seed. Production writes require
 * --i-know-this-is-production unless the disposable database stamp permits them.
 * Re-runs preserve live assignments and organizer edits. Retirement is monotonic;
 * retiring an assigned, held, or sponsor-linked space reports a conflict and
 * exits non-zero without changing that space.
 *
 * Usage: npx tsx scripts/seed-orbital-booths.ts --event-slug=example-conf-2027 --venue-name="Example Hall"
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
  activeOrbitalBoothRows,
  applyBoothSpaceRetirementWrite,
  desiredOrbitalBooth,
  groupOrbitalBoothsByFloor,
  parseOrbitalBoothCsv,
  planBoothSpaceSeedWrite,
  planVenueBoothSeedWrite,
  orbitalBoothNotes,
  ORBITAL_UNKNOWN_SIZE_LABEL,
  retiredOrbitalBoothRows,
} from '@/lib/orbital-booth-seed';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CSV_PATH = path.join(__dirname, '..', 'prisma', 'seed-data', 'orbital-booth-inventory.csv');

const EVENT_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DEFAULT_VENUE_NAME = 'Orbital Assembly Hall';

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

/** Legacy CSV names remain identity aliases; the bootstrap has its own names. */
const FLOOR_LAYOUTS: Record<number, { name: string; legacyName: string; floorPlanUrl: string }> = {
  1: { name: 'CSV Comet Plaza', legacyName: 'Comet Plaza', floorPlanUrl: '/venues/orbital-assembly-hall/plaza.svg' },
  2: { name: 'CSV Starlight Loft', legacyName: 'Starlight Loft', floorPlanUrl: '/venues/orbital-assembly-hall/loft.svg' },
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

type OrbitalPrisma = ReturnType<typeof createPrismaClient>;

/** Injected inputs for unit tests. Defaults preserve the CLI. */
export type RunSeedOrbitalBoothsOptions = {
  argv?: readonly string[];
  env?: Record<string, string | undefined>;
  createPrisma?: () => OrbitalPrisma;
  log?: (message: string) => void;
  error?: (message: string) => void;
};

/**
 * Seed Orbital booth inventory for one event.
 *
 * Returns the process exit code. The CLI assigns a non-zero code to
 * `process.exitCode`. A client is constructed only once this run needs one,
 * and any client created is disconnected on the way out.
 */
export async function runSeedOrbitalBooths(
  options: RunSeedOrbitalBoothsOptions = {},
): Promise<number> {
  const argv = options.argv ?? process.argv.slice(2);
  const env = options.env ?? process.env;
  const log = options.log ?? ((message: string) => console.log(message));
  const error = options.error ?? ((message: string) => console.error(message));
  const { apply, iKnowThisIsProduction, eventSlug, venueName } = parseArgs(argv);
  const databaseUrl = env.DATABASE_URL;
  const createPrisma = options.createPrisma ?? (() => createPrismaClient(databaseUrl));
  let client: OrbitalPrisma | null = null;
  let exitCode = 0;

  try {
  let host = '';
  try {
    host = new URL(databaseUrl || '').hostname;
  } catch {
    // let Prisma surface the connection error below
  }
  const seedBatch = makeSeedBatch('seed-orbital-booths');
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
  const { rows, malformed } = parseOrbitalBoothCsv(csvText);

  if (malformed.length > 0) {
    error(`🛑 ${malformed.length} malformed row(s) in ${CSV_PATH}:`);
    for (const m of malformed) {
      error(`   line ${m.lineNumber}: ${m.reason}`);
    }
    error('Aborting — fix the CSV before seeding.');
    return 1;
  }

  const active = activeOrbitalBoothRows(rows);
  const retired = retiredOrbitalBoothRows(rows);
  log(`Parsed ${rows.length} booths from CSV: ${active.length} active, ${retired.length} retired.`);
  if (retired.length > 0) {
    log(
      `  Retired (VenueBooth.archived + BoothSpace RETIRED): ${retired.map((r) => r.boothNumber).join(', ')}`
    );
  }

  const byFloor = groupOrbitalBoothsByFloor(rows);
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
        `🛑 Event "${eventSlug}"'s venue is "${venue.name}", not "${venueName}". Refusing to seed Orbital ` +
          'booth data onto an unrelated venue. Pass --venue-name=<actual name> only if you deliberately ' +
          'want that (e.g. testing against a differently-named venue row).'
      );
      return 1;
    }
    log(`Event: ${event.name} (${event.id}) — venue: ${venue.name} (${venue.id})`);
    log('');

    // Check both identities on every floor before writing anything. A renamed
    // layout must never hide a collision on the historical name.
    const resolvedLayouts = new Map<number, Awaited<ReturnType<typeof prisma.venueBoothLayout.findFirst>>>();
    for (const [floor, floorRows] of byFloor) {
      const spec = FLOOR_LAYOUTS[floor]!;
      const current = await prisma.venueBoothLayout.findFirst({ where: { venueId: venue.id, name: spec.name } });
      const legacy = await prisma.venueBoothLayout.findFirst({ where: { venueId: venue.id, name: spec.legacyName } });
      if (current && legacy && current.id !== legacy.id) {
        error('Refusing ambiguous current and legacy CSV layouts; reconcile them before importing.');
        return 1;
      }
      const layout = legacy ?? current;
      if (layout) {
        const booths = await prisma.venueBooth.findMany({ where: { layoutId: layout.id }, select: { boothNumber: true } });
        if (booths.some((booth) => !floorRows.some((row) => row.boothNumber === booth.boothNumber))) {
          error('Refusing CSV layout with foreign booths (including B-101/M-101 bootstrap inventory).');
          return 1;
        }
      }
      resolvedLayouts.set(floor, layout);
    }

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

      let layout = resolvedLayouts.get(floor) ?? null;
      if (layout) {
        layoutsReused += 1;
        log('  Reusing existing CSV layout inventory.');

        // Fail loudly rather than silently mixing fictional Orbital inventory with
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
              'Refusing to mix fictional Orbital inventory with unrelated/placeholder booths on the same layout ' +
              '— resolve the collision manually (e.g. remove the placeholder rows) before re-running.'
          );
          return 1;
        }
        if (apply && (layout.name === layoutSpec.legacyName || layout.displayOrder !== floor - 1)) {
          layout = await prisma.venueBoothLayout.update({ where: { id: layout.id }, data: { name: layoutSpec.name, displayOrder: floor - 1 } });
        }
      } else {
        layoutsCreated += 1;
        if (apply) {
          layout = await prisma.venueBoothLayout.create({
            data: {
              venueId: venue.id,
              name: layoutSpec.name,
              floorPlanUrl: layoutSpec.floorPlanUrl,
              displayOrder: floor - 1,
            },
          });
          log(`  Created layout "${layout.name}" (${layout.id}).`);
        } else {
          log(`  Would create layout "${layoutSpec.name}" (floorPlanUrl: ${layoutSpec.floorPlanUrl}).`);
        }
      }

      let displayOrder = 0;
      for (const row of floorRows) {
        const desired = desiredOrbitalBooth(row);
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
                sizeLabel: ORBITAL_UNKNOWN_SIZE_LABEL,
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
                sizeLabel: ORBITAL_UNKNOWN_SIZE_LABEL,
                mapUrl: layoutSpec.floorPlanUrl,
                notes: orbitalBoothNotes(row),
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
  runSeedOrbitalBooths()
    .then((code) => {
      if (code !== 0) process.exitCode = code;
    })
    .catch((err) => {
      console.error('❌ Seed failed:', err instanceof Error ? err.message : err);
      process.exitCode = 1;
    });
}
