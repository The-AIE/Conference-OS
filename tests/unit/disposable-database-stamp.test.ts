/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * Disposable-database stamps (#45): the stamp target, the stamp check,
 * the seed guard that honours it, and the `db:stamp-disposable` command.
 * No database: the Prisma surface is a small in-memory fake.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DISPOSABLE_STAMP_ID,
  disposableStampTarget,
  isStampedDisposableDatabase,
  overriddenByDisposableStamp,
  readDisposableStamp,
  type DisposableStampClient,
} from "@/lib/disposable-database-stamp";
import { assertSeedTargetAllowed } from "../../prisma/seed";
import {
  runStampCommand,
  type StampCommandClient,
} from "../../scripts/stamp-disposable-database";

// An operator's own dev branch: not on any list, so the strict guard
// refuses it and only a stamp can open it.
const DEV_URL =
  "postgresql://u:p@ep-quiet-river-a1b2c3d4-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require";
const DEV_DIRECT_URL =
  "postgresql://u:p@ep-quiet-river-a1b2c3d4.us-east-2.aws.neon.tech/neondb?sslmode=require";
const OTHER_DEV_URL =
  "postgresql://u:p@ep-calm-lake-e5f6a7b8-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require";
// Canonical production endpoint from config/install-database-map.json.
const PROD_URL =
  "postgresql://u:p@ep-noisy-wildflower-amb4t05z-pooler.us-east-2.aws.neon.tech/neondb";
const SELF_HOSTED_PROD_URL =
  "postgresql://u:p@db.acme-events.example:5432/conferenceos?sslmode=require";

/** The JSON target tuple disposableStampTarget produces. */
function target(host: string, port: number, database: string, selectors: string[] = []): string {
  return JSON.stringify([host, port, database, selectors]);
}

/**
 * What PROD_URL's target would be if production were not excluded, so a
 * test that still refuses it proves the production check, not a mismatch.
 */
const PROD_LITERAL_TARGET = target(
  "ep-noisy-wildflower-amb4t05z-pooler.us-east-2.aws.neon.tech",
  5432,
  "neondb",
);

