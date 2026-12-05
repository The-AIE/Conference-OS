/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Stamp the database behind DATABASE_URL as disposable (#45), so seed and
 * purge scripts may wipe it without SEED_FORCE.
 *
 *   npm run db:stamp-disposable              # stamp (refuses if unsafe)
 *   npm run db:stamp-disposable -- --status  # report, change nothing
 *   npm run db:stamp-disposable -- --remove  # delete the stamp
 *   npm run db:stamp-disposable -- --existing-data --confirm-target <host>
 *
 * Stamping refuses when:
 * - VERCEL_ENV is "production";
 * - DATABASE_URL is a known production host (the protected set, including
 *   PROTECTED_DATABASE_HOSTS) or is ambiguous (authority/driver
 *   disagreement, parse error, hostaddr override);
 * - the database already holds events, registrations, ticket orders,
 *   virtual registrations, or CRM contacts, unless --existing-data and
 *   --confirm-target <host> explicitly authorize stamping fixture data.
 *
 * Prefer stamping a database while it is new and empty. Never stamp a database you
 * will run production on: a stamp lets the seed delete everything in it.
 */

import { createPrismaClient } from "@/lib/prisma-factory";
import {
  DISPOSABLE_STAMP_ID,
  disposableStampTarget,
  readDisposableStamp,
  type DisposableStampClient,
} from "@/lib/disposable-database-stamp";
import { isMainModule } from "./lib/is-main.mjs";

type CountDelegate = { count(): Promise<number> };

/** Prisma surface the stamp command needs. Tests pass a fake. */
export interface StampCommandClient extends DisposableStampClient {
  disposableDatabaseStamp: DisposableStampClient["disposableDatabaseStamp"] & {
    upsert(args: {
      where: { id: string };
      create: { id: string; target: string; stampedBy: string | null };
      update: { target: string; stampedBy: string | null; createdAt: Date };
    }): Promise<unknown>;
    deleteMany(args: { where: { id: string } }): Promise<{ count: number }>;
  };
  event: CountDelegate;
  registration: CountDelegate;
  ticketOrder: CountDelegate;
  virtualRegistration: CountDelegate;
  crmContact: CountDelegate;
  $disconnect?(): Promise<void>;
}

export type StampCommandIo = {
  log: (line: string) => void;
  error: (line: string) => void;
};

/**
 * Tables whose rows block the default stamp path. Seeded rows count too;
 * stamping them requires the explicit existing-data override.
 */
export const DATA_TABLES = [
  ["events", "event"],
  ["registrations", "registration"],
  ["ticket orders", "ticketOrder"],
  ["virtual registrations", "virtualRegistration"],
  ["CRM contacts", "crmContact"],
] as const;

export async function countExistingData(
  client: StampCommandClient,
): Promise<{ label: string; count: number }[]> {
  const found: { label: string; count: number }[] = [];
  for (const [label, delegate] of DATA_TABLES) {
    const count = await client[delegate].count();
    if (count > 0) found.push({ label, count });
  }
  return found;
}

function stampFailureDetail(error: unknown, databaseUrl: string): string {
  if (!(error instanceof Error)) return "Unknown error";

  const message = error.message.trim();
  if (!message) return "Error";

  const exactRedacted = databaseUrl
    ? message.split(databaseUrl).join("[REDACTED_DATABASE_URL]")
    : message;
  return exactRedacted
    .replace(
      /\b((?:postgres(?:ql)?|prisma):\/\/)([^@\s/]+)@/gi,
      "$1[REDACTED]@",
    )
    .replace(
      /(\b(?:password|pass|pwd|api_?key)\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s;&]+)/gi,
      "$1[REDACTED]",
    );
}

