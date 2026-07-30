/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * Idempotent, event-scoped portrait sync for AI Space Jam (#717).
 *
 * Replaces stale DiceBear `bottts` URLs on existing speaker surfaces with the
 * committed painted portraits under public/avatars/space-jam/*.webp.
 *
 * Updates (scoped to event slug `ai-space-jam` only):
 *  - Session.speakerPhoto (primary speaker card)
 *  - SessionSpeaker.imageUrl (co-speakers / multi-speaker sessions)
 *  - CfpSubmission.photoUrl when the submitter name matches a cast member
 *    (can override public speaker directory photo when session photo is null)
 *
 * Does NOT delete or recreate the event. Does NOT touch testimonial avatars
 * or sponsor logos (#708 and separate work).
 *
 * Safety:
 *  - Operates ONLY on slug `ai-space-jam` (fails if absent).
 *  - Default is dry-run; pass --apply to write.
 *  - Refuses protected Production DATABASE_URL hosts unless
 *    PORTRAIT_SYNC_FORCE=1 (Mark-authorized Production data mutation).
 *
 * Run:
 *   DATABASE_URL="…" npx tsx scripts/sync-ai-space-jam-portraits.ts
 *   DATABASE_URL="…" npx tsx scripts/sync-ai-space-jam-portraits.ts --apply
 *   PORTRAIT_SYNC_FORCE=1 DATABASE_URL="…" npx tsx scripts/sync-ai-space-jam-portraits.ts --apply
 */

import path from "node:path";
import { createPrismaClient } from "@/lib/prisma-factory";
import {
  DEFAULT_PROTECTED_DATABASE_HOSTS,
  matchesProtectedDatabaseHost,
} from "../src/lib/protected-database-hosts";

export const EVENT_SLUG = "ai-space-jam" as const;
export const PORTRAIT_DIR = "public/avatars/space-jam" as const;
export const PORTRAIT_PUBLIC_PREFIX = "/avatars/space-jam" as const;

/**
 * Primary protected host fragment (same as seed guards / B-5).
 * Sourced from config/protected-database-hosts.json.
 */
export const PRODUCTION_HOST_MARKER: string =
  DEFAULT_PROTECTED_DATABASE_HOSTS[0];

/**
 * The 16 AI Space Jam speakers. `slug` is the kebab-case of `name` produced
 * by portraitSlug() — must match public/avatars/space-jam/<slug>.webp and
 * the speaker entries in scripts/space-jam-portrait-briefs.json.
 *
 * Keep in lockstep with SPEAKERS in scripts/seed-ai-space-jam.ts and
 * role:"speaker" cast in scripts/space-jam-portrait-briefs.json.
 */
export const SPACE_JAM_SPEAKER_CAST = [
  { name: "Dr. Nebula Vex", slug: "dr-nebula-vex" },
  { name: "Cmdr. Quasar Lune", slug: "cmdr-quasar-lune" },
  { name: "Prof. Comet Ashford", slug: "prof-comet-ashford" },
  { name: "Capt. Solara Mink", slug: "capt-solara-mink" },
  { name: "Zeno Pulsar", slug: "zeno-pulsar" },
  { name: "Lyra Kest", slug: "lyra-kest" },
  { name: "Orion Vale", slug: "orion-vale" },
  { name: "Dr. Nova Helix", slug: "dr-nova-helix" },
  { name: "Atlas Rinn", slug: "atlas-rinn" },
  { name: "Mira Quill", slug: "mira-quill" },
  { name: "Juno Drift", slug: "juno-drift" },
  { name: "Pax Ellara", slug: "pax-ellara" },
  { name: "Rio Celeste", slug: "rio-celeste" },
  { name: "Vex Andromeda", slug: "vex-andromeda" },
  { name: "Iris Kalu", slug: "iris-kalu" },
  { name: "Titan Brooks", slug: "titan-brooks" },
] as const;

export type SpaceJamSpeaker = (typeof SPACE_JAM_SPEAKER_CAST)[number];

export function portraitSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Public URL path for a known speaker slug (leading slash, under /avatars). */
export function portraitPublicPath(slug: string): string {
  return `${PORTRAIT_PUBLIC_PREFIX}/${slug}.webp`;
}

/** Absolute repo-relative path to the committed webp. */
export function portraitFilePath(slug: string, repoRoot = process.cwd()): string {
  return path.join(repoRoot, PORTRAIT_DIR, `${slug}.webp`);
}

const SPEAKER_BY_SLUG: Map<string, SpaceJamSpeaker> = new Map(
  SPACE_JAM_SPEAKER_CAST.map((s) => [s.slug, s]),
);

/** Resolve a display name to the local portrait path, or null if not cast. */
export function speakerPortraitUrl(name: string | null | undefined): string | null {
  if (!name) return null;
  const slug = portraitSlug(name);
  if (!SPEAKER_BY_SLUG.has(slug)) return null;
  return portraitPublicPath(slug);
}

export function isDiceBearBotttsUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === "api.dicebear.com" &&
      parsed.pathname.includes("/bottts/")
    );
  } catch {
    return url.includes("api.dicebear.com") && url.includes("bottts");
  }
}

