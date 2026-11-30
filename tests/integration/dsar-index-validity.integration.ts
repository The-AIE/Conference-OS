/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import pg from "pg";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { dsarIndexDefinitions, verifyDsarIndexes } from "../../scripts/dsar-index-validity.mjs";

const migrations = resolve("prisma/migrations");

describeWithPostgres("DSAR index readiness on PostgreSQL", getDb => {
  it("matches replayed definitions and rejects missing, unconditional and failed concurrent indexes", async () => {
    const { databaseUrl, client } = getDb();
    const sql = new pg.Client({ connectionString: databaseUrl });
    const definitions = dsarIndexDefinitions(migrations);
    await sql.connect();
    try {
      await verifyDsarIndexes(databaseUrl, migrations);
      const receiptName = "AuditLog_dsar_receipt_tokens_idx";
      const receipt = definitions.get(receiptName)!;
      try {
        await sql.query(`DROP INDEX CONCURRENTLY "${receiptName}"`);
        await expect(verifyDsarIndexes(databaseUrl, migrations)).rejects.toThrow(`Missing DSAR indexes: ${receiptName}`);
        await sql.query(receipt.split(" WHERE ")[0]);
        const actual = await sql.query("SELECT indisvalid FROM pg_index WHERE indexrelid = $1::regclass", [`"${receiptName}"`]);
        expect(actual.rows[0].indisvalid).toBe(true);
        await expect(verifyDsarIndexes(databaseUrl, migrations)).rejects.toThrow(`DSAR index definition mismatch: ${receiptName}`);
        const cli = spawnSync(process.execPath, ["scripts/dsar-index-validity.mjs"], {
          env: { ...process.env, DATABASE_URL: databaseUrl }, encoding: "utf8",
        });
        expect(cli.status).toBe(1);
        expect(cli.stderr.trim()).toBe(`DSAR index verification failed: DSAR index definition mismatch: ${receiptName}`);
      } finally {
        await sql.query(`DROP INDEX CONCURRENTLY IF EXISTS "${receiptName}"`);
        await sql.query(receipt);
      }

      const actorName = "AuditLog_actorId_idx";
      const ids = ["index-readiness-1", "index-readiness-2"];
      try {
        await client.auditLog.createMany({ data: ids.map(id => ({
          id, actorType: "SYSTEM", actorId: "index-readiness-actor", action: "synthetic.index",
          entityType: "Synthetic", entityId: "index-readiness-entity",
        })) });
        await sql.query(`DROP INDEX CONCURRENTLY "${actorName}"`);
        // Duplicate actors cause PostgreSQL itself to leave an invalid index.
        await expect(sql.query(`CREATE UNIQUE INDEX CONCURRENTLY "${actorName}" ON "AuditLog"("actorId")`)).rejects.toMatchObject({ code: "23505" });
        const actual = await sql.query("SELECT indisvalid FROM pg_index WHERE indexrelid = $1::regclass", [`"${actorName}"`]);
        expect(actual.rows[0].indisvalid).toBe(false);
        await expect(verifyDsarIndexes(databaseUrl, migrations)).rejects.toThrow(`Invalid DSAR indexes: ${actorName}`);
      } finally {
        await sql.query(`DROP INDEX CONCURRENTLY IF EXISTS "${actorName}"`);
        await sql.query(definitions.get(actorName)!);
        await client.auditLog.deleteMany({ where: { id: { in: ids } } });
      }
      await verifyDsarIndexes(databaseUrl, migrations);
    } finally {
      await sql.end();
    }
  }, 60_000);
});
