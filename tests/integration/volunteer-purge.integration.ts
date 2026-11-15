/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Real PostgreSQL proof for seeded-event purge versus volunteer Restrict
 * rows. Vitest does not discover this file. It imports Prisma only
 * after the URL guard below accepts the disposable local database.
 *
 * Copy-paste from the repository root:
 *
 *   DATABASE_URL=postgresql://volunteer_dev@127.0.0.1:56327/volunteer_purge_proof \
 *     npx tsx tests/integration/volunteer-purge.integration.ts
 *
 * Expected: refusal checks exit 1, a pre-existing profile blocks its event,
 * a profile inserted by a BEFORE DELETE trigger surfaces as P2003 and leaves
 * that event in place, and a later clean seeded event in the same batch is
 * deleted. The last line is `volunteer-purge proof: ok`.
 *
 * Synthetic rows and the trigger are removed from volunteer_purge_proof only.
 * This file never reads .env and never invokes the purge CLI.
 */

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { strict as assert } from "node:assert";

const PROOF_URL = "postgresql://volunteer_dev@127.0.0.1:56327/volunteer_purge_proof";

function proofTargetError(raw: string | undefined): string | null {
  if (raw !== PROOF_URL) {
    return "DATABASE_URL is not the disposable volunteer purge proof database.";
  }
  return null;
}

function refuse(message: string): never {
  console.error(`volunteer-purge proof refused: ${message}`);
  process.exit(1);
}

const guardError = proofTargetError(process.env.DATABASE_URL);
if (guardError) refuse(guardError);

function assertRepoRoot(): void {
  if (!existsSync(path.join(process.cwd(), "tests/integration/volunteer-purge.integration.ts"))) {
    refuse("run this proof from the repository root.");
  }
  if (!existsSync(path.join(process.cwd(), "prisma", "schema.prisma"))) {
    refuse("prisma schema is not in the working directory.");
  }
}

function assertChildRefuses(databaseUrl: string | undefined, label: string): void {
  const env: NodeJS.ProcessEnv = { ...process.env, VOLUNTEER_PURGE_PROOF_CHILD: "1" };
  if (databaseUrl === undefined) delete env.DATABASE_URL;
  else env.DATABASE_URL = databaseUrl;
  const result = spawnSync(
    process.execPath,
    ["--import", "tsx", path.join(process.cwd(), "tests/integration/volunteer-purge.integration.ts")],
    { cwd: process.cwd(), env, encoding: "utf8", timeout: 30_000 },
  );
  assert.notEqual(result.status, 0, `${label} should refuse`);
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  assert.match(output, /volunteer-purge proof refused:/, output);
  assert.doesNotMatch(output, /proof client imported/);
  assert.doesNotMatch(output, /volunteer-purge proof: ok/);
  console.log(`proof refusal: ${label} exit ${result.status}`);
}

const DROP_TRIGGER_SQL =
  'DROP TRIGGER IF EXISTS volunteer_purge_proof_late_restrict ON "Event"';
const DROP_FUNCTION_SQL =
  "DROP FUNCTION IF EXISTS volunteer_purge_proof_late_restrict()";
const CREATE_FUNCTION_SQL = `
CREATE OR REPLACE FUNCTION volunteer_purge_proof_late_restrict()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD."slug" LIKE 'vp-purge-proof-%-2-late' THEN
    INSERT INTO "VolunteerProfile" (
      "id",
      "eventId",
      "emailNormalized",
      "email",
      "name",
      "updatedAt"
    ) VALUES (
      'vp-purge-late-' || OLD."id",
      OLD."id",
      'late-proof@example.invalid',
      'late-proof@example.invalid',
      'Late Proof',
      CURRENT_TIMESTAMP
    );
  END IF;
  RETURN OLD;
END;
$$;
`;
const CREATE_TRIGGER_SQL = `
CREATE TRIGGER volunteer_purge_proof_late_restrict
BEFORE DELETE ON "Event"
FOR EACH ROW
EXECUTE FUNCTION volunteer_purge_proof_late_restrict()
`;

