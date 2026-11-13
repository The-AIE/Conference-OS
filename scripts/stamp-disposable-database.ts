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
 *
 * Stamping refuses when:
 * - VERCEL_ENV is "production";
 * - DATABASE_URL is a known production host (the protected set, including
 *   PROTECTED_DATABASE_HOSTS) or is ambiguous (authority/driver
 *   disagreement, parse error, hostaddr override);
 * - the database already holds events, registrations, ticket orders,
 *   virtual registrations, or CRM contacts. A freshly migrated database
 *   has none.
 *
 * Stamp a database while it is new and empty. Never stamp a database you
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
 * Tables whose rows mean "someone's real data lives here". Seeded rows
 * count too: stamp before seeding, not after.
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
  const stamp = await readDisposableStamp(client);

  if (status) {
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
    const { count } = await client.disposableDatabaseStamp.deleteMany({
      where: { id: DISPOSABLE_STAMP_ID },
    });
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

  const existing = await countExistingData(client);
  if (existing.length > 0) {
    const summary = existing.map((row) => `${row.count} ${row.label}`).join(", ");
    io.error(
      `Refusing to stamp: this database already holds ${summary}. ` +
        "Stamp a new, empty database before seeding it. If you are certain this one is disposable, " +
        "run the script once with SEED_FORCE=1 instead.",
    );
    return 1;
  }

  const stampedBy = String(env.USER ?? env.USERNAME ?? "").trim() || null;
  await client.disposableDatabaseStamp.upsert({
    where: { id: DISPOSABLE_STAMP_ID },
    create: { id: DISPOSABLE_STAMP_ID, target, stampedBy },
    update: { target, stampedBy, createdAt: new Date() },
  });
  io.log(
    "Stamped disposable. Seed and purge scripts may now wipe this database when they connect " +
      "through this same DATABASE_URL host. Remove it with `npm run db:stamp-disposable -- --remove`.",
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
      console.error(err instanceof Error ? err.message : String(err));
      await client.$disconnect?.();
      process.exit(1);
    });
}
