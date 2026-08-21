#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * Copies only the staged All Things AI 2027 ticket configuration into the
 * existing Production event. It never changes the Event, Venue, sessions,
 * registrations, sold counters, or any other event's data, and never deletes.
 *
 * Both database URLs and one explicit mode are required:
 *   SOURCE_DATABASE_URL="<preview-url>" TARGET_DATABASE_URL="<production-url>" \
 *     node scripts/import-all-things-ai-2027-tickets.mjs --dry-run
 *   SOURCE_DATABASE_URL="<preview-url>" TARGET_DATABASE_URL="<production-url>" \
 *     node scripts/import-all-things-ai-2027-tickets.mjs --apply
 */

import { createPrismaClient } from "./lib/prisma-client.mjs";
import { assertSeedTicketTypeAllowed } from "./lib/seed-fixture-guards.mjs";
import {
  assertUniqueTicketTypeNames,
  databaseIdentity,
  diffTicketTypeConfig,
  ticketTypeConfigFromSource,
} from './ticket-type-sync.mjs';

const EVENT_SLUG = 'all-things-ai-2027';
const dryRun = process.argv.includes('--dry-run');
const apply = process.argv.includes('--apply');

if (dryRun === apply) {
  console.error('🛑 Pass exactly one mode: --dry-run or --apply.');
  process.exit(1);
}

const sourceUrl = process.env.SOURCE_DATABASE_URL;
const targetUrl = process.env.TARGET_DATABASE_URL;

if (!sourceUrl || !targetUrl) {
  console.error(
    '🛑 SOURCE_DATABASE_URL and TARGET_DATABASE_URL are both required explicitly.'
  );
  process.exit(1);
}

let sourceIdentity;
let targetIdentity;
try {
  sourceIdentity = databaseIdentity(sourceUrl);
  targetIdentity = databaseIdentity(targetUrl);
} catch {
  console.error('🛑 One or both database URLs are invalid.');
  process.exit(1);
}

if (sourceIdentity === targetIdentity) {
  console.error('🛑 Source and target resolve to the same database; refusing to sync.');
  process.exit(1);
}

const source = createPrismaClient(sourceUrl);
const target = createPrismaClient(targetUrl);

function displayValue(value) {
  if (value instanceof Date) return value.toISOString();
  if (value === null) return 'null';
  return JSON.stringify(value);
}

async function main() {
  console.log(
    `🎟️  ${dryRun ? 'Previewing' : 'Applying'} ticket sync for "${EVENT_SLUG}" ` +
      `from ${sourceIdentity} to ${targetIdentity}${dryRun ? ' [dry run]' : ''}.`
  );

  const [sourceEvent, targetEvent] = await Promise.all([
    source.event.findUnique({
      where: { slug: EVENT_SLUG },
      select: {
        id: true,
        name: true,
        ticketTypes: { orderBy: { createdAt: 'asc' } },
      },
    }),
    target.event.findUnique({
      where: { slug: EVENT_SLUG },
      select: {
        id: true,
        name: true,
        ticketSaleOpen: true,
        demoMode: true,
        ticketTypes: { orderBy: { createdAt: 'asc' } },
      },
    }),
  ]);

  if (!sourceEvent) {
    throw new Error(`Source event "${EVENT_SLUG}" does not exist.`);
  }
  if (!targetEvent) {
    throw new Error(`Target event "${EVENT_SLUG}" does not exist.`);
  }
  if (sourceEvent.ticketTypes.length === 0) {
    throw new Error('Source event has no ticket types; refusing an empty sync.');
  }

  assertUniqueTicketTypeNames(sourceEvent.ticketTypes, 'Source event');
  assertUniqueTicketTypeNames(targetEvent.ticketTypes, 'Target event');

  const targetByName = new Map(
    targetEvent.ticketTypes.map((ticketType) => [ticketType.name, ticketType])
  );
  const sourceNames = new Set(
    sourceEvent.ticketTypes.map((ticketType) => ticketType.name)
  );
  const targetOnlyCount = targetEvent.ticketTypes.filter(
    (ticketType) => !sourceNames.has(ticketType.name)
  ).length;
  let creates = 0;
  let updates = 0;
  let unchanged = 0;

  for (const sourceTicketType of sourceEvent.ticketTypes) {
    const config = ticketTypeConfigFromSource(sourceTicketType);
    const targetTicketType = targetByName.get(sourceTicketType.name);

    assertSeedTicketTypeAllowed({
      price: config.price ?? sourceTicketType.price,
      saleStartsAt: config.saleStartsAt,
      saleEndsAt: config.saleEndsAt,
      eventDemoMode: targetEvent.demoMode === true,
      label: sourceTicketType.name,
    });

    if (!targetTicketType) {
      creates += 1;
      console.log(
        `+ ${sourceTicketType.name}: create at $${(sourceTicketType.price / 100).toFixed(2)} ` +
          `(quantity ${sourceTicketType.quantity}; source sold count intentionally ignored)`
      );
      if (apply) {
        await target.ticketType.create({
          data: {
            eventId: targetEvent.id,
            name: sourceTicketType.name,
            ...config,
            sold: 0,
          },
        });
      }
      continue;
    }

    const changes = diffTicketTypeConfig(config, targetTicketType);
    if (changes.length === 0) {
      unchanged += 1;
      console.log(`= ${sourceTicketType.name}: unchanged`);
      continue;
    }

    updates += 1;
    console.log(`~ ${sourceTicketType.name}:`);
    for (const change of changes) {
      console.log(
        `    ${change.field}: ${displayValue(change.from)} -> ${displayValue(change.to)}`
      );
    }
    if (apply) {
      await target.ticketType.update({
        where: { id: targetTicketType.id },
        data: config,
      });
    }
  }

  console.log(
    `\nSummary: ${creates} create, ${updates} update, ${unchanged} unchanged; ` +
      `${targetOnlyCount} target-only ticket type(s) preserved.`
  );
  if (!targetEvent.ticketSaleOpen) {
    console.warn('⚠️  Target event has ticketSaleOpen=false; this script does not change it.');
  }

  if (apply) {
    const now = new Date();
    const activeCount = await target.ticketType.count({
      where: {
        eventId: targetEvent.id,
        AND: [
          { OR: [{ saleStartsAt: null }, { saleStartsAt: { lte: now } }] },
          { OR: [{ saleEndsAt: null }, { saleEndsAt: { gte: now } }] },
        ],
      },
    });
    console.log(`✅ Apply complete. Target now has ${activeCount} active ticket type(s).`);
  } else {
    console.log('✅ Dry run complete. No data was written.');
  }
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await source.$disconnect();
    await target.$disconnect();
  });