function stampClient(target: string | null): DisposableStampClient & { reads: number } {
  const client = {
    reads: 0,
    disposableDatabaseStamp: {
      findUnique: async () => {
        client.reads += 1;
        return target === null ? null : { target, stampedBy: "dev", createdAt: new Date(0) };
      },
    },
  };
  return client;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("disposableStampTarget", () => {
  it("binds to the driver host, port, and database", () => {
    expect(disposableStampTarget(DEV_URL, {})).toBe(
      target("ep-quiet-river-a1b2c3d4-pooler.us-east-2.aws.neon.tech", 5432, "neondb"),
    );
    expect(disposableStampTarget("postgresql://postgres@localhost:5433/cos", {})).toBe(
      target("localhost", 5433, "cos"),
    );
  });

  it("refuses a URL that names no database (pg would fall back to PGDATABASE or the user)", () => {
    expect(disposableStampTarget("postgresql://postgres@localhost", {})).toBeNull();
    expect(disposableStampTarget("postgresql://postgres@localhost:5432/", {})).toBeNull();
  });

  it("uses PGPORT when the URL has no port, as pg does", () => {
    const url = "postgresql://u@db.example/app";
    expect(disposableStampTarget(url, {})).toBe(target("db.example", 5432, "app"));
    expect(disposableStampTarget(url, { PGPORT: "5433" })).toBe(target("db.example", 5433, "app"));
    // an explicit port in the URL wins over PGPORT
    expect(disposableStampTarget("postgresql://u@db.example:6000/app", { PGPORT: "5433" })).toBe(
      target("db.example", 6000, "app"),
    );
  });

  it("keeps database names exact, including spaces", () => {
    expect(disposableStampTarget("postgresql://u@db.example/%20dev%20", {})).not.toBe(
      disposableStampTarget("postgresql://u@db.example/dev", {}),
    );
  });

  it("cannot be forged by a database name that looks like a selector", () => {
    const forged = disposableStampTarget(
      "postgresql://u@ep-quiet-river-a1b2c3d4-pooler.us-east-2.aws.neon.tech/neondb%7Cep-quiet-river-a1b2c3d4",
      {},
    );
    const real = disposableStampTarget(
      "postgresql://u@ep-quiet-river-a1b2c3d4-pooler.us-east-2.aws.neon.tech/neondb?options=endpoint%3Dep-quiet-river-a1b2c3d4",
      {},
    );
    expect(forged).not.toBeNull();
    expect(real).not.toBeNull();
    expect(forged).not.toBe(real);
  });

  it("treats another database on the same server as a different target", () => {
    expect(disposableStampTarget("postgresql://u@db.example:5432/conferenceos_dev")).not.toBe(
      disposableStampTarget("postgresql://u@db.example:5432/conferenceos"),
    );
  });

  it("treats pooler and direct hosts as different targets", () => {
    expect(disposableStampTarget(DEV_URL)).not.toBe(disposableStampTarget(DEV_DIRECT_URL));
  });

  it("uses the query host the driver connects to, not the URL authority", () => {
    const url =
      "postgresql://u:p@/neondb?host=ep-quiet-river-a1b2c3d4-pooler.us-east-2.aws.neon.tech";
    expect(disposableStampTarget(url, {})).toBe(
      target("ep-quiet-river-a1b2c3d4-pooler.us-east-2.aws.neon.tech", 5432, "neondb"),
    );
  });

  it("includes a Neon endpoint selector in the target", () => {
    const url = `${DEV_URL}&options=endpoint%3Dep-quiet-river-a1b2c3d4`;
    expect(disposableStampTarget(url, {})).toBe(
      target("ep-quiet-river-a1b2c3d4-pooler.us-east-2.aws.neon.tech", 5432, "neondb", [
        "ep-quiet-river-a1b2c3d4",
      ]),
    );
  });

  it("returns null for a known production host", () => {
    expect(disposableStampTarget(PROD_URL)).toBeNull();
  });

  it("returns null for a host listed in PROTECTED_DATABASE_HOSTS", () => {
    expect(disposableStampTarget(SELF_HOSTED_PROD_URL)).not.toBeNull();
    vi.stubEnv("PROTECTED_DATABASE_HOSTS", "db.acme-events.example");
    expect(disposableStampTarget(SELF_HOSTED_PROD_URL)).toBeNull();
  });

  it("returns null when a production selector hides behind a dev host", () => {
    const url = `${DEV_URL}&options=endpoint%3Dep-noisy-wildflower-amb4t05z`;
    expect(disposableStampTarget(url)).toBeNull();
  });

  it("returns null for ambiguous or missing URLs", () => {
    // authority and query host disagree
    expect(
      disposableStampTarget(
        "postgresql://u:p@ep-quiet-river-a1b2c3d4.us-east-2.aws.neon.tech/db?host=ep-calm-lake-e5f6a7b8.us-east-2.aws.neon.tech",
      ),
    ).toBeNull();
    // numeric hostaddr override
    expect(disposableStampTarget(`${DEV_URL}&hostaddr=203.0.113.42`)).toBeNull();
    expect(disposableStampTarget(undefined)).toBeNull();
    expect(disposableStampTarget("   ")).toBeNull();
    expect(disposableStampTarget("not a url")).toBeNull();
  });
});

describe("isStampedDisposableDatabase", () => {
  it("is true only when the stamp names this URL's target", async () => {
    const target = disposableStampTarget(DEV_URL);
    expect(await isStampedDisposableDatabase(DEV_URL, stampClient(target))).toBe(true);
  });

  it("is false with no stamp", async () => {
    expect(await isStampedDisposableDatabase(DEV_URL, stampClient(null))).toBe(false);
  });

  it("is false when the stamp travelled from another database (restore or branch)", async () => {
    const copiedFrom = disposableStampTarget(OTHER_DEV_URL);
    expect(await isStampedDisposableDatabase(DEV_URL, stampClient(copiedFrom))).toBe(false);
  });

  it("is false for the direct host when the stamp was made through the pooler", async () => {
    const target = disposableStampTarget(DEV_URL);
    expect(await isStampedDisposableDatabase(DEV_DIRECT_URL, stampClient(target))).toBe(false);
  });

  it("never opens a known production host, and does not even read the stamp", async () => {
    const client = stampClient(PROD_LITERAL_TARGET);
    expect(await isStampedDisposableDatabase(PROD_URL, client)).toBe(false);
    expect(client.reads).toBe(0);
  });

  it("never calls a client factory for a production URL", async () => {
    const factory = vi.fn(() => stampClient("anything"));
    expect(await isStampedDisposableDatabase(PROD_URL, factory)).toBe(false);
    expect(factory).not.toHaveBeenCalled();
    expect(await isStampedDisposableDatabase(DEV_URL, factory)).toBe(false);
    expect(factory).toHaveBeenCalledTimes(1);
  });

  it("treats an unreadable stamp (missing table) as no stamp", async () => {
    const client: DisposableStampClient = {
      disposableDatabaseStamp: {
        findUnique: async () => {
          throw new Error('The table "DisposableDatabaseStamp" does not exist');
        },
      },
    };
    expect(await readDisposableStamp(client)).toBeNull();
    expect(await isStampedDisposableDatabase(DEV_URL, client)).toBe(false);
  });

  it("logs why a destructive run was allowed", async () => {
    const lines: string[] = [];
    const ok = await overriddenByDisposableStamp(
      DEV_URL,
      stampClient(disposableStampTarget(DEV_URL)),
      (l) => lines.push(l),
    );
    expect(ok).toBe(true);
    expect(lines.join("\n")).toMatch(/stamped disposable/);
  });
});

describe("prisma/seed.ts assertSeedTargetAllowed", () => {
  it("refuses an unlisted dev host that has no stamp", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const exitFn = vi.fn();
    await assertSeedTargetAllowed(stampClient(null), DEV_URL, undefined, exitFn);
    expect(exitFn).toHaveBeenCalledWith(1);
  });

  it("seeds an unlisted dev host that carries a matching stamp", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const exitFn = vi.fn();
    await assertSeedTargetAllowed(
      stampClient(disposableStampTarget(DEV_URL)),
      DEV_URL,
      undefined,
      exitFn,
    );
    expect(exitFn).not.toHaveBeenCalled();
  });

  it("still refuses production when a stamp row is present", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const exitFn = vi.fn();
    await assertSeedTargetAllowed(
      stampClient(PROD_LITERAL_TARGET),
      PROD_URL,
      undefined,
      exitFn,
    );
    expect(exitFn).toHaveBeenCalledWith(1);
  });

  it("does not read the stamp for localhost or with SEED_FORCE=1", async () => {
    const client = stampClient(null);
    const exitFn = vi.fn();
    await assertSeedTargetAllowed(client, "postgresql://postgres@localhost:5432/cos", undefined, exitFn);
    await assertSeedTargetAllowed(client, PROD_URL, "1", exitFn);
    expect(exitFn).not.toHaveBeenCalled();
    expect(client.reads).toBe(0);
  });
});

