/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CE_LICENSE_SEAL_OBLIGATIONS,
  FIELD_ENCRYPTION_HINT_PATH,
  analyzeCeLicenseSeal,
  scanSrcDirectory,
} from "./ce-license-seal-guard.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const files = (source, path = "src/lib/ce-profile-write.ts") => ({
  [path]: source,
});

function unsealedMutation(method) {
  if (method === "upsert") {
    return `
      export async function write(prisma, ids) {
        await prisma.ceParticipantProfile.upsert({
          where: { id: "p1" },
          create: { licenseIdsJson: ids },
          update: { licenseIdsJson: ids },
        });
      }
    `;
  }
  if (
    method === "update" ||
    method === "updateMany" ||
    method === "updateManyAndReturn"
  ) {
    return `
      export async function write(prisma, ids) {
        await prisma.ceParticipantProfile.${method}({
          where: { id: "p1" },
          data: { licenseIdsJson: ids },
        });
      }
    `;
  }
  if (method === "createMany" || method === "createManyAndReturn") {
    return `
      export async function write(prisma, ids) {
        await prisma.ceParticipantProfile.${method}({
          data: [{ licenseIdsJson: ids }],
        });
      }
    `;
  }
  return `
    export async function write(prisma, ids) {
      await prisma.ceParticipantProfile.create({
        data: { licenseIdsJson: ids },
      });
    }
  `;
}

function assertQuotesObligations(message) {
  assert.match(message, /issue #1120/);
  assert.match(message, new RegExp(FIELD_ENCRYPTION_HINT_PATH.replace(/\./g, "\\.")));
  for (const obligation of CE_LICENSE_SEAL_OBLIGATIONS) {
    assert.match(
      message,
      new RegExp(obligation.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    );
  }
}

test("unsealed create/update/upsert/createMany data block referencing licenseIdsJson is flagged", () => {
  for (const method of [
    "create",
    "update",
    "upsert",
    "createMany",
    "createManyAndReturn",
    "updateManyAndReturn",
  ]) {
    const result = analyzeCeLicenseSeal(
      files(unsealedMutation(method), "src/lib/ce-profile-write.ts")
    );
    assert.equal(result.passed, false, method);
    assert.equal(result.findings.length, 1, method);
    assert.equal(result.findings[0].path, "src/lib/ce-profile-write.ts", method);
    assert.match(result.findings[0].message, /ce-profile-write\.ts/, method);
    assertQuotesObligations(result.findings[0].message);
  }
});

test("sealed write that references FIELD_AAD.CE_LICENSE_IDS_JSON is not flagged", () => {
  const source = `
    import { FIELD_AAD, sealJsonField } from "@/lib/field-encryption";

    export async function write(prisma, ids) {
      await prisma.ceParticipantProfile.create({
        data: {
          licenseIdsJson: sealJsonField(ids, FIELD_AAD.CE_LICENSE_IDS_JSON),
        },
      });
      await prisma.ceParticipantProfile.update({
        where: { id: "p1" },
        data: {
          licenseIdsJson: sealJsonField(ids, FIELD_AAD.CE_LICENSE_IDS_JSON),
        },
      });
      await prisma.ceParticipantProfile.upsert({
        where: { id: "p1" },
        create: {
          licenseIdsJson: sealJsonField(ids, FIELD_AAD.CE_LICENSE_IDS_JSON),
        },
        update: {
          licenseIdsJson: sealJsonField(ids, FIELD_AAD.CE_LICENSE_IDS_JSON),
        },
      });
    }
  `;
  const result = analyzeCeLicenseSeal(files(source));
  assert.equal(result.passed, true);
  assert.deepEqual(result.findings, []);
  assert.equal(result.analyses[0].isWrite, true);
  assert.equal(result.analyses[0].hasSealAad, true);
});

test("select/where-only reference to licenseIdsJson is not a write", () => {
  const source = `
    export async function read(prisma, eventId) {
      const rows = await prisma.ceParticipantProfile.findMany({
        where: { eventId },
        select: { id: true, licenseIdsJson: true },
      });
      const one = await prisma.ceParticipantProfile.findFirst({
        where: { licenseIdsJson: { not: null } },
      });
      return { rows, one };
    }
  `;
  const result = analyzeCeLicenseSeal(
    files(source, "src/lib/ce-profile-read.ts")
  );
  assert.equal(result.passed, true);
  assert.deepEqual(result.findings, []);
  assert.equal(result.analyses[0].isWrite, false);
});

test("unsealed updateMany data block referencing licenseIdsJson is flagged", () => {
  const result = analyzeCeLicenseSeal(
    files(unsealedMutation("updateMany"), "src/lib/ce-profile-write.ts")
  );
  assert.equal(result.passed, false);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].path, "src/lib/ce-profile-write.ts");
  assertQuotesObligations(result.findings[0].message);
  assert.equal(result.analyses[0].isWrite, true);
  assert.equal(result.analyses[0].hasSealAad, false);
});