export function isForbiddenProductionHost(
  databaseUrl: string | undefined,
  force: string | undefined,
): boolean {
  if (!databaseUrl) return false;
  let host = "";
  try {
    host = new URL(databaseUrl).hostname;
  } catch {
    return false;
  }
  return matchesProtectedDatabaseHost(host) && force !== "1";
}

export function assertNotProductionDatabase(
  databaseUrl: string | undefined = process.env.DATABASE_URL,
  force: string | undefined = process.env.PORTRAIT_SYNC_FORCE,
  exitFn: (code: number) => void = (code) => process.exit(code),
): void {
  if (isForbiddenProductionHost(databaseUrl, force)) {
    console.error(
      "\n🛑 Refusing portrait sync: DATABASE_URL points at a protected Production host.\n" +
        "   Point DATABASE_URL at nonprod, or set PORTRAIT_SYNC_FORCE=1 only after\n" +
        "   Mark-authorized Production data mutation (#717).\n",
    );
    exitFn(1);
  }
}

/**
 * Completeness report for the 16-speaker cast vs committed art and the seed
 * PORTRAIT_SLUGS set. Pure enough for unit tests (pass seed source + file probe).
 */
export function checkSpeakerPortraitCompleteness(options: {
  seedSource: string;
  fileExists: (slug: string) => boolean;
  briefSpeakers?: ReadonlyArray<{ name: string; slug: string }>;
}): {
  ok: boolean;
  castCount: number;
  missingFiles: string[];
  slugNameMismatches: string[];
  seedMissingSlugs: string[];
  briefMismatches: string[];
} {
  const missingFiles: string[] = [];
  const slugNameMismatches: string[] = [];

  for (const speaker of SPACE_JAM_SPEAKER_CAST) {
    const derived = portraitSlug(speaker.name);
    if (derived !== speaker.slug) {
      slugNameMismatches.push(
        `${speaker.name}: slug '${speaker.slug}' !== portraitSlug '${derived}'`,
      );
    }
    if (!options.fileExists(speaker.slug)) {
      missingFiles.push(speaker.slug);
    }
  }

  const setSlice = options.seedSource.slice(
    options.seedSource.indexOf("const PORTRAIT_SLUGS"),
    options.seedSource.indexOf(
      "]);",
      options.seedSource.indexOf("const PORTRAIT_SLUGS"),
    ),
  );
  const inSeed = new Set(
    [...setSlice.matchAll(/"([a-z0-9-]+)"/g)].map((m) => m[1]),
  );
  const seedMissingSlugs = SPACE_JAM_SPEAKER_CAST.map((s) => s.slug).filter(
    (slug) => !inSeed.has(slug),
  );

  const briefMismatches: string[] = [];
  if (options.briefSpeakers) {
    const castBySlug: Map<string, string> = new Map(
      SPACE_JAM_SPEAKER_CAST.map((s) => [s.slug, s.name]),
    );
    const briefBySlug: Map<string, string> = new Map(
      options.briefSpeakers.map((s) => [s.slug, s.name]),
    );
    for (const [slug, name] of castBySlug) {
      if (!briefBySlug.has(slug)) {
        briefMismatches.push(`cast speaker '${slug}' missing from briefs`);
      } else if (briefBySlug.get(slug) !== name) {
        briefMismatches.push(
          `cast '${slug}' name '${name}' !== brief '${briefBySlug.get(slug)}'`,
        );
      }
    }
    for (const [slug] of briefBySlug) {
      if (!castBySlug.has(slug)) {
        briefMismatches.push(`brief speaker '${slug}' not in cast list`);
      }
    }
  }

  const ok =
    SPACE_JAM_SPEAKER_CAST.length === 16 &&
    missingFiles.length === 0 &&
    slugNameMismatches.length === 0 &&
    seedMissingSlugs.length === 0 &&
    briefMismatches.length === 0;

  return {
    ok,
    castCount: SPACE_JAM_SPEAKER_CAST.length,
    missingFiles,
    slugNameMismatches,
    seedMissingSlugs,
    briefMismatches,
  };
}

export type PortraitFieldUpdate = {
  table: "Session" | "SessionSpeaker" | "CfpSubmission";
  id: string;
  name: string;
  from: string | null;
  to: string;
};

