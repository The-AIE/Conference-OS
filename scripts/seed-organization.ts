/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/*
 * seed-organization — create or update the site identity singleton.
 *
 * The public homepage reads its name, logo, socials and featured event from
 * this one row. Without it the site renders under the fallback name
 * "ConferenceOS", which is correct behaviour but not what any real deployment
 * wants. This script is how an instance gets its identity.
 *
 * Idempotent: it updates the existing row rather than creating a second one.
 * Organization is a singleton by design — one row per deployment — so this
 * refuses to create a duplicate if one already exists.
 *
 * Usage:
 *   npm run seed:org                 # dry run — prints what it would write
 *   npm run seed:org -- --apply      # write it
 */

import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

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
 * The Space Jam identity.
 *
 * logoUrl points at the lockup — the animated planet mark with the
 * letterspaced caps treatment. The event keeps its own dated logo at
 * /events/ai-space-jam/logo.svg; this is the standing brand mark, which is
 * why it carries no date.
 */
const ORGANIZATION = {
  name: "AI Space Jam",
  tagline: "The Spacial AI Community",
  logoUrl: "/brand/space-jam-lockup.svg",
  faviconUrl: "/brand/space-jam-mark.svg",
  location: "Low Earth Orbit · 408 km",
  blurb:
    "The community for people who build, ship, and operate the hard stuff. Practitioners, not panelists.",
  heroHeadline: null as string | null,
  heroSubhead: null as string | null,
  sizzleVideoUrl: null as string | null,
  sizzlePosterUrl: null as string | null,
  contactEmail: null as string | null,
  newsletterUrl: null as string | null,
  linkedinUrl: null as string | null,
  youtubeUrl: null as string | null,
  xUrl: null as string | null,
  instagramUrl: null as string | null,
  facebookUrl: null as string | null,
};

/** The event the homepage hero leads with, matched by slug. */
const FEATURED_EVENT_SLUG = "ai-space-jam";

async function main() {
  const apply = process.argv.includes("--apply");
  const databaseUrl = process.env.DATABASE_URL;

  console.log("");
  console.log("  Seed organization");
  console.log("  ─────────────────");
  console.log(`  target : ${describeTarget(databaseUrl)}`);
  console.log(`  mode   : ${apply ? "APPLY" : "dry run (no changes)"}`);
  console.log("");

  if (apply && isForbiddenProductionHost(databaseUrl, process.env.SEED_FORCE)) {
    console.error(
      "  REFUSED: --apply against a production host.\n" +
        "  Point DATABASE_URL at a dev/staging branch, or set SEED_FORCE=1.\n"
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
      `  note: no event with slug "${FEATURED_EVENT_SLUG}" — the hero will fall\n` +
        "        back to the next upcoming event, which is a supported state.\n"
    );
  }

  // The Organization table ships in a migration that may not be applied yet.
  // An operator running this on a fresh install should be told to migrate,
  // not handed a Prisma stack trace.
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