test("$executeRaw template containing licenseIdsJson is flagged", () => {
  const source = `
    export async function write(prisma, ids) {
      await prisma.$executeRaw\`
        UPDATE "CeParticipantProfile"
        SET "licenseIdsJson" = \${JSON.stringify(ids)}
      \`;
    }
  `;
  const result = analyzeCeLicenseSeal(
    files(source, "src/lib/ce-profile-raw.ts")
  );
  assert.equal(result.passed, false);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].path, "src/lib/ce-profile-raw.ts");
  assertQuotesObligations(result.findings[0].message);
  assert.equal(result.analyses[0].isWrite, true);
});

test("$executeRawUnsafe string containing license_ids_json is flagged", () => {
  const source = `
    export async function write(prisma, payload) {
      await prisma.$executeRawUnsafe(
        "UPDATE \\"CeParticipantProfile\\" SET license_ids_json = '" + payload + "'"
      );
    }
  `;
  const result = analyzeCeLicenseSeal(
    files(source, "src/lib/ce-profile-raw-unsafe.ts")
  );
  assert.equal(result.passed, false);
  assert.equal(result.findings.length, 1);
  assert.equal(result.analyses[0].isWrite, true);
});

test("detached licenseIdsJson object plus ceParticipantProfile mutation is flagged", () => {
  const source = `
    export async function write(prisma, ids) {
      const data = { licenseIdsJson: ids };
      await prisma.ceParticipantProfile.update({ data });
    }
  `;
  const result = analyzeCeLicenseSeal(
    files(source, "src/lib/ce-profile-indirect.ts")
  );
  assert.equal(result.passed, false);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].path, "src/lib/ce-profile-indirect.ts");
  assertQuotesObligations(result.findings[0].message);
  assert.equal(result.analyses[0].isWrite, true);
  assert.equal(result.analyses[0].hasSealAad, false);
});

test("AAD name in a comment does not suppress an unsealed write", () => {
  const source = `
    // FIELD_AAD.CE_LICENSE_IDS_JSON
    export async function write(prisma, ids) {
      const hint = "FIELD_AAD.CE_LICENSE_IDS_JSON";
      await prisma.ceParticipantProfile.create({
        data: { licenseIdsJson: ids },
      });
    }
  `;
  const result = analyzeCeLicenseSeal(
    files(source, "src/lib/ce-profile-comment-aad.ts")
  );
  assert.equal(result.passed, false);
  assert.equal(result.findings.length, 1);
  assert.equal(result.analyses[0].isWrite, true);
  assert.equal(result.analyses[0].hasSealAad, false);
});

test("FIELD_AAD.CE_LICENSE_IDS_JSON used as a call argument suppresses a write", () => {
  const source = `
    import { FIELD_AAD } from "@/lib/field-encryption";

    export async function write(prisma, ids) {
      markSealed(FIELD_AAD.CE_LICENSE_IDS_JSON);
      await prisma.ceParticipantProfile.create({
        data: { licenseIdsJson: ids },
      });
    }
  `;
  const result = analyzeCeLicenseSeal(
    files(source, "src/lib/ce-profile-aad-arg.ts")
  );
  assert.equal(result.passed, true);
  assert.deepEqual(result.findings, []);
  assert.equal(result.analyses[0].isWrite, true);
  assert.equal(result.analyses[0].hasSealAad, true);
});

test("raw SQL via a resolvable local variable is flagged", () => {
  const source = `
    export async function write(prisma, ids) {
      const sql = 'UPDATE "CeParticipantProfile" SET "licenseIdsJson" = $1 WHERE id = $2';
      await prisma.$executeRawUnsafe(sql, JSON.stringify(ids), "p1");
    }
  `;
  const result = analyzeCeLicenseSeal(
    files(source, "src/lib/ce-profile-raw-var.ts")
  );
  assert.equal(result.passed, false);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].path, "src/lib/ce-profile-raw-var.ts");
  assertQuotesObligations(result.findings[0].message);
  assert.equal(result.analyses[0].isWrite, true);
  assert.equal(result.analyses[0].hasSealAad, false);
});

