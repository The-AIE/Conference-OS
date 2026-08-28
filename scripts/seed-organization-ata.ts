/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * seed-organization-ata — create or update the site identity singleton for
 * the All Things AI (ATA) instance.
 *
 * This is a sibling of scripts/seed-organization.ts, not a replacement or a
 * parameterized version of it: that script is intentionally hardcoded to the
 * AI Space Jam demo identity and is used by the demo/reference install.
 * ATA is a real production instance with real branding, so it gets its own
 * script with its own real content rather than overloading one file with a
 * flag.
 *
 * Content sourced 2026-08-06 from the pre-refactor homepage
 * (git show d801f594^:"src/app/page.tsx") plus live confirmation against
 * https://allthingsai.org, cross-checked with Mark directly. See
 * docs/runbooks/ata-upgrade.md §3 for why this is needed at all: the
 * 2026-07-26 "rebuild the homepage from data" refactor (d801f594) moved
 * identity off hardcoded strings and onto this singleton, and ATA's
 * production database predates that refactor.
 *
 * Idempotent: updates the existing row rather than creating a second one.
 *
 * Usage:
 *   npm run seed:org:ata                 # dry run — prints what it would write
 *   npm run seed:org:ata -- --apply      # write it
 */

import { config as loadEnv } from "dotenv";
import { createPrismaClient } from "@/lib/prisma-factory";
import { makeSeedBatch } from "./seed-batch";

/*
 * See scripts/seed-organization.ts for why both paths are loaded explicitly
 * rather than relying on Prisma's implicit .env loading.
 */
loadEnv({ path: ".env.local" });
loadEnv({ path: ".env" });

const prisma = createPrismaClient();

/** Same marker the other seeders use. Keep these in lockstep. */
const PRODUCTION_HOST_MARKERS = [
  "ep-noisy-wildflower-amb4t05z",
  "quiet-dust-32833531",
] as const;

export function isForbiddenProductionHost(
  databaseUrl: string | undefined,
  seedForce: string | undefined
): boolean {
  if (!databaseUrl) return false;
  let host = "";
  try {
    host = new URL(databaseUrl).hostname;
  } catch {
    return false;
  }
  return (
    PRODUCTION_HOST_MARKERS.some((m) => host.includes(m)) && seedForce !== "1"
  );
}

function describeTarget(databaseUrl: string | undefined): string {
  if (!databaseUrl) return "(DATABASE_URL not set)";
  try {
    return new URL(databaseUrl).hostname;
  } catch {
    return "(unparseable DATABASE_URL)";
  }
}

/**
 * The All Things AI identity.
 *
 * logoUrl and faviconUrl are self-hosted under public/brand/ rather than
 * pointed at allthingsai.org directly — this app's img-src CSP
 * (src/lib/security-headers.ts) is a tight allowlist that does not include
 * that domain, matching the same "self-host brand assets" pattern the
 * Space Jam identity already uses.
 */
const ORGANIZATION = {
  name: "All Things AI",
  tagline: "Your Launchpad for AI in Business",
  logoUrl: "/brand/allthingsai-horizontal.png",
  faviconUrl: "/brand/allthingsai-favicon.svg",
  location: "Raleigh, NC",
  blurb:
    "The community for AI practitioners and users — news, events, and insights delivered to your inbox.",
  heroHeadline: null as string | null,
  heroSubhead: null as string | null,
  sizzleVideoUrl: null as string | null,
  sizzlePosterUrl: null as string | null,
  contactEmail: "info@allthingsai.org" as string | null,
  newsletterUrl: null as string | null,
  linkedinUrl: "https://www.linkedin.com/company/all-things-ai-live/" as string | null,
  youtubeUrl: "https://www.youtube.com/@AllThingsAILive" as string | null,
  xUrl: "https://x.com/allthingsailive" as string | null,
  instagramUrl: null as string | null,
  facebookUrl: null as string | null,
};

/**
 * The event the homepage hero leads with, matched by slug.
 *
 * No All Things AI 2027 Event row exists anywhere yet, not even in real
 * production — Mark confirmed 2026-08-06 the 2027 event (Raleigh, NC,
 * April 17-18) is real but not yet entered. "all-things-ai-2027" is a
 * forward guess at its eventual slug so this script picks it up
 * automatically once that Event exists; until then the missing-event path
 * below is the expected, supported state, not an error.
 */
