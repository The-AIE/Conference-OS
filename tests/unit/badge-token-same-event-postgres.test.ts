/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

/**
 * #357 r4691063812: a BadgeToken's registration must belong to the token's
 * event, enforced by the database rather than by the verifier in 2107-c2.
 * Runs the migration's own BadgeToken DDL, Registration unique index and
 * BadgeToken foreign keys against stand-in Event and Registration tables
 * (only the columns those statements name), so the assertion is the real
 * constraint, not a copy of it.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const MIGRATION = readFileSync(
  "prisma/migrations/20261223201000_badge_scan_and_sponsor_reps/migration.sql",
  "utf8",
);

/** The statements of the migration this suite runs, in migration order. */
function migrationStatements(): string[] {
  const pick = (pattern: RegExp): string[] => {
    const found = MIGRATION.match(pattern);
    if (!found) throw new Error(`migration has no statement matching ${pattern}`);
    return [...found];
  };
  return [
    ...pick(/CREATE TABLE "BadgeToken" \([\s\S]*?\n\);/g),
    ...pick(/CREATE UNIQUE INDEX "Registration_[^;]+;/g),
    ...pick(/ALTER TABLE "BadgeToken" ADD CONSTRAINT [^;]+;/g),
  ];
}

function postgresBinDir(): string | null {
  try {
    const directory = execFileSync("pg_config", ["--bindir"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return existsSync(join(directory, "initdb")) && existsSync(join(directory, "pg_ctl"))
      ? directory
      : null;
  } catch {
    return null;
  }
}

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  if (!port) throw new Error("Could not reserve a PostgreSQL test port");
  return port;
}

const REQUIRE_POSTGRES = process.env.COS_REQUIRE_POSTGRES === "1";
const POSTGRES_BIN = postgresBinDir();
if (REQUIRE_POSTGRES && !POSTGRES_BIN) {
  throw new Error(
    "COS_REQUIRE_POSTGRES=1 is set, but PostgreSQL binaries (pg_config, initdb, pg_ctl) were not found in PATH",
  );
}

describe.runIf(Boolean(POSTGRES_BIN))("BadgeToken same-event foreign key (#357 r4691063812)", () => {
  let directory = "";
  let dataDirectory = "";
  let serverStarted = false;
  let client: pg.Client | undefined;

  const insertToken = (id: string, eventId: string, registrationId: string) =>
    client!.query(
      `INSERT INTO "BadgeToken" (id, "eventId", "registrationId", jti, "keyId", "issuedAt", "expiresAt")
       VALUES ($1, $2, $3, $4, 'k1', now(), now() + interval '1 day')`,
      [id, eventId, registrationId, `jti-${id}`],
    );

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "cos-badge-token-same-event-"));
    dataDirectory = join(directory, "data");
    const port = await availablePort();
    execFileSync(
      join(POSTGRES_BIN as string, "initdb"),
      ["-D", dataDirectory, "--auth=trust", "--username=postgres", "--encoding=UTF8", "--no-locale"],
      { stdio: "ignore" },
    );
    const postgresLog = join(directory, "postgres.log");
    try {
      execFileSync(
        join(POSTGRES_BIN as string, "pg_ctl"),
        ["-D", dataDirectory, "-l", postgresLog, "-o", `-F -p ${port} -h 127.0.0.1 -k ${directory}`, "-w", "start"],
        { stdio: "ignore" },
      );
      serverStarted = true;
    } catch (error) {
      const log = await readFile(postgresLog, "utf8").catch(() => "PostgreSQL did not produce a startup log.");
      throw new Error(`PostgreSQL test server failed to start:\n${log}`, { cause: error });
    }
    client = new pg.Client({ connectionString: `postgresql://postgres@127.0.0.1:${port}/postgres` });
    await client.connect();
    for (const statement of [
      `CREATE TABLE "Event" (id text PRIMARY KEY)`,
      `CREATE TABLE "Registration" (id text PRIMARY KEY, "eventId" text NOT NULL REFERENCES "Event"(id))`,
      ...migrationStatements(),
      `INSERT INTO "Event" (id) VALUES ('event-a'), ('event-b')`,
      `INSERT INTO "Registration" (id, "eventId") VALUES ('reg-a', 'event-a'), ('reg-b', 'event-b')`,
    ]) {
      await client.query(statement);
    }
  }, 120_000);

  afterAll(async () => {
    await client?.end();
    if (dataDirectory && serverStarted) {
      execFileSync(join(POSTGRES_BIN as string, "pg_ctl"), ["-D", dataDirectory, "-m", "fast", "-w", "stop"], {
        stdio: "ignore",
      });
    }
    if (directory) await rm(directory, { recursive: true, force: true });
  }, 30_000);

  it("accepts a token whose registration belongs to the token's event", async () => {
    await insertToken("tok-ok", "event-a", "reg-a");
    const { rows } = await client!.query(`SELECT "eventId", "registrationId" FROM "BadgeToken" WHERE id = 'tok-ok'`);
    expect(rows).toEqual([{ eventId: "event-a", registrationId: "reg-a" }]);
  });

  it("refuses a token that pairs one event's registration with another event", async () => {
    await expect(insertToken("tok-cross", "event-b", "reg-a")).rejects.toMatchObject({
      code: "23503",
      constraint: "BadgeToken_registrationId_eventId_fkey",
    });
    const { rows } = await client!.query(`SELECT count(*)::int AS n FROM "BadgeToken" WHERE id = 'tok-cross'`);
    expect(rows[0].n).toBe(0);
  });

  it("refuses moving an existing token to another event", async () => {
    await insertToken("tok-move", "event-a", "reg-a");
    await expect(
      client!.query(`UPDATE "BadgeToken" SET "eventId" = 'event-b' WHERE id = 'tok-move'`),
    ).rejects.toMatchObject({ code: "23503", constraint: "BadgeToken_registrationId_eventId_fkey" });
  });

  it("still deletes a registration's tokens with the registration", async () => {
    await insertToken("tok-gone", "event-b", "reg-b");
    await client!.query(`DELETE FROM "Registration" WHERE id = 'reg-b'`);
    const { rows } = await client!.query(`SELECT count(*)::int AS n FROM "BadgeToken" WHERE "registrationId" = 'reg-b'`);
    expect(rows[0].n).toBe(0);
  });
});