export async function runStampCommand(
  argv: string[],
  env: Record<string, string | undefined>,
  client: StampCommandClient,
  io: StampCommandIo = { log: console.log, error: console.error },
): Promise<number> {
  const remove = argv.includes("--remove");
  const status = argv.includes("--status");
  const databaseUrl = env.DATABASE_URL;

  if (!databaseUrl || !databaseUrl.trim()) {
    io.error("DATABASE_URL is not set. Point it at the database to stamp.");
    return 1;
  }

  const target = disposableStampTarget(databaseUrl, env);
  const existingData = argv.includes("--existing-data");
  let confirmTarget: string | undefined;
  let missingConfirmTarget = false;
  const seen = new Set<string>();
  let invalidArguments = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const equalsConfirmation = arg.startsWith("--confirm-target=");
    const flag = equalsConfirmation ? "--confirm-target" : arg;
    if (
      flag === "--existing-data" ||
      flag === "--confirm-target" ||
      flag === "--status" ||
      flag === "--remove"
    ) {
      if (seen.has(flag)) invalidArguments = true;
      seen.add(flag);
      if (flag === "--confirm-target") {
        const value = equalsConfirmation ? arg.slice("--confirm-target=".length) : argv[index + 1];
        if (value === undefined || (!equalsConfirmation && value.startsWith("-"))) {
          missingConfirmTarget = true;
        } else {
          confirmTarget = value;
          if (value === "") missingConfirmTarget = true;
          if (!equalsConfirmation) index += 1;
        }
      }
    } else {
      invalidArguments = true;
    }
  }
  if (
    invalidArguments ||
    (status && remove) ||
    ((existingData || seen.has("--confirm-target")) && (status || remove)) ||
    (seen.has("--confirm-target") && !existingData)
  ) {
    io.error(
      "Invalid arguments. Use no flags, --status, --remove, or --existing-data --confirm-target <host>.",
    );
    return 1;
  }

  if (status) {
    const stamp = await readDisposableStamp(client);
    if (!stamp) {
      io.log("Not stamped. Seed and purge scripts treat this database as protected unless it is localhost.");
    } else if (target !== null && stamp.target === target) {
      io.log(
        `Stamped disposable${stamp.stampedBy ? ` by ${stamp.stampedBy}` : ""}` +
          `${stamp.createdAt ? ` on ${stamp.createdAt.toISOString()}` : ""}. Seed and purge scripts may wipe it.`,
      );
    } else {
      io.log(
        "A stamp exists but was made through a different connection target, so it does not count here " +
          "(a restored or branched copy, or a different host form such as pooler vs direct).",
      );
    }
    return 0;
  }

  if (remove) {
    let count: number;
    try {
      ({ count } = await client.disposableDatabaseStamp.deleteMany({
        where: { id: DISPOSABLE_STAMP_ID },
      }));
    } catch (error: unknown) {
      io.error(`Failed to remove disposable database stamp: ${stampFailureDetail(error, databaseUrl)}`);
      return 1;
    }
    io.log(
      count > 0
        ? "Stamp removed. A stamp no longer allows seed or purge scripts here; " +
            "localhost and SEED_FORCE=1 still do."
        : "No stamp to remove.",
    );
    return 0;
  }

  if (String(env.VERCEL_ENV ?? "").trim().toLowerCase() === "production") {
    io.error("Refusing to stamp: VERCEL_ENV is production.");
    return 1;
  }

  if (target === null) {
    io.error(
      "Refusing to stamp: DATABASE_URL is a known production host, is listed in PROTECTED_DATABASE_HOSTS, " +
        "names no database, or is ambiguous (conflicting hosts, a hostaddr override, or a URL that does not parse).",
    );
    return 1;
  }

  const expectedHost = (JSON.parse(target) as [string, ...unknown[]])[0];
  if (existingData && (missingConfirmTarget || confirmTarget !== expectedHost)) {
    io.error(
      `Refusing to stamp: --existing-data requires --confirm-target ${expectedHost} (exact host). Target: ${target}.`,
    );
    return 1;
  }

  let existing: { label: string; count: number }[];
  try {
    existing = await countExistingData(client);
    if (existing.length > 0 && !existingData) {
      const summary = existing.map((row) => `${row.count} ${row.label}`).join(", ");
      io.error(
        `Refusing to stamp: this database already holds ${summary}. ` +
          "Stamp a new, empty database before seeding it. If this fixture database is disposable, " +
          `verify target ${target} and rerun with --existing-data --confirm-target ${expectedHost}. ` +
          "SEED_FORCE=1 authorizes only one destructive run and does not create a stamp.",
      );
      return 1;
    }

    const operator = String(env.USER ?? env.USERNAME ?? "").trim();
    const stampedBy = existingData
      ? `${operator ? `${operator} ` : ""}(existing-data)`
      : operator || null;
    await client.disposableDatabaseStamp.upsert({
      where: { id: DISPOSABLE_STAMP_ID },
      create: { id: DISPOSABLE_STAMP_ID, target, stampedBy },
      update: { target, stampedBy, createdAt: new Date() },
    });
  } catch (error: unknown) {
    // A failed count or atomic upsert must never be reported as a successful stamp.
    io.error(`Failed to stamp disposable database: ${stampFailureDetail(error, databaseUrl)}`);
    return 1;
  }

  if (existingData) {
    io.log(existing.length > 0
      ? `Existing data: ${existing.map((row) => `${row.count} ${row.label}`).join(", ")}.`
      : "No rows found in the counted tables.");
  }
  io.log(
    `Stamped disposable target ${target}. Seed and purge scripts may now wipe this database when they connect ` +
      "through this same DATABASE_URL target. Remove it with `npm run db:stamp-disposable -- --remove`.",
  );
  return 0;
}

if (isMainModule(import.meta.url)) {
  const client = createPrismaClient() as unknown as StampCommandClient;
  runStampCommand(process.argv.slice(2), process.env, client)
    .then(async (code) => {
      await client.$disconnect?.();
      process.exit(code);
    })
    .catch(async (err: unknown) => {
      console.error(stampFailureDetail(err, process.env.DATABASE_URL ?? ""));
      await client.$disconnect?.();
      process.exit(1);
    });
}