export type PortraitSyncPlan = {
  eventId: string;
  eventSlug: string;
  updates: PortraitFieldUpdate[];
  alreadyCurrent: number;
  unmatchedDiceBearSessions: string[];
};

export type SessionRow = {
  id: string;
  speakerName: string | null;
  speakerPhoto: string | null;
  speakers: Array<{ id: string; name: string; imageUrl: string | null }>;
};

export type CfpRow = {
  id: string;
  firstName: string;
  lastName: string;
  photoUrl: string | null;
};

/**
 * Pure planner: given loaded rows for the event, decide which image fields
 * still need the local portrait path.
 */
export function planPortraitSync(
  eventId: string,
  eventSlug: string,
  sessions: SessionRow[],
  cfpSubmissions: CfpRow[],
): PortraitSyncPlan {
  const updates: PortraitFieldUpdate[] = [];
  let alreadyCurrent = 0;
  const unmatchedDiceBearSessions: string[] = [];

  for (const session of sessions) {
    const desiredPrimary = speakerPortraitUrl(session.speakerName);
    if (desiredPrimary) {
      if (session.speakerPhoto === desiredPrimary) {
        alreadyCurrent += 1;
      } else {
        updates.push({
          table: "Session",
          id: session.id,
          name: session.speakerName ?? "(null)",
          from: session.speakerPhoto,
          to: desiredPrimary,
        });
      }
    } else if (isDiceBearBotttsUrl(session.speakerPhoto)) {
      unmatchedDiceBearSessions.push(
        `session ${session.id} speakerName=${JSON.stringify(session.speakerName)} photo=${session.speakerPhoto}`,
      );
    }

    for (const sp of session.speakers) {
      const desired = speakerPortraitUrl(sp.name);
      if (!desired) {
        if (isDiceBearBotttsUrl(sp.imageUrl)) {
          unmatchedDiceBearSessions.push(
            `sessionSpeaker ${sp.id} name=${JSON.stringify(sp.name)} imageUrl=${sp.imageUrl}`,
          );
        }
        continue;
      }
      if (sp.imageUrl === desired) {
        alreadyCurrent += 1;
      } else {
        updates.push({
          table: "SessionSpeaker",
          id: sp.id,
          name: sp.name,
          from: sp.imageUrl,
          to: desired,
        });
      }
    }
  }

  for (const cfp of cfpSubmissions) {
    const fullName = `${cfp.firstName} ${cfp.lastName}`.trim();
    const desired = speakerPortraitUrl(fullName);
    if (!desired) continue;
    if (cfp.photoUrl === desired) {
      alreadyCurrent += 1;
    } else {
      updates.push({
        table: "CfpSubmission",
        id: cfp.id,
        name: fullName,
        from: cfp.photoUrl,
        to: desired,
      });
    }
  }

  return {
    eventId,
    eventSlug,
    updates,
    alreadyCurrent,
    unmatchedDiceBearSessions,
  };
}

export function summarizePortraitSyncPlan(plan: PortraitSyncPlan): {
  sessionUpdates: number;
  sessionSpeakerUpdates: number;
  cfpUpdates: number;
  total: number;
  alreadyCurrent: number;
  unmatchedDiceBear: number;
} {
  let sessionUpdates = 0;
  let sessionSpeakerUpdates = 0;
  let cfpUpdates = 0;
  for (const u of plan.updates) {
    if (u.table === "Session") sessionUpdates += 1;
    else if (u.table === "SessionSpeaker") sessionSpeakerUpdates += 1;
    else cfpUpdates += 1;
  }
  return {
    sessionUpdates,
    sessionSpeakerUpdates,
    cfpUpdates,
    total: plan.updates.length,
    alreadyCurrent: plan.alreadyCurrent,
    unmatchedDiceBear: plan.unmatchedDiceBearSessions.length,
  };
}

function parseArgs(argv: string[]): { apply: boolean } {
  return { apply: argv.includes("--apply") };
}

