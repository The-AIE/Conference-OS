/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { DisputeProblem } from "@/lib/payments/dispute-failure";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient, type Prisma } from "@prisma/client";
import pg from "pg";
import { beforeAll, expect, it } from "vitest";
import { loadInvoiceCaptures, lockInvoiceFunding, recordCapture, type InvoiceCapture } from "@/lib/payments/invoice-capture-evidence";
import { isDriverSerializationConflict } from "@/lib/serializable-retry-policy";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";
import { verifyDsarIndexes } from "../../scripts/dsar-index-validity.mjs";

const indexName = "AuditLog_invoice_capture_orderId_idx";
const orderId = (n: number) => `index-order-${String(n).padStart(6, "0")}`;
function capture(n: number, suffix = "base"): InvoiceCapture {
  return { orderId: orderId(n), invoiceId: `in_index${n}`, ticketInvoiceId: `index-invoice-${n}`,
    eventId: "index-event", paymentId: `pi_index${n}${suffix}`, chargeId: `ch_index${n}${suffix}`,
    amountCents: suffix === "base" ? 1000 : 500, currency: "usd", capturedAt: 1700000000 };
}
function invoice(value: InvoiceCapture, amountCents = 1000) {
  return { amountCents, currency: value.currency, ticketOrderId: value.orderId,
    ticketOrder: { eventId: value.eventId, stripeInvoiceId: value.invoiceId, amountCents, currency: value.currency } };
}
type Plan = { "Index Name"?: string; "Index Cond"?: string; Plans?: Plan[] };
function indexes(plan: Plan): Plan[] {
  return [plan, ...(plan.Plans ?? []).flatMap(indexes)].filter(node => node["Index Name"]);
}

