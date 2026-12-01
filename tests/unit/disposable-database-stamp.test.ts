/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { PROD_ENDPOINT } from "../fixtures/operator-identifiers.mjs";


/**
 * Disposable-database stamps (#45): the stamp target, the stamp check,
 * the seed guard that honours it, and the `db:stamp-disposable` command.
 * No database: the Prisma surface is a small in-memory fake.
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type * as PrismaFactory from "@/lib/prisma-factory";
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
  DATA_TABLES,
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
  `postgresql://u:p@${PROD_ENDPOINT}-pooler.us-east-2.aws.neon.tech/neondb`;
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
  `${PROD_ENDPOINT}-pooler.us-east-2.aws.neon.tech`,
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
    const url = `${DEV_URL}&options=endpoint%3D${PROD_ENDPOINT}`;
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

  it("redacts credentials when removing a stamp fails", async () => {
    const db = fakeDb();
    vi.spyOn(db.disposableDatabaseStamp, "deleteMany").mockRejectedValue(
      new Error("remove failed: host=db.example password=remove-secret user=operator"),
    );
    const sink = io();
    expect(await runStampCommand(["--remove"], { DATABASE_URL: DEV_URL }, db, sink.io)).toBe(1);
    expect(sink.err.join("\n")).toContain("remove failed: host=db.example");
    expect(sink.err.join("\n")).not.toContain("remove-secret");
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


const DEV_HOST = "ep-quiet-river-a1b2c3d4-pooler.us-east-2.aws.neon.tech";
const EXISTING_ARGS = ["--existing-data", "--confirm-target", DEV_HOST];

function observeDb(db: FakeDb) {
  return {
    counts: DATA_TABLES.map(([, table]) => vi.spyOn(db[table], "count")),
    read: vi.spyOn(db.disposableDatabaseStamp, "findUnique"),
    upsert: vi.spyOn(db.disposableDatabaseStamp, "upsert"),
    remove: vi.spyOn(db.disposableDatabaseStamp, "deleteMany"),
  };
}

function expectNoCountsOrWrites(observed: ReturnType<typeof observeDb>) {
  for (const count of observed.counts) expect(count).not.toHaveBeenCalled();
  expect(observed.upsert).not.toHaveBeenCalled();
  expect(observed.remove).not.toHaveBeenCalled();
}

describe("existing-data stamp override", () => {
  it("stamps fixtures, reports every counted table, and persists the audit marker for status", async () => {
    const db = fakeDb({ event: 1, registration: 2, ticketOrder: 3, virtualRegistration: 4, crmContact: 5 });
    const observed = observeDb(db);
    const sink = io();
    expect(await runStampCommand(EXISTING_ARGS, { DATABASE_URL: DEV_URL, USER: " operator " }, db, sink.io)).toBe(0);
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({ target: disposableStampTarget(DEV_URL), stampedBy: "operator (existing-data)" });
    expect(sink.out.join("\n")).toContain("1 events, 2 registrations, 3 ticket orders, 4 virtual registrations, 5 CRM contacts");
    expect(observed.upsert).toHaveBeenCalledTimes(1);
    for (const count of observed.counts) expect(count).toHaveBeenCalledTimes(1);
    const status = io();
    expect(await runStampCommand(["--status"], { DATABASE_URL: DEV_URL }, db, status.io)).toBe(0);
    expect(status.out.join("\n")).toContain(`by ${db.rows[0].stampedBy} on`);
  });

  it.each([
    [{ USERNAME: " windows " }, "windows (existing-data)"],
    [{ USER: " preferred ", USERNAME: "other" }, "preferred (existing-data)"],
    [{}, "(existing-data)"],
    [{ USER: "   " }, "(existing-data)"],
  ])("marks an override with operator environment %j", async (operatorEnv, stampedBy) => {
    const db = fakeDb();
    const sink = io();
    expect(await runStampCommand(EXISTING_ARGS, { DATABASE_URL: DEV_URL, ...operatorEnv }, db, sink.io)).toBe(0);
    expect(db.rows[0].stampedBy).toBe(stampedBy);
    expect(sink.out.join("\n")).toContain("No rows found in the counted tables.");
  });

  it.each(["SEED_FORCE", "STAMP_EXISTING_DATA"])("does not enable the override via %s", async (name) => {
    const db = fakeDb({ registration: 3, crmContact: 12 });
    const sink = io();
    expect(await runStampCommand([], { DATABASE_URL: DEV_URL, [name]: "1" }, db, sink.io)).toBe(1);
    expect(db.rows).toEqual([]);
    expect(sink.err).toEqual([
      "Refusing to stamp: this database already holds 3 registrations, 12 CRM contacts. " +
      "Stamp a new, empty database before seeding it. If this fixture database is disposable, " +
      `verify target ${disposableStampTarget(DEV_URL)!} and rerun with ` +
      `--existing-data --confirm-target ${DEV_HOST}. ` +
      "SEED_FORCE=1 authorizes only one destructive run and does not create a stamp.",
    ]);
  });

  it("accepts the equals form of the target confirmation", async () => {
    const db = fakeDb({ event: 1 });
    const sink = io();
    expect(
      await runStampCommand(
        ["--existing-data", `--confirm-target=${DEV_HOST}`],
        { DATABASE_URL: DEV_URL },
        db,
        sink.io,
      ),
    ).toBe(0);
    expect(db.rows).toHaveLength(1);
  });

  it.each([
    [], ["--confirm-target"], ["--confirm-target", ""], ["--confirm-target", "   "],
    ["--confirm-target", "not a host"], ["--confirm-target", "another.example"],
    ["--confirm-target", DEV_HOST.toUpperCase()], ["--confirm-target", `${DEV_HOST}.`],
    ["--confirm-target", ` ${DEV_HOST}`], ["--confirm-target", `${DEV_HOST}:5432`],
    ["--confirm-target", DEV_URL], ["--confirm-target", disposableStampTarget(DEV_URL)!],
  ])("rejects invalid confirmation %j before counts or writes and prints the expected host", async (...confirmation) => {
    const db = fakeDb({ event: 1 });
    const observed = observeDb(db);
    const sink = io();
    expect(await runStampCommand(["--existing-data", ...confirmation], { DATABASE_URL: DEV_URL }, db, sink.io)).toBe(1);
    expect(sink.err.join("\n")).toContain(`--confirm-target ${DEV_HOST}`);
    expectNoCountsOrWrites(observed);
    expect(observed.read).not.toHaveBeenCalled();
  });

  it.each([
    ["--status", "--remove"],
    ["--remove", "--status"],
    ["--existing-data", "--status"], ["--existing-data", "--remove"],
    [...EXISTING_ARGS, "--status"], [...EXISTING_ARGS, "--remove"],
    ["--confirm-target", DEV_HOST, "--status"], ["--confirm-target", DEV_HOST, "--remove"],
    ["--confirm-target", DEV_HOST], [...EXISTING_ARGS, "--existing-data"],
    [...EXISTING_ARGS, "--confirm-target", DEV_HOST], ["--unknown"],
    [...EXISTING_ARGS, "--unknown"], [...EXISTING_ARGS, "extra"],
  ])("rejects invalid flag combination %j before database access", async (...args) => {
    const db = fakeDb();
    db.rows.push({ id: DISPOSABLE_STAMP_ID, target: disposableStampTarget(DEV_URL)!, stampedBy: "before", createdAt: new Date(0) });
    const before = structuredClone(db.rows);
    const observed = observeDb(db);
    expect(await runStampCommand(args, { DATABASE_URL: DEV_URL }, db, io().io)).toBe(1);
    expectNoCountsOrWrites(observed);
    expect(observed.read).not.toHaveBeenCalled();
    expect(db.rows).toEqual(before);
  });

  it.each([
    [{ DATABASE_URL: DEV_URL, VERCEL_ENV: "production" }, /VERCEL_ENV is production/],
    [{ DATABASE_URL: PROD_URL }, /known production host/],
    [
      { DATABASE_URL: SELF_HOSTED_PROD_URL, PROTECTED_DATABASE_HOSTS: "db.acme-events.example" },
      /known production host/,
    ],
  ])("refuses unsafe target %j before printing a confirmation hint", async (env, refusal) => {
    const db = fakeDb();
    const observed = observeDb(db);
    if ("PROTECTED_DATABASE_HOSTS" in env) {
      vi.stubEnv("PROTECTED_DATABASE_HOSTS", env.PROTECTED_DATABASE_HOSTS);
    }
    const sink = io();
    expect(
      await runStampCommand(["--existing-data", "--confirm-target"], env, db, sink.io),
    ).toBe(1);
    expect(sink.err).toHaveLength(1);
    expect(sink.err[0]).toMatch(refusal);
    expect(sink.err[0]).not.toContain("--confirm-target");
    expectNoCountsOrWrites(observed);
    expect(observed.read).not.toHaveBeenCalled();
  });

  it.each([
    { DATABASE_URL: DEV_URL, VERCEL_ENV: " production " },
    { DATABASE_URL: PROD_URL },
    { DATABASE_URL: SELF_HOSTED_PROD_URL, PROTECTED_DATABASE_HOSTS: "db.acme-events.example" },
    { DATABASE_URL: `${DEV_URL}&host=another.example` },
    { DATABASE_URL: `${DEV_URL}&hostaddr=203.0.113.42` },
    { DATABASE_URL: `${DEV_URL}&options=endpoint%3D${PROD_ENDPOINT}` },
    { DATABASE_URL: "postgresql://u@db.example" },
    { DATABASE_URL: "not a url" },
    { DATABASE_URL: "" },
  ])("keeps every target refusal with the override: %j", async (env) => {
    const db = fakeDb({ event: 1 });
    db.rows.push({ id: DISPOSABLE_STAMP_ID, target: "stale", stampedBy: "before", createdAt: new Date(0) });
    const before = structuredClone(db.rows);
    const observed = observeDb(db);
    if ("PROTECTED_DATABASE_HOSTS" in env) vi.stubEnv("PROTECTED_DATABASE_HOSTS", env.PROTECTED_DATABASE_HOSTS);
    const host = env.DATABASE_URL.startsWith("postgresql:") ? new URL(env.DATABASE_URL).hostname : DEV_HOST;
    const sink = io();
    expect(await runStampCommand(["--existing-data", "--confirm-target", host], env, db, sink.io)).toBe(1);
    expectNoCountsOrWrites(observed);
    expect(db.rows).toEqual(before);
    expect(sink.err.join("\n")).not.toContain("--confirm-target");
  });

  it("confirms only the parser's normalized host while preserving the full target", async () => {
    const url = "postgresql://u:p@/other_db?host=DB.Example&port=6000";
    const expectedTarget = disposableStampTarget(url, {});
    expect(expectedTarget).toBe(target("db.example", 6000, "other_db"));
    const db = fakeDb({ event: 1 });
    expect(await runStampCommand(["--confirm-target", "db.example", "--existing-data"], { DATABASE_URL: url }, db, io().io)).toBe(0);
    expect(db.rows[0].target).toBe(expectedTarget);
  });

  it("prints the database name in confirmation guidance and successful output", async () => {
    const refusal = io();
    expect(
      await runStampCommand(
        ["--existing-data", "--confirm-target", "wrong.example"],
        { DATABASE_URL: DEV_URL },
        fakeDb({ event: 1 }),
        refusal.io,
      ),
    ).toBe(1);
    expect(refusal.err.join("\n")).toContain("neondb");

    const success = io();
    expect(
      await runStampCommand(EXISTING_ARGS, { DATABASE_URL: DEV_URL }, fakeDb({ event: 1 }), success.io),
    ).toBe(0);
    expect(success.out.join("\n")).toContain("neondb");
  });

  it.each([DEV_URL, OTHER_DEV_URL])("refreshes the singleton stamp previously made for %s", async (oldUrl) => {
    const db = fakeDb({ event: 1 });
    db.rows.push({ id: DISPOSABLE_STAMP_ID, target: disposableStampTarget(oldUrl)!, stampedBy: "before", createdAt: new Date(0) });
    const observed = observeDb(db);
    const started = Date.now();
    expect(await runStampCommand(EXISTING_ARGS, { DATABASE_URL: DEV_URL, USER: "after" }, db, io().io)).toBe(0);
    expect(db.rows).toHaveLength(1);
    expect(db.rows[0]).toMatchObject({ id: DISPOSABLE_STAMP_ID, target: disposableStampTarget(DEV_URL), stampedBy: "after (existing-data)" });
    expect(db.rows[0].createdAt.getTime()).toBeGreaterThanOrEqual(started);
    expect(observed.upsert).toHaveBeenCalledTimes(1);
    expect(observed.remove).not.toHaveBeenCalled();
  });

  it("counts exactly DATA_TABLES and permits uncounted data without the override", async () => {
    expect(DATA_TABLES.map(([, name]) => name)).toEqual(["event", "registration", "ticketOrder", "virtualRegistration", "crmContact"]);
    const db = Object.assign(fakeDb(), { speaker: { count: vi.fn(async () => 25) } });
    const observed = observeDb(db);
    expect(await runStampCommand([], { DATABASE_URL: DEV_URL }, db, io().io)).toBe(0);
    expect(db.rows).toHaveLength(1);
    for (const count of observed.counts) expect(count).toHaveBeenCalledTimes(1);
    expect(db.speaker.count).not.toHaveBeenCalled();
  });

  it.each([...DATA_TABLES.map(([, name]) => name), "upsert"] as const)("returns 1 without success or partial replacement when %s rejects", async (failure) => {
    const db = fakeDb();
    db.rows.push({ id: DISPOSABLE_STAMP_ID, target: "stale", stampedBy: "before", createdAt: new Date(0) });
    const before = structuredClone(db.rows);
    const observed = observeDb(db);
    if (failure === "upsert") observed.upsert.mockRejectedValue(new Error("write failed"));
    else vi.mocked(db[failure].count).mockRejectedValue(new Error("count failed"));
    const sink = io();
    expect(await runStampCommand(EXISTING_ARGS, { DATABASE_URL: DEV_URL }, db, sink.io)).toBe(1);
    expect(sink.err.join("\n")).toMatch(/failed/i);
    expect(sink.out.join("\n")).not.toContain("Stamped disposable");
    expect(db.rows).toEqual(before);
    expect(observed.upsert).toHaveBeenCalledTimes(failure === "upsert" ? 1 : 0);
    expect(observed.remove).not.toHaveBeenCalled();
  });

  it("includes a safe underlying failure message", async () => {
    const db = fakeDb();
    vi.spyOn(db.event, "count").mockRejectedValue(new Error("count service unavailable"));
    const sink = io();
    expect(await runStampCommand(EXISTING_ARGS, { DATABASE_URL: DEV_URL }, db, sink.io)).toBe(1);
    expect(sink.err).toEqual(["Failed to stamp disposable database: count service unavailable"]);
  });

  it("redacts a connection string from an underlying failure", async () => {
    const db = fakeDb();
    const failure = Object.assign(
      new Error("cannot connect to postgresql://operator:secret@db.example/fixture"),
      { code: "P1001" },
    );
    vi.spyOn(db.event, "count").mockRejectedValue(failure);
    const sink = io();
    expect(await runStampCommand(EXISTING_ARGS, { DATABASE_URL: DEV_URL }, db, sink.io)).toBe(1);
    expect(sink.err.join("\n")).toContain("cannot connect to postgresql://[REDACTED]@db.example/fixture");
    expect(sink.err.join("\n")).not.toContain("operator");
    expect(sink.err.join("\n")).not.toContain("secret");
  });

  it.each([
    "connection failed: host=db.example user=operator password=key-value-secret dbname=fixture",
    "request failed: prisma://accelerate.prisma-data.net/?api_key=prisma-secret&connection_limit=5",
  ])("redacts non-URL database credentials while preserving diagnostics: %s", async (message) => {
    const db = fakeDb();
    vi.spyOn(db.event, "count").mockRejectedValue(new Error(message));
    const sink = io();
    expect(await runStampCommand(EXISTING_ARGS, { DATABASE_URL: DEV_URL }, db, sink.io)).toBe(1);
    expect(sink.err.join("\n")).toContain("failed:");
    expect(sink.err.join("\n")).not.toMatch(/key-value-secret|prisma-secret/);
  });

  it("does not report a successful write as a failed stamp when output logging fails", async () => {
    const db = fakeDb({ event: 1 });
    const error = vi.fn();
    const outputFailure = new Error("stdout closed");
    await expect(
      runStampCommand(EXISTING_ARGS, { DATABASE_URL: DEV_URL }, db, {
        log: () => { throw outputFailure; },
        error,
      }),
    ).rejects.toBe(outputFailure);
    expect(db.rows).toHaveLength(1);
    expect(error).not.toHaveBeenCalled();
  });

  it.each([DEV_HOST, DEV_HOST.toUpperCase()])("forwards npm entry-point flags unchanged (confirmation %s)", async (confirmation) => {
    const manifest = JSON.parse(readFileSync(resolve("package.json"), "utf8"));
    expect(manifest.scripts["db:stamp-disposable"]).toBe("tsx scripts/stamp-disposable-database.ts");
    const originalArgv = process.argv;
    const db = fakeDb({ event: 2 });
    const disconnect = vi.fn(async () => {});
    db.$disconnect = disconnect;
    const exit = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("DATABASE_URL", DEV_URL);
    vi.stubEnv("VERCEL_ENV", "development");
    vi.stubEnv("PROTECTED_DATABASE_HOSTS", "");
    vi.doMock("@/lib/prisma-factory", async (importOriginal) => ({
      ...await importOriginal<typeof PrismaFactory>(),
      createPrismaClient: () => db,
    }));
    try {
      process.argv = [process.execPath, resolve("scripts/stamp-disposable-database.ts"), "--existing-data", "--confirm-target", confirmation];
      vi.resetModules();
      await import("../../scripts/stamp-disposable-database");
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(confirmation === DEV_HOST ? 0 : 1));
      expect(disconnect).toHaveBeenCalledTimes(1);
      expect(db.rows).toHaveLength(confirmation === DEV_HOST ? 1 : 0);
      if (confirmation === DEV_HOST) expect(db.rows[0].stampedBy).toContain("(existing-data)");
    } finally {
      process.argv = originalArgv;
      vi.doUnmock("@/lib/prisma-factory");
      vi.resetModules();
    }
  });
});
