#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * import-2026-tracks-to-2027.mjs
 *
 * The 2027 event ("all-things-ai-2027") was seeded with three generic
 * placeholder tracks (AI Engineering / AI for Business / Hands-On
 * Workshops). The real All Things AI 2026 conference ran a richer,
 * real track set (AI Builders, AI Engineers, AI Users, AI Executives,
 * AI in the Enterprise, AI Governance/Security & Compliance, Workshop,
 * Keynote, Closing Keynote, Deep Thoughts, Case Study/Demo) — this
 * script copies that real 2026 track list onto the 2027 event,
 * re-points the handful of already-seeded 2027 sessions from the old
 * placeholder tracks onto the closest real-track equivalent, then
 * removes the now-empty placeholder tracks.
 *
 * Idempotent / non-destructive: upserts tracks by (eventId, name), only
 * deletes a placeholder track once nothing references it, safe to
 * re-run.
 *
 * Usage:
 *   node scripts/import-2026-tracks-to-2027.mjs             # run for real
 *   node scripts/import-2026-tracks-to-2027.mjs --dry-run    # print only
 */

import { createPrismaClient } from "./lib/prisma-client.mjs";

const prisma = createPrismaClient();
const isDryRun = process.argv.includes('--dry-run');

const SOURCE_EVENT_SLUG = '2026';
const TARGET_EVENT_SLUG = 'all-things-ai-2027';

// Old placeholder track name -> real 2026 track name it should map onto
// for any session already assigned to it.
const PLACEHOLDER_TO_REAL = {
  'AI Engineering': 'AI Engineers',
  'AI for Business': 'AI Executives',
  'Hands-On Workshops': 'Workshop',
};

async function main() {
  console.log(`📋 Importing ${SOURCE_EVENT_SLUG} tracks into ${TARGET_EVENT_SLUG}${isDryRun ? ' [dry run]' : ''}...\n`);

  const sourceEvent = await prisma.event.findUnique({
    where: { slug: SOURCE_EVENT_SLUG },
    include: { tracks: true },
  });
  const targetEvent = await prisma.event.findUnique({
    where: { slug: TARGET_EVENT_SLUG },
    include: { tracks: true },
  });

  if (!sourceEvent) throw new Error(`Source event "${SOURCE_EVENT_SLUG}" not found`);
  if (!targetEvent) throw new Error(`Target event "${TARGET_EVENT_SLUG}" not found`);

  const existingByName = new Map(targetEvent.tracks.map((t) => [t.name, t]));
  const createdOrExisting = new Map(); // name -> track id on target event

  for (const track of sourceEvent.tracks) {
    const existing = existingByName.get(track.name);
    if (existing) {
      createdOrExisting.set(track.name, existing.id);
      console.log(`✓  "${track.name}" already exists on ${TARGET_EVENT_SLUG} — leaving as-is`);
      continue;
    }
    console.log(`+  "${track.name}"${isDryRun ? ' (would create)' : ''}`);
    if (isDryRun) {
      createdOrExisting.set(track.name, `dry-run-${track.name}`);
      continue;
    }
    const created = await prisma.track.create({
      data: {
        eventId: targetEvent.id,
        name: track.name,
        description: track.description,
        color: track.color,
      },
    });
    createdOrExisting.set(track.name, created.id);
  }

  console.log('\n🔀 Re-pointing sessions off the old placeholder tracks...');
  for (const [placeholderName, realName] of Object.entries(PLACEHOLDER_TO_REAL)) {
    const placeholder = targetEvent.tracks.find((t) => t.name === placeholderName);
    if (!placeholder) {
      console.log(`   (no "${placeholderName}" track on ${TARGET_EVENT_SLUG}, skipping)`);
      continue;
    }
    const newTrackId = createdOrExisting.get(realName);
    const affected = await prisma.session.findMany({
      where: { trackId: placeholder.id },
      select: { id: true, title: true },
    });
    console.log(`   "${placeholderName}" -> "${realName}": ${affected.length} session(s)`);
    for (const s of affected) console.log(`      - ${s.title}`);
    if (!isDryRun && affected.length > 0) {
      await prisma.session.updateMany({
        where: { trackId: placeholder.id },
        data: { trackId: newTrackId },
      });
    }
  }

  console.log('\n🧹 Removing emptied placeholder tracks...');
  for (const placeholderName of Object.keys(PLACEHOLDER_TO_REAL)) {
    const placeholder = targetEvent.tracks.find((t) => t.name === placeholderName);
    if (!placeholder) continue;
    const remaining = await prisma.session.count({ where: { trackId: placeholder.id } });
    if (remaining > 0) {
      console.log(`   ⚠️  "${placeholderName}" still has ${remaining} session(s) — not deleting`);
      continue;
    }
    console.log(`   -  "${placeholderName}"${isDryRun ? ' (would delete)' : ''}`);
    if (!isDryRun) {
      await prisma.track.delete({ where: { id: placeholder.id } });
    }
  }

  console.log(`\n✅ Done${isDryRun ? ' (dry run, nothing written)' : ''}.`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