async function main(): Promise<void> {
  const { apply } = parseArgs(process.argv.slice(2));

  if (!process.env.DATABASE_URL) {
    console.error(
      "🛑 DATABASE_URL is not set. Export it explicitly before running this sync.",
    );
    process.exit(1);
  }

  assertNotProductionDatabase();

  const prisma = createPrismaClient();
  try {
    const event = await prisma.event.findUnique({
      where: { slug: EVENT_SLUG },
      select: { id: true, slug: true, name: true },
    });

    if (!event) {
      throw new Error(
        `Event "${EVENT_SLUG}" not found in this database. Seed the event first (scripts/seed-ai-space-jam.ts).`,
      );
    }
    if (event.slug !== EVENT_SLUG) {
      throw new Error(
        `HARD SAFETY: resolved event slug is '${event.slug}', expected '${EVENT_SLUG}'. Aborting.`,
      );
    }

    const sessions = await prisma.session.findMany({
      where: { eventId: event.id },
      select: {
        id: true,
        speakerName: true,
        speakerPhoto: true,
        speakers: {
          select: { id: true, name: true, imageUrl: true },
        },
      },
    });

    const cfpSubmissions = await prisma.cfpSubmission.findMany({
      where: { eventId: event.id },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        photoUrl: true,
      },
    });

    const plan = planPortraitSync(
      event.id,
      event.slug,
      sessions,
      cfpSubmissions,
    );
    const summary = summarizePortraitSyncPlan(plan);

    console.log(
      `\nAI Space Jam portrait sync (${apply ? "APPLY" : "dry-run"})`,
    );
    console.log(`  event: ${event.name} (${event.id})`);
    console.log(`  sessions scanned: ${sessions.length}`);
    console.log(`  cfp submissions scanned: ${cfpSubmissions.length}`);
    console.log(
      `  already current: ${summary.alreadyCurrent}; to update: ${summary.total}` +
        ` (Session ${summary.sessionUpdates}, SessionSpeaker ${summary.sessionSpeakerUpdates}, CfpSubmission ${summary.cfpUpdates})`,
    );

    if (plan.updates.length > 0) {
      console.log("\nPlanned updates:");
      for (const u of plan.updates) {
        console.log(
          `  ${u.table} ${u.id} (${u.name}): ${u.from ?? "(null)"} → ${u.to}`,
        );
      }
    }

    if (plan.unmatchedDiceBearSessions.length > 0) {
      console.warn(
        `\n⚠️  ${plan.unmatchedDiceBearSessions.length} DiceBear bottts URL(s) on non-cast names (left untouched):`,
      );
      for (const line of plan.unmatchedDiceBearSessions) {
        console.warn(`  ${line}`);
      }
    }

    if (!apply) {
      console.log(
        "\nDry-run only. Re-run with --apply to write portrait paths.\n",
      );
      return;
    }

    let sessionUpdated = 0;
    let speakerUpdated = 0;
    let cfpUpdated = 0;

    for (const u of plan.updates) {
      if (u.table === "Session") {
        await prisma.session.update({
          where: { id: u.id },
          data: { speakerPhoto: u.to },
        });
        sessionUpdated += 1;
      } else if (u.table === "SessionSpeaker") {
        await prisma.sessionSpeaker.update({
          where: { id: u.id },
          data: { imageUrl: u.to },
        });
        speakerUpdated += 1;
      } else {
        await prisma.cfpSubmission.update({
          where: { id: u.id },
          data: { photoUrl: u.to },
        });
        cfpUpdated += 1;
      }
    }

    console.log(
      `\nApplied: Session ${sessionUpdated}, SessionSpeaker ${speakerUpdated}, CfpSubmission ${cfpUpdated}.`,
    );

    // Verify no cast member still holds a DiceBear bottts URL.
    const verifySessions = await prisma.session.findMany({
      where: { eventId: event.id },
      select: {
        id: true,
        speakerName: true,
        speakerPhoto: true,
        speakers: { select: { id: true, name: true, imageUrl: true } },
      },
    });
    const verifyCfp = await prisma.cfpSubmission.findMany({
      where: { eventId: event.id },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        photoUrl: true,
      },
    });
    const verifyPlan = planPortraitSync(
      event.id,
      event.slug,
      verifySessions,
      verifyCfp,
    );
    const remainingCastUpdates = verifyPlan.updates.filter(
      (u) => speakerPortraitUrl(u.name) !== null || SPACE_JAM_SPEAKER_CAST.some(
        (s) => s.name === u.name,
      ),
    );
    const remainingDiceBear = verifyPlan.updates.filter((u) =>
      isDiceBearBotttsUrl(u.from),
    );

    if (remainingCastUpdates.length > 0 || remainingDiceBear.length > 0) {
      console.error(
        `WARNING: ${remainingCastUpdates.length} cast field(s) still need update after apply` +
          (remainingDiceBear.length
            ? ` (${remainingDiceBear.length} still DiceBear)`
            : "") +
          ".",
      );
      process.exitCode = 2;
    } else {
      console.log(
        "Verified: all cast Session / SessionSpeaker / CfpSubmission image fields point at local portraits.",
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  (process.argv[1].endsWith("sync-ai-space-jam-portraits.ts") ||
    process.argv[1].includes("sync-ai-space-jam-portraits"));

if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