type FakeDb = StampCommandClient & {
  rows: { id: string; target: string; stampedBy: string | null; createdAt: Date }[];
};

function fakeDb(counts: Partial<Record<"event" | "registration" | "ticketOrder" | "virtualRegistration" | "crmContact", number>> = {}): FakeDb {
  const db = {
    rows: [] as FakeDb["rows"],
    disposableDatabaseStamp: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        db.rows.find((row) => row.id === where.id) ?? null,
      upsert: async ({
        where,
        create,
        update,
      }: {
        where: { id: string };
        create: { id: string; target: string; stampedBy: string | null };
        update: { target: string; stampedBy: string | null; createdAt: Date };
      }) => {
        const existing = db.rows.find((row) => row.id === where.id);
        if (existing) Object.assign(existing, update);
        else db.rows.push({ ...create, createdAt: new Date() });
        return null;
      },
      deleteMany: async ({ where }: { where: { id: string } }) => {
        const before = db.rows.length;
        db.rows = db.rows.filter((row) => row.id !== where.id);
        return { count: before - db.rows.length };
      },
    },
    event: { count: async () => counts.event ?? 0 },
    registration: { count: async () => counts.registration ?? 0 },
    ticketOrder: { count: async () => counts.ticketOrder ?? 0 },
    virtualRegistration: { count: async () => counts.virtualRegistration ?? 0 },
    crmContact: { count: async () => counts.crmContact ?? 0 },
  };
  return db as unknown as FakeDb;
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, io: { log: (l: string) => out.push(l), error: (l: string) => err.push(l) } };
}

