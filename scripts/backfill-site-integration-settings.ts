/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

/**
 * One-time / idempotent backfill: seed SiteIntegrationSettings from Event
 * ESP + webinar columns (#658).
 *
 * SAFETY
 * ──────
 * - Dry-run is the default. Mutation requires `--apply`.
 * - If multiple distinct non-null ESP/webinar combos exist across events,
 *   this script REFUSES to pick one — report them and resolve in
 *   Site Admin → ESP (or re-run after aligning events).
 * - webinarApiKey is sealed with sealSiteWebinarApiKey before write.
 *   Never logs the opened key value.
 * - Agents must NOT run against production without an explicit ops decision
 *   (BACKFILL_FORCE=1 after key match + backup).
 *
 * Usage:
 *
 *   npx tsx scripts/backfill-site-integration-settings.ts
 *   npx tsx scripts/backfill-site-integration-settings.ts --apply
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import {
  DEFAULT_PROTECTED_DATABASE_HOSTS,
  matchesProtectedDatabaseHost,
} from "../src/lib/protected-database-hosts";
import {
  espConfigFingerprintKey,
  groupDistinctEventEspConfigs,
  type EventEspSourceRow,
} from "../src/lib/site-integration-settings-shared";
import {
  FIELD_AAD,
  isSecretsEncryptionConfigured,
  sealField,
} from "../src/lib/field-encryption";

export const PRODUCTION_HOST_MARKER: string =
  DEFAULT_PROTECTED_DATABASE_HOSTS[0];

export function isForbiddenProductionHost(
  databaseUrl: string | undefined,
  force: string | undefined,
): boolean {
  if (!databaseUrl) return false;
  if (force === "1") return false;
  let host = "";
  try {
    host = new URL(databaseUrl).hostname;
  } catch {
    // A connection string Prisma accepts but URL cannot parse must not
    // bypass the protected-host check -- fail closed rather than assume
    // non-production.
    return true;
  }
  return matchesProtectedDatabaseHost(host);
}

/**
 * Returns true when it is safe for `main` to continue. Callers MUST stop
 * on `false` -- the default `exitFn` (`process.exit`) never returns, but
 * the injection seam exists for tests, so a caller that ignores the return
 * value can fall through to the apply path against a protected host if a
 * non-default `exitFn` is ever passed and returns instead of exiting.
 */
export function assertNotProductionDatabase(
  databaseUrl: string | undefined = process.env.DATABASE_URL,
  force: string | undefined = process.env.BACKFILL_FORCE,
  exitFn: (code: number) => void = (code) => process.exit(code),
): boolean {
  if (isForbiddenProductionHost(databaseUrl, force)) {
    console.error(
      "\n🛑 Refusing backfill: DATABASE_URL points at a protected production host.\n" +
        "   Point DATABASE_URL at a non-prod branch, or set BACKFILL_FORCE=1\n" +
        "   only after an explicit ops decision (key match + backup verified).\n",
    );
    exitFn(1);
    return false;
  }
  return true;
}

function parseArgs(argv: string[]): { apply: boolean } {
  return { apply: argv.includes("--apply") };
}

async function main(): Promise<void> {
  const { apply } = parseArgs(process.argv.slice(2));
  if (!assertNotProductionDatabase()) {
    return;
  }

  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set.");
    process.exit(1);
  }

  const prisma = createPrismaClient();
  try {
    const existing = await prisma.siteIntegrationSettings.findFirst({
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        espEnabled: true,
        espProvider: true,
        espListId: true,
        webinarApiKey: true,
      },
    });

    if (existing) {
      console.log(
        "SiteIntegrationSettings already exists — nothing to backfill.",
      );
      console.log(
        JSON.stringify(
          {
            id: existing.id,
            espEnabled: existing.espEnabled,
            espProvider: existing.espProvider,
            espListId: existing.espListId,
            webinarApiKeyConfigured: Boolean(existing.webinarApiKey?.trim()),
            // Never print webinarApiKey contents.
          },
          null,
          2,
        ),
      );
      return;
    }

    const events: EventEspSourceRow[] = await prisma.event.findMany({
      select: {
        id: true,
        slug: true,
        name: true,
        espEnabled: true,
        espProvider: true,
        espListId: true,
        webinarApiKey: true,
      },
      orderBy: [{ startDate: "desc" }, { name: "asc" }],
    });

    const groups = groupDistinctEventEspConfigs(events);

    console.log(
      `Events scanned: ${events.length}; distinct ESP/webinar combos with data: ${groups.length}`,
    );
    console.log(
      `SECRETS_ENCRYPTION_KEY configured: ${isSecretsEncryptionConfigured() ? "yes" : "no (plaintext dual-write for local/dev)"}`,
    );

    if (groups.length === 0) {
      console.log(
        "No per-event ESP/webinar configuration found. Site row not created.",
      );
      console.log(
        "Configure later via Site Admin → ESP, or re-run after events have values.",
      );
      return;
    }

    for (const [i, group] of groups.entries()) {
      console.log(
        `\n[${i + 1}] key=${espConfigFingerprintKey(group.fingerprint)}`,
      );
      console.log(
        `    enabled=${group.fingerprint.espEnabled} provider=${group.fingerprint.espProvider} listId=${group.fingerprint.espListId} webinarKey=${group.fingerprint.hasWebinarApiKey ? "present" : "absent"}`,
      );
      console.log(
        `    events: ${group.events.map((e) => `${e.slug} (${e.name})`).join(", ")}`,
      );
    }

    if (groups.length > 1) {
      console.error(
        "\n🛑 Multiple distinct configurations — refusing to auto-pick.\n" +
          "   Open /organizer/admin/esp as a site admin and choose which\n" +
          "   combination becomes the deployment default, or align events\n" +
          "   first and re-run this script.\n",
      );
      process.exitCode = 2;
      return;
    }

    const only = groups[0]!;
    if (!apply) {
      console.log(
        "\nDry-run (default). Would seed SiteIntegrationSettings from the single unanimous combo.",
      );
      console.log("Re-run with --apply to write.");
      return;
    }

    const sealedKey = sealField(
      only.webinarApiKeyPlain,
      FIELD_AAD.SITE_WEBINAR_API_KEY,
    );
    const created = await prisma.siteIntegrationSettings.create({
      data: {
        espEnabled: only.fingerprint.espEnabled,
        espProvider: only.fingerprint.espProvider,
        espListId: only.fingerprint.espListId,
        webinarApiKey: sealedKey,
      },
    });
    console.log(
      "\nCreated SiteIntegrationSettings:",
      JSON.stringify(
        {
          id: created.id,
          espEnabled: created.espEnabled,
          espProvider: created.espProvider,
          espListId: created.espListId,
          webinarApiKeyConfigured: Boolean(created.webinarApiKey?.trim()),
        },
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module || process.argv[1]?.includes("backfill-site-integration-settings")) {
  main().catch((err) => {
    console.error(
      "Backfill failed:",
      err instanceof Error ? err.message : "unknown error",
    );
    process.exit(1);
  });
}