const FEATURED_EVENT_SLUG = "all-things-ai-2027";

async function main() {
  const apply = process.argv.includes("--apply");
  const databaseUrl = process.env.DATABASE_URL;

  const seedBatch = makeSeedBatch("seed-organization-ata");
  console.log("");
  console.log("  Seed organization (All Things AI)");
  console.log("  ──────────────────────────────────");
  console.log(`  target : ${describeTarget(databaseUrl)}`);
  console.log(`  mode   : ${apply ? "APPLY" : "dry run (no changes)"}`);
  console.log(
    `  seedBatch : ${seedBatch} (this script does not stamp Event/Session/SessionSpeaker/TicketType/Sponsor/FaqItem)`
  );
  console.log("");

  if (!databaseUrl) {
    console.error(
      "  DATABASE_URL is not set, and no .env.local or .env supplied one.\n\n" +
        "  Fetch it first:\n" +
        "    vercel env pull .env.local --environment=development --yes\n"
    );
    process.exitCode = 1;
    return;
  }

  if (apply && isForbiddenProductionHost(databaseUrl, process.env.SEED_FORCE)) {
    console.error(
      "  REFUSED: --apply against a production host.\n" +
        "  Point DATABASE_URL at a dev/staging/preview branch, or set SEED_FORCE=1.\n"
    );
    process.exitCode = 1;
    return;
  }

  if (typeof (prisma as { organization?: unknown }).organization !== "object") {
    console.error(
      "  This Prisma client was generated before the Organization model existed.\n\n" +
        "  Regenerate it, then re-run:\n" +
        "    npx prisma generate\n"
    );
    process.exitCode = 1;
    return;
  }

  const featured = await prisma.event.findUnique({
    where: { slug: FEATURED_EVENT_SLUG },
    select: { id: true, name: true },
  });

  if (!featured) {
    console.log(
      `  note: no event with slug "${FEATURED_EVENT_SLUG}" yet — the hero will\n` +
        "        fall back to the next upcoming event, which is expected until\n" +
        "        the 2027 event is entered.\n"
    );
  }

  let existing: { id: string; name: string } | null = null;
  try {
    existing = await prisma.organization.findFirst({ select: { id: true, name: true } });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === "P2021") {
      console.error(
        "  The Organization table does not exist in this database yet.\n\n" +
          "  Apply the migration first, then re-run:\n" +
          "    npx prisma migrate deploy      (or `prisma db push` on a dev branch)\n"
      );
      process.exitCode = 1;
      return;
    }
    throw error;
  }

  if (existing && existing.name !== "All Things AI" && !apply) {
    console.log(
      `  note: an existing organization row is named "${existing.name}", not\n` +
        '        "All Things AI" — --apply would overwrite it. Confirm this is\n' +
        "        the intended target database before applying.\n"
    );
  }

  console.log("  Would write:");
  for (const [k, v] of Object.entries(ORGANIZATION)) {
    if (v !== null) console.log(`    ${k.padEnd(16)} ${String(v)}`);
  }
  console.log(`    ${"featuredEvent".padEnd(16)} ${featured ? featured.name : "(none)"}`);
  console.log("");

  if (!apply) {
    console.log("  Dry run — nothing written. Re-run with --apply.\n");
    return;
  }

  const data = { ...ORGANIZATION, featuredEventId: featured?.id ?? null };

  if (existing) {
    await prisma.organization.update({ where: { id: existing.id }, data });
    console.log(`  Updated the existing organization ("${existing.name}").`);
  } else {
    await prisma.organization.create({ data });
    console.log("  Created the organization.");
  }

  const count = await prisma.organization.count();
  if (count !== 1) {
    console.error(
      `\n  WARNING: ${count} organization rows exist. This model is a singleton;\n` +
        "  the homepage reads findFirst, so extra rows are silently ignored.\n"
    );
    process.exitCode = 1;
    return;
  }
  console.log("  Singleton verified: exactly 1 row.\n");
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