test("raw SQL via an unresolvable imported variable is flagged conservatively", () => {
  const source = `
    import { sql } from "./ce-profile-sql";

    export async function write(prisma, ids) {
      // Imported identifier: the SQL text is not in this file, so the
      // scanner cannot prove it is safe and flags conservatively
      // (false-positive-preferred) rather than silently passing.
      await prisma.$executeRawUnsafe(sql, JSON.stringify(ids), "p1");
    }
  `;
  const result = analyzeCeLicenseSeal(
    files(source, "src/lib/ce-profile-raw-imported.ts")
  );
  assert.equal(result.passed, false);
  assert.equal(result.findings.length, 1);
  assert.equal(result.analyses[0].isWrite, true);
  assert.equal(result.analyses[0].hasSealAad, false);
});

test("raw SQL via a reassigned variable is flagged conservatively", () => {
  const source = `
    export async function write(prisma, ids) {
      let sql = "SELECT 1";
      sql = 'UPDATE "CeParticipantProfile" SET "licenseIdsJson" = $1 WHERE id = $2';
      // Reassigned: the const/let initializer is no longer trustworthy,
      // so the scanner flags conservatively rather than tracking the
      // latest RHS.
      await prisma.$executeRawUnsafe(sql, JSON.stringify(ids), "p1");
    }
  `;
  const result = analyzeCeLicenseSeal(
    files(source, "src/lib/ce-profile-raw-reassigned.ts")
  );
  assert.equal(result.passed, false);
  assert.equal(result.findings.length, 1);
  assert.equal(result.analyses[0].isWrite, true);
  assert.equal(result.analyses[0].hasSealAad, false);
});

test("nested event.update ceParticipantProfiles relation write is flagged", () => {
  const source = `
    export async function write(prisma, ids) {
      await prisma.event.update({
        where: { id: "e1" },
        data: {
          ceParticipantProfiles: {
            update: {
              where: { id: "p1" },
              data: { licenseIdsJson: ids },
            },
          },
        },
      });
    }
  `;
  const result = analyzeCeLicenseSeal(
    files(source, "src/lib/ce-profile-nested.ts")
  );
  assert.equal(result.passed, false);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].path, "src/lib/ce-profile-nested.ts");
  assertQuotesObligations(result.findings[0].message);
  assert.equal(result.analyses[0].isWrite, true);
  assert.equal(result.analyses[0].hasSealAad, false);
});

test("nested relation write with same-scope FIELD_AAD call argument passes", () => {
  const source = `
    import { FIELD_AAD, sealJsonField } from "@/lib/field-encryption";

    export async function write(prisma, ids) {
      await prisma.event.update({
        where: { id: "e1" },
        data: {
          ceParticipantProfiles: {
            update: {
              where: { id: "p1" },
              data: {
                licenseIdsJson: sealJsonField(ids, FIELD_AAD.CE_LICENSE_IDS_JSON),
              },
            },
          },
        },
      });
    }
  `;
  const result = analyzeCeLicenseSeal(
    files(source, "src/lib/ce-profile-nested-sealed.ts")
  );
  assert.equal(result.passed, true);
  assert.deepEqual(result.findings, []);
  assert.equal(result.analyses[0].isWrite, true);
  assert.equal(result.analyses[0].hasSealAad, true);
});

test("FIELD_AAD in a different function does not suppress an unsealed write", () => {
  const source = `
    import { FIELD_AAD } from "@/lib/field-encryption";

    export function logLicenseAad() {
      console.log("context", FIELD_AAD.CE_LICENSE_IDS_JSON);
    }

    export async function write(prisma, ids) {
      await prisma.ceParticipantProfile.create({
        data: { licenseIdsJson: ids },
      });
    }
  `;
  const result = analyzeCeLicenseSeal(
    files(source, "src/lib/ce-profile-aad-other-fn.ts")
  );
  assert.equal(result.passed, false);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].path, "src/lib/ce-profile-aad-other-fn.ts");
  assertQuotesObligations(result.findings[0].message);
  assert.equal(result.analyses[0].isWrite, true);
  assert.equal(result.analyses[0].hasSealAad, false);
});

test("unsealed write under src/generated/ is skipped, not flagged", () => {
  const result = analyzeCeLicenseSeal(
    files(
      unsealedMutation("create"),
      "src/generated/prisma/client.ts"
    )
  );
  assert.equal(result.passed, true);
  assert.deepEqual(result.findings, []);
  assert.equal(result.analyses[0].skipped, true);
  assert.equal(result.analyses[0].skippedReason, "generated");
  assert.equal(result.analyses[0].flagged, false);
});

test("live-tree scan of the real src/ directory currently has zero findings", () => {
  const result = scanSrcDirectory(join(ROOT, "src"), { repoRoot: ROOT });
  assert.deepEqual(
    result.findings,
    [],
    result.findings.map((f) => f.message).join("\n")
  );
  assert.equal(result.passed, true);
});