describe("db:stamp-disposable command", () => {
  it("stamps an empty, unlisted database with this URL's target", async () => {
    const db = fakeDb();
    const { io: sink } = io();
    const code = await runStampCommand([], { DATABASE_URL: DEV_URL, USER: "dev" }, db, sink);
    expect(code).toBe(0);
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({
      id: DISPOSABLE_STAMP_ID,
      target: disposableStampTarget(DEV_URL),
      stampedBy: "dev",
    });
    expect(await isStampedDisposableDatabase(DEV_URL, db)).toBe(true);
  });

  it("refuses a database that already holds attendee or order data", async () => {
    const db = fakeDb({ registration: 3, crmContact: 12 });
    const { err, io: sink } = io();
    const code = await runStampCommand([], { DATABASE_URL: DEV_URL }, db, sink);
    expect(code).toBe(1);
    expect(db.rows).toHaveLength(0);
    expect(err.join("\n")).toMatch(/3 registrations, 12 CRM contacts/);
  });

  it("refuses a database that already has events, even before registration opens", async () => {
    const db = fakeDb({ event: 1 });
    const { err, io: sink } = io();
    expect(await runStampCommand([], { DATABASE_URL: DEV_URL }, db, sink)).toBe(1);
    expect(db.rows).toHaveLength(0);
    expect(err.join("\n")).toMatch(/1 events/);
  });

  it("refuses a known production host", async () => {
    const db = fakeDb();
    const { io: sink } = io();
    expect(await runStampCommand([], { DATABASE_URL: PROD_URL }, db, sink)).toBe(1);
    expect(db.rows).toHaveLength(0);
  });

  it("refuses a host listed in PROTECTED_DATABASE_HOSTS", async () => {
    vi.stubEnv("PROTECTED_DATABASE_HOSTS", "db.acme-events.example");
    const db = fakeDb();
    const { io: sink } = io();
    expect(await runStampCommand([], { DATABASE_URL: SELF_HOSTED_PROD_URL }, db, sink)).toBe(1);
    expect(db.rows).toHaveLength(0);
  });

  it("refuses when VERCEL_ENV is production", async () => {
    const db = fakeDb();
    const { io: sink } = io();
    expect(
      await runStampCommand([], { DATABASE_URL: DEV_URL, VERCEL_ENV: "production" }, db, sink),
    ).toBe(1);
    expect(db.rows).toHaveLength(0);
  });

  it("refuses without DATABASE_URL", async () => {
    const db = fakeDb();
    const { io: sink } = io();
    expect(await runStampCommand([], {}, db, sink)).toBe(1);
    expect(db.rows).toHaveLength(0);
  });

  it("removes the stamp with --remove, even when data has arrived since", async () => {
    const db = fakeDb();
    const { io: sink } = io();
    await runStampCommand([], { DATABASE_URL: DEV_URL }, db, sink);
    expect(db.rows).toHaveLength(1);
    const code = await runStampCommand(["--remove"], { DATABASE_URL: DEV_URL }, fakeWithRows(db, { registration: 50 }), sink);
    expect(code).toBe(0);
    expect(db.rows).toHaveLength(0);
    expect(await isStampedDisposableDatabase(DEV_URL, db)).toBe(false);
  });

  it("reports status without changing anything", async () => {
    const db = fakeDb();
    const first = io();
    await runStampCommand(["--status"], { DATABASE_URL: DEV_URL }, db, first.io);
    expect(first.out.join("\n")).toMatch(/Not stamped/);
    expect(db.rows).toHaveLength(0);

    await runStampCommand([], { DATABASE_URL: DEV_URL }, db, io().io);
    const second = io();
    await runStampCommand(["--status"], { DATABASE_URL: DEV_URL }, db, second.io);
    expect(second.out.join("\n")).toMatch(/Stamped disposable/);

    const third = io();
    await runStampCommand(["--status"], { DATABASE_URL: DEV_DIRECT_URL }, db, third.io);
    expect(third.out.join("\n")).toMatch(/does not count here/);
  });
});

/** Same stamp rows, different table counts (data arrived after stamping). */
function fakeWithRows(db: FakeDb, counts: Parameters<typeof fakeDb>[0]): FakeDb {
  const next = fakeDb(counts);
  next.disposableDatabaseStamp = db.disposableDatabaseStamp;
  return next;
}
