#!/usr/bin/env node
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Export a real conference's records to a portable JSON archive.
 *
 * Why this exists: the All Things AI 2025/2026 events in production are real
 * conference history — real sessions, real speakers, real sponsors — and they are
 * being replaced with synthetic demo data (Mark, 2026-07-26). Once replaced there
 * is no recovery path that does not re-run the original import scripts against
 * source material that may no longer exist. This makes the archive first.
 *
 * The output is designed to be committed to a PRIVATE repo (the ATA GitHub) and
 * replayed later by an agent or a human — see the companion runbook,
 * docs/runbooks/ata-archive-export.md.
 *
 * READ-ONLY. This script never writes to the database. It is safe to point at
 * production; that is its intended use.
 *
 * Usage:
 *   DATABASE_URL="..." node scripts/export-ata-archive.mjs <slug> [<slug> ...]
 *   DATABASE_URL="..." node scripts/export-ata-archive.mjs --all-ata
 *
 *   --out <dir>        Output directory (default: ./ata-archive)
 *   --include-people   Include attendee/applicant PII. OFF by default — read the
 *                      warning below before using it.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPrismaClient } from "./lib/prisma-client.mjs";

const ATA_SLUGS = [
  "all-things-open-ai-2025",
  "all-things-ai-2026",
  "all-things-ai-2027",
];

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] ? args[i + 1] : fallback;
};

const outDir = opt("--out", "ata-archive");
const includePeople = flag("--include-people");
const slugs = flag("--all-ata")
  ? ATA_SLUGS
  : args.filter((a) => !a.startsWith("--") && a !== outDir);

if (slugs.length === 0) {
  console.error(
    "Usage: node scripts/export-ata-archive.mjs <slug>... | --all-ata  [--out <dir>] [--include-people]"
  );
  process.exit(1);
}

/**
 * PII policy.
 *
 * Registrations, scholarship applications, CFP submissions and volunteer signups
 * carry real names, email addresses and phone numbers belonging to people who
 * gave them to attend a conference — not to have them committed to a git repo.
 * Attendees are excluded by default and the archive records that it happened, so
 * a later reader cannot mistake a redacted archive for a complete one.
 *
 * What IS included by default is content those people consented to publish:
 * speakers, session titles and abstracts, sponsor names, tracks, the schedule.
 * That is the conference record worth preserving.
 */
const PEOPLE_TABLES = [
  "registrations",
  "scholarships",
  "cfpSubmissions",
  "volunteerSignups",
  "attendeeMessages",
  "crmNotes",
  "supportChats",
  "eventReviews",
  "earlyAccessEmails",
  "directoryConnections",
];

const prisma = createPrismaClient();

async function exportEvent(slug) {
  const event = await prisma.event.findUnique({
    where: { slug },
    include: {
      venue: { include: { rooms: true } },
      tracks: true,
      sessions: {
        include: {
          speakers: true,
          room: { select: { name: true } },
          track: { select: { name: true } },
        },
      },
      ticketTypes: true,
      sponsorTiers: true,
      sponsors: { include: { sponsor: true, tier: { select: { name: true } } } },
      faqItems: true,
      offsiteEvents: true,
      pullQuotes: true,
      vendors: true,
      revenueTargets: true,
      expenseCategories: { include: { items: true } },
    },
  });

  if (!event) return null;

  const people = includePeople
    ? {
        registrations: await prisma.registration.findMany({ where: { eventId: event.id } }),
        scholarships: await prisma.scholarshipApplication.findMany({
          where: { eventId: event.id },
        }),
        cfpSubmissions: await prisma.cfpSubmission.findMany({ where: { eventId: event.id } }),
      }
    : null;

  return {
    slug: event.slug,
    exportedAt: new Date().toISOString(),
    event,
    people,
    peopleOmitted: includePeople ? [] : PEOPLE_TABLES,
    counts: {
      tracks: event.tracks.length,
      sessions: event.sessions.length,
      ticketTypes: event.ticketTypes.length,
      sponsors: event.sponsors.length,
      faqItems: event.faqItems.length,
      offsiteEvents: event.offsiteEvents.length,
      registrations: people?.registrations.length ?? null,
    },
  };
}

// BigInt and Date both need help to survive JSON.stringify.
const replacer = (_k, v) => (typeof v === "bigint" ? v.toString() : v);

(async () => {
  const host = (process.env.DATABASE_URL ?? "").replace(/.*@([^/]+)\/.*/, "$1");
  console.log(`Reading (read-only) from: ${host || "<no DATABASE_URL>"}`);
  console.log(
    includePeople
      ? "⚠️  --include-people is ON: output will contain real personal data."
      : "PII excluded (default). Pass --include-people only for a private, access-controlled destination."
  );

  mkdirSync(outDir, { recursive: true });
  const manifest = { exportedAt: new Date().toISOString(), includePeople, events: [] };
  let missing = [];

  for (const slug of slugs) {
    const data = await exportEvent(slug);
    if (!data) {
      missing.push(slug);
      console.warn(`   ! ${slug} — not found, skipped`);
      continue;
    }
    writeFileSync(join(outDir, `${slug}.json`), JSON.stringify(data, replacer, 2), "utf8");
    manifest.events.push({ slug, counts: data.counts });
    console.log(`   + ${slug}  ${JSON.stringify(data.counts)}`);
  }

  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, replacer, 2), "utf8");
  console.log(`\nWrote ${manifest.events.length} event archive(s) to ${outDir}/`);

  if (missing.length) {
    // Loud, and non-zero: a partial archive that looks complete is how the
    // irreplaceable half gets deleted.
    console.error(`\nFAILED: ${missing.length} requested slug(s) not found: ${missing.join(", ")}`);
    console.error("Do NOT run the replacement until every slug exports cleanly.");
    process.exitCode = 1;
  }

  await prisma.$disconnect();
})().catch(async (err) => {
  console.error("Export failed:", err.message);
  await prisma.$disconnect();
  process.exit(1);
});