async function main(): Promise<void> {
  if (process.env.VOLUNTEER_PURGE_PROOF_CHILD === "1") {
    refuse("child passed the URL guard.");
  }
  assertRepoRoot();
  assert.equal(proofTargetError(PROOF_URL), null);
  assert.notEqual(proofTargetError(undefined), null);
  assert.notEqual(proofTargetError(`${PROOF_URL}?sslmode=require`), null);
  assert.notEqual(
    proofTargetError("postgresql://volunteer_dev@127.0.0.1:56327/volunteer_service_proof"),
    null,
  );
  assert.notEqual(
    proofTargetError("postgresql://volunteer_dev:secret@127.0.0.1:56327/volunteer_purge_proof"),
    null,
  );
  assertChildRefuses(undefined, "missing URL");
  assertChildRefuses(
    "postgresql://volunteer_dev@127.0.0.1:56327/volunteer_service_proof",
    "wrong database",
  );
  assertChildRefuses(
    "postgresql://volunteer_dev@8.8.8.8:56327/volunteer_purge_proof",
    "non-loopback host",
  );

  const { PrismaClient } = await import("../../src/generated/prisma/client");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const purge = await import("../../scripts/purge-seeded-events");
  console.log("proof client imported");

  const proof = new PrismaClient({
    adapter: new PrismaPg({ connectionString: PROOF_URL }),
  });
  const runId = randomUUID().slice(0, 8);
  const slugPrefix = `vp-purge-proof-${runId}`;
  const batch = `seed-fixture:20260826T000000Z:${runId}`;
  const heldEmail = "held-proof@example.invalid";

  async function dropTrigger(): Promise<void> {
    await proof.$executeRawUnsafe(DROP_TRIGGER_SQL);
    await proof.$executeRawUnsafe(DROP_FUNCTION_SQL);
  }

  async function cleanup(): Promise<void> {
    await dropTrigger();
    const events = await proof.event.findMany({
      where: { slug: { startsWith: slugPrefix } },
      select: { id: true },
    });
    const ids = events.map((event) => event.id);
    if (ids.length === 0) return;
    await proof.volunteerWaiverAcceptance.deleteMany({ where: { eventId: { in: ids } } });
    await proof.volunteerBenefitGrant.deleteMany({
      where: { profile: { eventId: { in: ids } } },
    });
    await proof.volunteerProgram.updateMany({
      where: { eventId: { in: ids } },
      data: { currentWaiverVersionId: null },
    });
    await proof.volunteerProgram.deleteMany({ where: { eventId: { in: ids } } });
    await proof.volunteerWaiverVersion.deleteMany({ where: { eventId: { in: ids } } });
    await proof.volunteerProfile.deleteMany({ where: { eventId: { in: ids } } });
    await proof.event.deleteMany({ where: { id: { in: ids } } });
  }

  let proved = false;
  try {
    await dropTrigger();
    await proof.$executeRawUnsafe(CREATE_FUNCTION_SQL);
    await proof.$executeRawUnsafe(CREATE_TRIGGER_SQL);

    async function makeEvent(suffix: string): Promise<string> {
      const event = await proof.event.create({
        data: {
          name: `Purge proof ${suffix}`,
          slug: `${slugPrefix}-${suffix}`,
          startDate: new Date("2027-09-01T13:00:00.000Z"),
          endDate: new Date("2027-09-02T21:00:00.000Z"),
          seedBatch: batch,
        },
        select: { id: true },
      });
      return event.id;
    }

    const heldId = await makeEvent("1-held");
    const lateId = await makeEvent("2-late");
    const cleanId = await makeEvent("3-clean");
    await proof.volunteerProfile.create({
      data: {
        eventId: heldId,
        emailNormalized: heldEmail,
        email: heldEmail,
        name: "Held Proof",
      },
    });

    const logs: string[] = [];
    const errors: string[] = [];
    type PurgeDeps = NonNullable<Parameters<typeof purge.main>[0]>;
    const code = await purge.main({
      db: proof as unknown as PurgeDeps["db"],
      argv: ["--apply", "--batch", batch],
      env: { DATABASE_URL: PROOF_URL },
      log: (line) => logs.push(line),
      error: (line) => errors.push(line),
    });
    const text = [...errors, ...logs].join("\n");
    assert.equal(code, 1, text);
    assert.match(text, /VolunteerProfile: 1 restricted volunteer row/);
    assert.match(
      text,
      /foreign-key restriction blocked delete \(Prisma P2003\); event left intact/,
    );
    assert.match(text, /\[deleted\]/);
    assert.match(text, /Deleted 1 event\(s\)\. Blocked 2 event\(s\)\./);
    assert.equal(text.includes(heldEmail), false);
    assert.equal(text.includes("late-proof@example.invalid"), false);
    assert.equal(text.includes("VolunteerProfile_eventId_fkey"), false);

    const held = await proof.event.findUnique({ where: { id: heldId } });
    const late = await proof.event.findUnique({ where: { id: lateId } });
    const clean = await proof.event.findUnique({ where: { id: cleanId } });
    const heldProfiles = await proof.volunteerProfile.count({ where: { eventId: heldId } });
    const lateProfiles = await proof.volunteerProfile.count({ where: { eventId: lateId } });
    assert.ok(held, "pre-existing volunteer event was deleted");
    assert.equal(heldProfiles, 1);
    assert.ok(late, "late foreign-key event was deleted");
    assert.equal(lateProfiles, 0);
    assert.equal(clean, null);
    console.log("proof: pre-existing profile left its event intact");
    console.log("proof: late foreign key left its event intact");
    console.log("proof: later clean event deleted");
    proved = true;
  } finally {
    await cleanup();
    await proof.$disconnect();
  }
  if (proved) console.log("volunteer-purge proof: ok");
}

main().catch((err: unknown) => {
  console.error(err);
  process.exitCode = 1;
});