describeWithPostgres("invoice capture membership index (#665)", getDb => {
  beforeAll(async () => {
    // Deterministic cardinality and distant keys keep unrelated predicates on distinct pages.
    // Bulk fixture SQL is test-only; membership reads below call the production Prisma helper.
    await getDb().client.$executeRaw`
      INSERT INTO "AuditLog" (id, "actorType", "actorId", action, "entityType", "entityId", diff)
      SELECT 'stripe-invoice-capture:pi_index' || n || 'base', 'SYSTEM', 'stripe',
        'invoice.capture', 'StripeCapture', 'pi_index' || n || 'base',
        jsonb_build_object('orderId', 'index-order-' || lpad(n::text, 6, '0'),
          'invoiceId', 'in_index' || n, 'ticketInvoiceId', 'index-invoice-' || n,
          'eventId', 'index-event', 'paymentId', 'pi_index' || n || 'base',
          'chargeId', 'ch_index' || n || 'base', 'amountCents', 1000,
          'currency', 'usd', 'capturedAt', 1700000000)
      FROM generate_series(1, 30000) AS n`;
    await getDb().client.$executeRaw`
      INSERT INTO "AuditLog" (id, "actorType", "actorId", action, "entityType", "entityId", diff)
      SELECT 'index-noise-' || n, 'SYSTEM', 'test', 'invoice.capture_review',
        'Synthetic', 'index-noise', jsonb_build_object('orderId', 'index-order-' || lpad(n::text, 6, '0'))
      FROM generate_series(1, 60000) AS n`;
    await getDb().client.$executeRaw`ANALYZE "AuditLog"`;
  }, 60_000);

  it("fails closed on skipped concurrent builds and verifies the recovered index", async () => {
    const migrations = resolve("prisma/migrations");
    const migration = readFileSync(resolve(migrations, "20261216221500_invoice_capture_order_index/migration.sql"), "utf8");
    const { databaseUrl } = getDb();
    const sql = new pg.Client({ connectionString: databaseUrl });
    await sql.connect();
    const check = () => verifyDsarIndexes(databaseUrl, migrations);
    const cliFails = (message: string) => {
      const result = spawnSync(process.execPath, ["scripts/dsar-index-validity.mjs"], {
        env: { ...process.env, DATABASE_URL: databaseUrl }, encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(result.stderr.trim()).toBe(`DSAR index verification failed: ${message}: ${indexName}`);
    };
    try {
      await sql.query(`DROP INDEX CONCURRENTLY "${indexName}"`);
      await expect(check()).rejects.toThrow(`Missing DSAR indexes: ${indexName}`);
      // PostgreSQL itself leaves invalid/not-ready state after duplicate-key failure.
      await expect(sql.query(`CREATE UNIQUE INDEX CONCURRENTLY "${indexName}" ON "AuditLog" ("actorId")`))
        .rejects.toMatchObject({ code: "23505" });
      const state = await sql.query("SELECT indisvalid, indisready FROM pg_index WHERE indexrelid = $1::regclass", [`"${indexName}"`]);
      expect(state.rows).toEqual([{ indisvalid: false, indisready: false }]);
      await sql.query(migration); // IF NOT EXISTS succeeds but does not repair the object.
      await expect(check()).rejects.toThrow(`Invalid DSAR indexes: ${indexName}`);
      cliFails("Invalid DSAR indexes");
      await sql.query(`DROP INDEX CONCURRENTLY "${indexName}"`);
      await sql.query(migration.replace("{orderId}", "{otherOrderId}"));
      await sql.query(migration);
      await expect(check()).rejects.toThrow(`DSAR index definition mismatch: ${indexName}`);
      cliFails("DSAR index definition mismatch");
      await sql.query(`DROP INDEX CONCURRENTLY "${indexName}"`);
      await sql.query(`CREATE TABLE "${indexName}" (id integer)`);
      try {
        await sql.query(migration);
        await expect(check()).rejects.toThrow(`Missing DSAR indexes: ${indexName}`);
        cliFails("Missing DSAR indexes");
      } finally { await sql.query(`DROP TABLE "${indexName}"`); }
    } finally {
      try {
        await sql.query(`DROP INDEX CONCURRENTLY IF EXISTS "${indexName}"`);
        await sql.query(migration);
      } finally { await sql.end(); }
    }
    await check();
  }, 60_000);

  it("uses the index in the actual prepared Prisma membership plan under automatic planning", async () => {
    let membership: { name: string; sql: string; args: unknown[] } | undefined;
    const adapter = new PrismaPg({ connectionString: getDb().databaseUrl, max: 1 }, { statementNameGenerator(query) {
      const name = `proof_${createHash("sha256").update(query.sql).digest("hex").slice(0, 24)}`;
      if (query.sql.includes('"AuditLog"') && query.sql.includes("#>")) {
        membership = { name, sql: query.sql, args: query.args };
      }
      return name;
    } });
    const driver = await adapter.connect();
    const pool = driver.underlyingDriver();
    const client = new PrismaClient({ adapter: {
      provider: adapter.provider, adapterName: adapter.adapterName, connect: async () => driver,
    } });
    try {
      const value = capture(1000);
      for (let i = 0; i < 8; i++) {
        expect(await client.$transaction(async tx => {
          await lockInvoiceFunding(tx, value.invoiceId);
          return loadInvoiceCaptures(tx, value, invoice(value));
        }))
          .toEqual({ captures: [value], refundStates: [] });
      }
      expect(membership).toBeDefined();
      const query = membership!;
      expect(query.args).toContain("invoice.capture");
      expect(query.args).toContain("orderId");
      expect(query.args).toContain(JSON.stringify(value.orderId));
      const prepared = await pool.query("SELECT statement, generic_plans, custom_plans FROM pg_prepared_statements WHERE name = $1", [query.name]);
      expect(prepared.rows).toHaveLength(1);
      expect(prepared.rows[0].statement).toBe(query.sql);
      expect(Number(prepared.rows[0].custom_plans)).toBeGreaterThanOrEqual(8);
      expect(Number(prepared.rows[0].generic_plans)).toBe(0);
      // Quote the actual bound values through PostgreSQL, then explain that exact cached statement.
      const literals: string[] = [];
      for (const arg of query.args) {
        const quoted = await pool.query("SELECT quote_nullable($1::text) AS literal", [arg]);
        literals.push(quoted.rows[0].literal);
      }
      const explained = await pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) EXECUTE ${query.name} (${literals.join(", ")})`);
      const used = indexes(explained.rows[0]["QUERY PLAN"][0].Plan);
      expect(used).toEqual([expect.objectContaining({ "Index Name": indexName,
        "Index Cond": expect.stringContaining("orderId") })]);
      const definition = await pool.query(`SELECT indisvalid, indisready, indnkeyatts,
        pg_get_expr(indexprs, indrelid) AS expression, pg_get_expr(indpred, indrelid) AS predicate
        FROM pg_index WHERE indexrelid = $1::regclass`, [`"${indexName}"`]);
      expect(definition.rows).toEqual([{ indisvalid: true, indisready: true, indnkeyatts: 1,
        expression: "(diff #> '{orderId}'::text[])", predicate: "(action = 'invoice.capture'::text)" }]);
    } finally { await client.$disconnect(); }
  });

  it("excludes other actions and cannot use another JSON path as the indexed key", async () => {
    const db = getDb().client, value = capture(2000);
    await db.auditLog.create({ data: { id: "index-wrong-path", actorType: "SYSTEM", actorId: "test",
      action: "invoice.capture", entityType: "Synthetic", entityId: "index-wrong-path",
      diff: { otherOrderId: value.orderId } } });
    expect(await db.$transaction(tx => loadInvoiceCaptures(tx, value, invoice(value))))
      .toEqual({ captures: [value], refundStates: [] });
    // Capture the SQL emitted by Prisma for each negative predicate, without substituting SQL.
    const queries: Prisma.QueryEvent[] = [];
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: getDb().databaseUrl }),
      log: [{ emit: "event", level: "query" }] });
    client.$on("query", event => { queries.push(event); });
    const sql = new pg.Client({ connectionString: getDb().databaseUrl });
    await sql.connect();
    try {
      for (const where of [
        { action: "invoice.capture_review", diff: { path: ["orderId"], equals: value.orderId } },
        { action: "invoice.capture", diff: { path: ["otherOrderId"], equals: value.orderId } },
      ]) {
        queries.length = 0;
        expect(await client.auditLog.findMany({ where })).toHaveLength(1);
        expect(queries).toHaveLength(1);
        const plan = await sql.query(`EXPLAIN (FORMAT JSON) ${queries[0].query}`, JSON.parse(queries[0].params));
        const used = indexes(plan.rows[0]["QUERY PLAN"][0].Plan);
        if (where.action !== "invoice.capture") expect(used.map(node => node["Index Name"])).not.toContain(indexName);
        else expect(used.filter(node => node["Index Name"] === indexName).every(node => !node["Index Cond"])).toBe(true);
      }
    } finally { await sql.end(); await client.$disconnect(); }
  });

  async function overlap(numbers: [number, number], withFundingLock = false) {
    const clients = numbers.map(() => getDb().newClient());
    let release!: () => void;
    const barrier = new Promise<void>(resolve => { release = resolve; });
    let arrived = 0;
    const timer = setTimeout(release, 5000);
    try {
      return await Promise.allSettled(clients.map((client, i) => client.$transaction(async tx => {
        const value = capture(numbers[i]);
        if (withFundingLock) await lockInvoiceFunding(tx, value.invoiceId);
        expect(await loadInvoiceCaptures(tx, value, invoice(value))).toEqual({ captures: [value], refundStates: [] });
        const locks = await tx.$queryRaw<{ locktype: string }[]>`
          SELECT locktype FROM pg_locks WHERE pid = pg_backend_pid() AND mode = 'SIReadLock'
          AND relation = '"AuditLog"'::regclass`;
        expect(locks.length).toBeGreaterThan(0);
        expect(locks.map(lock => lock.locktype)).not.toContain("relation");
        if (++arrived === 2) release();
        await barrier;
        expect(arrived).toBe(2);
        const added = capture(numbers[i], `extra${i}`);
        await recordCapture(tx, added);
        expect((await loadInvoiceCaptures(tx, value, invoice(value, 1500))).captures)
          .toEqual(expect.arrayContaining([value, added]));
        return added;
      }, { isolationLevel: "Serializable", timeout: 10000 })));
    } finally { clearTimeout(timer); release(); for (const client of clients) await client.$disconnect(); }
  }

  it("commits independent concurrent capture writes without relation-wide predicate locks or retries", async () => {
    const results = await overlap([3000, 27000]);
    expect(results.filter(result => result.status === "rejected").map(result => result.reason.message)).toEqual([]);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "fulfilled"]);
    for (const n of [3000, 27000]) {
      const value = capture(n);
      const rows = await getDb().client.$transaction(tx => loadInvoiceCaptures(tx, value, invoice(value, 1500)));
      expect(rows.captures).toHaveLength(2);
      expect(rows.captures.every(row => row.orderId === value.orderId)).toBe(true);
    }
  });

  it("avoids relation-wide predicates while holding independent production funding locks", async () => {
    const results = await overlap([4000, 28000], true);
    expect(results.map(result => result.status)).toEqual(["fulfilled", "fulfilled"]);
  });

  it("retains exact same-order ownership and rejects one conflicting serializable writer", async () => {
    const results = await overlap([15000, 15000]);
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const failures = results.filter(result => result.status === "rejected");
    expect(failures).toHaveLength(1);
    expect(isDriverSerializationConflict(failures[0].reason)).toBe(true);
    const winner = results.find(result => result.status === "fulfilled")!;
    const value = capture(15000);
    const rows = await getDb().client.$transaction(tx => loadInvoiceCaptures(tx, value, invoice(value, 1500)));
    expect(rows.captures).toHaveLength(2);
    expect(rows.captures).toEqual(expect.arrayContaining([value, winner.value]));
    const rejected = getDb().client.$transaction(tx => loadInvoiceCaptures(tx,
      { ...value, paymentId: "pi_foreign", chargeId: "ch_foreign" }, invoice(value, 1500)));
    await expect(rejected).rejects.toBeInstanceOf(DisputeProblem);
    await expect(rejected).rejects.toMatchObject({ category: "ownership_evidence" });
  });
}, { runChild: createSetsidPostgresRunner() });
