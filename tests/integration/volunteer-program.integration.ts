/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Real PostgreSQL proof for the volunteer interest service.
 * Vitest does not discover this file. It imports a client only after the
 * URL guard below accepts the disposable local database.
 *
 * Copy-paste from the repository root:
 *
 *   DATABASE_URL=postgresql://volunteer_dev@127.0.0.1:56327/volunteer_service_proof \
 *   NODE_OPTIONS=--conditions=react-server \
 *   npx tsx tests/integration/volunteer-program.integration.ts
 *
 * Expected: refusal checks exit 1, then one profile for concurrent emails,
 * a same-event organizer email collision returns email_in_use and leaves
 * both identities unchanged, wrong-event references fail, waiver snapshots
 * stay on the approved text, and an induced acceptance failure — while a
 * benefit is enabled — leaves zero new profile, grant, and acceptance rows.
 * The last line is `volunteer-program proof: ok`.
 *
 * Synthetic rows and the FAIL_EVIDENCE trigger are removed from
 * volunteer_service_proof only. This file never reads .env.
 *
 * A child that reaches past the URL guard exits with a sentinel status
 * before any database import. That sentinel is not a refusal. The parent
 * rejects it. The check that this is not vacuous uses synthetic output and
 * a temporary copy whose guard call and proof entry point are removed, so
 * the copy can only take the sentinel path. The live file always keeps
 * the guard.
 */

import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { strict as assert } from "node:assert";

const PROOF_DATABASE = "volunteer_service_proof";
const PROOF_URL = "postgresql://volunteer_dev@127.0.0.1:56327/volunteer_service_proof";

function proofTargetError(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim() === "") return "DATABASE_URL is missing.";
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "DATABASE_URL is not a URL.";
  }
  if (url.protocol !== "postgresql:") return "database protocol is not postgresql.";
  if (url.username !== "volunteer_dev") return "database user is not volunteer_dev.";
  if (url.password !== "") return "database URL must not include a password.";
  if (url.hostname !== "127.0.0.1") return "database host is not the loopback 127.0.0.1.";
  if (url.port !== "56327") return "database port is not 56327.";
  if (url.pathname !== `/${PROOF_DATABASE}`) {
    return "database name is not volunteer_service_proof.";
  }
  if (url.searchParams.has("host") || url.searchParams.has("hostaddr")) {
    return "database URL must not override host or hostaddr.";
  }
  if ([...url.searchParams.keys()].length > 0) {
    return "database URL must not include query parameters.";
  }
  const lower = raw.toLowerCase();
  if (lower.includes("neon.tech") || lower.includes("sslmode")) {
    return "database URL is not the local disposable proof database.";
  }
  return null;
}

const REFUSAL_MARKER = "volunteer-program proof refused:";
const SENTINEL_MARKER = "volunteer-program proof sentinel:";
const SENTINEL_STATUS = 86;

function refuse(message: string): never {
  console.error(`${REFUSAL_MARKER} ${message}`);
  process.exit(1);
}

/** Distinct from refuse(). Must run before any database import or connection. */
function sentinelExit(): never {
  console.error(`${SENTINEL_MARKER} child reached past the URL guard`);
  process.exit(SENTINEL_STATUS);
}

function assertProofTarget(): void {
  const error = proofTargetError(process.env.DATABASE_URL);
  if (error) refuse(error);
}

assertProofTarget();

if (process.env.VOLUNTEER_PROOF_CHILD === "1") {
  sentinelExit();
}

function classifyChildProof(
  status: number | null,
  output: string,
): "refused" | "sentinel" | "other" {
  if (output.includes(SENTINEL_MARKER) || status === SENTINEL_STATUS) return "sentinel";
  if (
    typeof status === "number" &&
    status !== 0 &&
    output.includes(REFUSAL_MARKER) &&
    !output.includes("proof client imported") &&
    !output.includes("volunteer-program proof: ok")
  ) {
    return "refused";
  }
  return "other";
}

type Failure = { ok: false; code: string; message: string; waiver?: { version: number; text: string } };
type Success<T> = { ok: true; value: T };

function assertFailure(result: { ok: boolean }, code: string): asserts result is Failure {
  assert.equal(result.ok, false, `expected ${code}, got success`);
  assert.equal((result as Failure).code, code);
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function repoRoot(): string {
  const root = process.cwd();
  if (!existsSync(path.join(root, "tests/integration/volunteer-program.integration.ts"))) {
    refuse("run this proof from the repository root.");
  }
  return root;
}

function assertChildRefuses(databaseUrl: string | undefined, label: string): void {
  const root = repoRoot();
  const env: NodeJS.ProcessEnv = { ...process.env, VOLUNTEER_PROOF_CHILD: "1" };
  if (databaseUrl === undefined) delete env.DATABASE_URL;
  else env.DATABASE_URL = databaseUrl;
  const result = spawnSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--import",
      "tsx",
      path.join(root, "tests/integration/volunteer-program.integration.ts"),
    ],
    { cwd: root, env, encoding: "utf8", timeout: 30_000 },
  );
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const kind = classifyChildProof(result.status, output);
  assert.equal(kind, "refused", `${label} classified as ${kind}\n${output}`);
  console.log(`proof refusal: ${label} exit ${result.status}`);
}

function assertSentinelCopyIsRejected(): void {
  assert.equal(
    classifyChildProof(SENTINEL_STATUS, `${SENTINEL_MARKER} child reached past the URL guard\n`),
    "sentinel",
  );
  assert.equal(
    classifyChildProof(1, `${REFUSAL_MARKER} DATABASE_URL is missing.\n`),
    "refused",
  );
  assert.equal(
    classifyChildProof(
      1,
      `${REFUSAL_MARKER} child passed the URL guard.\n${SENTINEL_MARKER} child reached past the URL guard\n`,
    ),
    "sentinel",
  );

  const root = repoRoot();
  const sourcePath = path.join(root, "tests/integration/volunteer-program.integration.ts");
  const source = readFileSync(sourcePath, "utf8");
  const guardCall = "\n" + "assert" + "ProofTarget();\n";
  // Split so this source does not itself contain the invocation text.
  const mainCall = "main()." + "then(";
  assert.equal(source.split(guardCall).length - 1, 1);
  assert.equal(source.split(mainCall).length - 1, 1);
  const withoutGuard = source.replace(guardCall, "\n");
  const mainStart = withoutGuard.indexOf(mainCall);
  assert.ok(mainStart > 0);
  const stripped = `${withoutGuard.slice(0, mainStart)}console.error("volunteer-program proof copy fell through");\nprocess.exit(2);\n`;
  const guardInvocation = "assert" + "ProofTarget();";
  const sentinelInvocation = "sentinel" + "Exit();";
  assert.equal(stripped.includes(guardInvocation), false);
  assert.equal(stripped.includes(sentinelInvocation), true);
  assert.equal(stripped.includes(mainCall), false);
  assert.equal(stripped.includes(SENTINEL_MARKER), true);
  const dir = mkdtempSync(path.join(tmpdir(), "volunteer-proof-sentinel-"));
  const copyPath = path.join(dir, "sentinel-only-copy.ts");
  writeFileSync(copyPath, stripped);
  try {
    const env: NodeJS.ProcessEnv = { ...process.env, VOLUNTEER_PROOF_CHILD: "1" };
    delete env.DATABASE_URL;
    const result = spawnSync(
      process.execPath,
      ["--conditions=react-server", "--import", "tsx", copyPath],
      { cwd: root, env, encoding: "utf8", timeout: 30_000 },
    );
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
    assert.equal(classifyChildProof(result.status, output), "sentinel", output);
    assert.notEqual(classifyChildProof(result.status, output), "refused");
    assert.doesNotMatch(output, /proof client imported/);
    assert.doesNotMatch(output, /volunteer-program proof: ok/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log("proof sentinel: parent rejects the sentinel path");
}

const TRIGGER_NAME = "volunteer_service_proof_fail_acceptance";
const FUNCTION_NAME = "volunteer_service_proof_fail_acceptance";

const CREATE_FUNCTION_SQL = `
CREATE OR REPLACE FUNCTION ${FUNCTION_NAME}()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."typedName" = 'FAIL_EVIDENCE' THEN
    RAISE EXCEPTION 'volunteer_service_proof induced acceptance failure'
      USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM "VolunteerWaiverVersion" AS version
    JOIN "VolunteerProgram" AS program ON program."eventId" = NEW."eventId"
    WHERE version."id" = NEW."waiverVersionId"
      AND version."eventId" = NEW."eventId"
      AND version."approvedAt" IS NOT NULL
      AND program."currentWaiverVersionId" = version."id"
      AND version."text" = NEW."textSnapshot"
      AND version."textSha256" = NEW."textSha256"
  ) THEN
    RAISE EXCEPTION 'volunteer_service_proof rejected stale or unapproved waiver evidence'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
`;

const DROP_TRIGGER_SQL = `DROP TRIGGER IF EXISTS ${TRIGGER_NAME} ON "VolunteerWaiverAcceptance"`;
const DROP_FUNCTION_SQL = `DROP FUNCTION IF EXISTS ${FUNCTION_NAME}()`;
const CREATE_TRIGGER_SQL = `
CREATE TRIGGER ${TRIGGER_NAME}
BEFORE INSERT ON "VolunteerWaiverAcceptance"
FOR EACH ROW
EXECUTE FUNCTION ${FUNCTION_NAME}()
`;

async function main(): Promise<void> {
  assertSentinelCopyIsRejected();
  for (const [url, label] of [
    [undefined, "missing URL"],
    ["postgresql://volunteer_dev@8.8.8.8:56327/volunteer_service_proof", "non-loopback host"],
    ["postgresql://volunteer_dev@127.0.0.1:56327/volunteer_service_shadow", "wrong database"],
    ["postgresql://volunteer_dev:secret@127.0.0.1:56327/volunteer_service_proof", "password"],
    [
      "postgresql://volunteer_dev@127.0.0.1:56327/volunteer_service_proof?host=example.com",
      "host override",
    ],
    ["postgresql://volunteer_dev@127.0.0.1:5432/postgres", "wrong port and database"],
  ] as const) {
    assert.notEqual(proofTargetError(url), null, label);
  }
  assert.equal(proofTargetError(PROOF_URL), null);
  assertChildRefuses(undefined, "missing URL");
  assertChildRefuses(
    "postgresql://volunteer_dev@8.8.8.8:56327/volunteer_service_proof",
    "non-loopback host",
  );
  assertChildRefuses(
    "postgresql://volunteer_dev@127.0.0.1:56327/volunteer_service_shadow",
    "wrong database",
  );

  const { PrismaClient } = await import("../../src/generated/prisma/client");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const service = await import("../../src/lib/volunteer-program-service");
  const { prisma: appPrisma } = await import("../../src/lib/db");
  console.log("proof client imported");
  const proof = new PrismaClient({
    adapter: new PrismaPg({ connectionString: PROOF_URL }),
  });
  const runId = randomUUID().slice(0, 8);
  const slugPrefix = `vp-svc-proof-${runId}`;
  const actor = { id: "proof_organizer" };
  const now = new Date("2027-03-01T15:00:00.000Z");
  const deadline = new Date("2027-04-01T00:00:00.000Z");
  const firstText = "Proof waiver wording version one.";
  const secondText = "Proof waiver wording version two.";

  async function dropTrigger(): Promise<void> {
    await proof.$executeRawUnsafe(DROP_TRIGGER_SQL);
    await proof.$executeRawUnsafe(DROP_FUNCTION_SQL);
  }

  async function installTrigger(): Promise<void> {
    await dropTrigger();
    await proof.$executeRawUnsafe(CREATE_FUNCTION_SQL);
    await proof.$executeRawUnsafe(CREATE_TRIGGER_SQL);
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

  async function makeEvent(name: string): Promise<string> {
    const event = await proof.event.create({
      data: {
        name,
        slug: `${slugPrefix}-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
        startDate: new Date("2027-09-01T13:00:00.000Z"),
        endDate: new Date("2027-09-02T21:00:00.000Z"),
      },
      select: { id: true },
    });
    return event.id;
  }

  function config(overrides: Record<string, unknown> = {}) {
    return {
      enabled: true,
      signupOpen: true,
      deadline: null,
      intro: "Tell us how you would like to help.",
      eligibility: "An organizer reviews each application.",
      interests: [
        { id: "check-in", label: "Check-in and registration", enabled: true },
        { id: "other", label: "Other", enabled: true },
      ],
      benefits: [
        {
          id: "shirt",
          label: "Volunteer shirt",
          conditions: "While supplies last.",
          enabled: true,
        },
        { id: "training", label: "Training", conditions: "", enabled: false },
      ],
      waiverRequired: false,
      ...overrides,
    };
  }

  function form(overrides: Record<string, unknown> = {}) {
    return {
      name: "Ada Lovelace",
      email: "ada@example.com",
      phone: "555-0100",
      interests: ["check-in"],
      availability: "Mornings",
      skills: "Desks",
      otherHelp: "",
      ...overrides,
    };
  }

  try {
    await dropTrigger();
    const beforePrograms = await proof.volunteerProgram.count();
    const eventId = await makeEvent("Primary Conference");
    const otherEventId = await makeEvent("Other Conference");
    const pub = await service.getPublicVolunteerProgram(eventId, { now });
    const org = await service.getOrganizerVolunteerProgram(eventId, actor, { now });
    assert.equal(pub.ok, true);
    assert.equal(org.ok, true);
    if (pub.ok) {
      assert.equal(pub.value.enabled, false);
      assert.equal(pub.value.intro, "");
      assert.equal(pub.value.benefits.length, 0);
      assert.equal(JSON.stringify(pub.value).includes("ada@"), false);
    }
    if (org.ok) assert.equal(org.value.persisted, false);
    assert.equal(await proof.volunteerProgram.count(), beforePrograms);
    console.log("proof: getters do not insert");

    const saved = await service.saveVolunteerProgram(eventId, config(), actor, { now });
    assert.equal(saved.ok, true);
    const emptyBenefits = await service.saveVolunteerProgram(
      eventId,
      config({ benefits: [] }),
      actor,
      { now },
    );
    assert.equal(emptyBenefits.ok, true);
    if (emptyBenefits.ok) assert.deepEqual(emptyBenefits.value.benefits, []);
    await service.saveVolunteerProgram(eventId, config(), actor, { now });

    const created = (await service.submitVolunteerApplication(eventId, form({
      email: "  Ada@Example.COM ",
      interests: ["check-in", "other"],
      otherHelp: "Anywhere useful",
    }), { now })) as Success<{ status: string }>;
    assert.deepEqual(created, { ok: true, value: { status: "accepted" } });
    const profiles = await proof.volunteerProfile.findMany({ where: { eventId } });
    assert.equal(profiles.length, 1);
    assert.equal(profiles[0]!.email, "ada@example.com");
    assert.equal(profiles[0]!.emailNormalized, "ada@example.com");
    assert.equal(profiles[0]!.name, "Ada Lovelace");
    assert.deepEqual(profiles[0]!.interests, ["check-in", "other"]);
    const grants = await proof.volunteerBenefitGrant.findMany({
      where: { profileId: profiles[0]!.id },
    });
    assert.equal(grants.length, 1);
    assert.equal(grants[0]!.benefitKey, "shirt");
    assert.equal(grants[0]!.labelSnapshot, "Volunteer shirt");
    assert.equal(grants[0]!.status, "PENDING");
    assert.equal(await proof.volunteerWaiverAcceptance.count({ where: { eventId } }), 0);
    assert.equal(await proof.registration.count({ where: { eventId } }), 0);

    const duplicate = await service.submitVolunteerApplication(
      eventId,
      form({ email: "ADA@example.com", name: "Overwrite" }),
      { now },
    );
    assert.deepEqual(duplicate, created);
    const afterDuplicate = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: profiles[0]!.id },
    });
    assert.equal(afterDuplicate.name, "Ada Lovelace");
    assert.equal(
      await proof.volunteerBenefitGrant.count({ where: { profileId: profiles[0]!.id } }),
      1,
    );

    const racedEventId = await makeEvent("Race Conference");
    assert.equal(
      (await service.saveVolunteerProgram(racedEventId, config(), actor, { now })).ok,
      true,
    );
    const [left, right] = await Promise.all([
      service.submitVolunteerApplication(
        racedEventId,
        form({ email: "Ada@Example.com", name: "Ada Lovelace" }),
        { now },
      ),
      service.submitVolunteerApplication(
        racedEventId,
        form({ email: " ada@example.com ", name: "Different Name" }),
        { now },
      ),
    ]);
    assert.deepEqual(left, { ok: true, value: { status: "accepted" } });
    assert.deepEqual(right, { ok: true, value: { status: "accepted" } });
    const raced = await proof.volunteerProfile.findMany({
      where: { eventId: racedEventId, emailNormalized: "ada@example.com" },
    });
    assert.equal(raced.length, 1);
    assert.equal(raced[0]!.email, "ada@example.com");
    assert.equal(
      await proof.volunteerBenefitGrant.count({ where: { profileId: raced[0]!.id } }),
      1,
    );
    console.log("proof: concurrent email submissions left 1 profile");

    await service.saveVolunteerProgram(
      eventId,
      config({ deadline: deadline.toISOString() }),
      actor,
      { now },
    );
    const atDeadline = await service.submitVolunteerApplication(
      eventId,
      form({ email: "ontime@example.com", name: "On Time" }),
      { now: deadline },
    );
    assert.equal(atDeadline.ok, true);
    const late = await service.submitVolunteerApplication(
      eventId,
      form({ email: "late@example.com", name: "Too Late" }),
      { now: new Date(deadline.getTime() + 1) },
    );
    assertFailure(late, "deadline_passed");
    assert.equal(
      await proof.volunteerProfile.count({
        where: { eventId, emailNormalized: "late@example.com" },
      }),
      0,
    );

    const adaIdentity = await proof.volunteerProfile.findFirstOrThrow({
      where: { eventId, emailNormalized: "ada@example.com" },
    });
    const ontimeIdentity = await proof.volunteerProfile.findFirstOrThrow({
      where: { eventId, emailNormalized: "ontime@example.com" },
    });
    assert.equal(
      await proof.volunteerWaiverAcceptance.count({
        where: { profileId: { in: [adaIdentity.id, ontimeIdentity.id] } },
      }),
      0,
    );
    const emailCollision = await service.updateOrganizerVolunteerProfile(
      eventId,
      ontimeIdentity.id,
      { email: " Ada@Example.com " },
      actor,
    );
    assertFailure(emailCollision, "email_in_use");
    assert.equal(/prisma|P2002|Unique constraint/i.test(emailCollision.message), false);
    const adaUnchanged = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: adaIdentity.id },
    });
    const ontimeUnchanged = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: ontimeIdentity.id },
    });
    assert.equal(adaUnchanged.name, adaIdentity.name);
    assert.equal(adaUnchanged.email, adaIdentity.email);
    assert.equal(adaUnchanged.emailNormalized, adaIdentity.emailNormalized);
    assert.equal(adaUnchanged.phone, adaIdentity.phone);
    assert.equal(adaUnchanged.updatedAt.toISOString(), adaIdentity.updatedAt.toISOString());
    assert.equal(ontimeUnchanged.name, ontimeIdentity.name);
    assert.equal(ontimeUnchanged.email, ontimeIdentity.email);
    assert.equal(ontimeUnchanged.emailNormalized, ontimeIdentity.emailNormalized);
    assert.equal(ontimeUnchanged.phone, ontimeIdentity.phone);
    assert.equal(ontimeUnchanged.updatedAt.toISOString(), ontimeIdentity.updatedAt.toISOString());
    console.log("proof: same-event organizer email collision returned email_in_use");

    const blockedWaiver = await service.saveVolunteerProgram(
      eventId,
      config({ waiverRequired: true, deadline: null }),
      actor,
    );
    assertFailure(blockedWaiver, "waiver_unapproved");
    const draft = await service.createVolunteerWaiverDraft(
      eventId,
      { text: `  ${firstText}  ` },
      actor,
      { now },
    );
    assert.equal(draft.ok, true);
    if (!draft.ok) throw new Error("waiver draft was not saved");
    assert.equal(draft.value.text, firstText);
    assert.equal(draft.value.textSha256, sha256(firstText));
    const programRow = await proof.volunteerProgram.findUniqueOrThrow({ where: { eventId } });
    assert.equal(programRow.currentWaiverVersionId, null);
    assert.equal(programRow.waiverRequired, false);
    const approved = await service.approveVolunteerWaiverVersion(
      eventId,
      draft.value.id,
      actor,
      { now },
    );
    const approvedAgain = await service.approveVolunteerWaiverVersion(
      eventId,
      draft.value.id,
      { id: "proof_other" },
      { now: new Date(now.getTime() + 60_000) },
    );
    assert.equal(approved.ok && approvedAgain.ok, true);
    if (!approved.ok || !approvedAgain.ok) throw new Error("waiver approval was not saved");
    assert.equal(approvedAgain.value.approvedAt, approved.value.approvedAt);
    assert.equal(approvedAgain.value.approvedById, actor.id);
    const storedApproval = await proof.volunteerWaiverVersion.findUniqueOrThrow({
      where: { id: draft.value.id },
    });
    assert.equal(storedApproval.approvedById, actor.id);
    assert.equal(storedApproval.approvedAt?.toISOString(), approved.value.approvedAt);

    const selected = await service.selectCurrentVolunteerWaiverVersion(
      eventId,
      draft.value.id,
      actor,
    );
    assert.equal(selected.ok, true);
    const required = await service.saveVolunteerProgram(
      eventId,
      config({ waiverRequired: true, deadline: null }),
      actor,
    );
    assert.equal(required.ok, true);

    const profilesBeforeUnchecked = await proof.volunteerProfile.count({ where: { eventId } });
    const acceptancesBeforeUnchecked = await proof.volunteerWaiverAcceptance.count({
      where: { eventId },
    });
    const grantsBeforeUnchecked = await proof.volunteerBenefitGrant.count({
      where: { profile: { eventId } },
    });
    const unchecked = await service.submitVolunteerApplication(
      eventId,
      form({ email: "needs-waiver@example.com", name: "Needs Waiver" }),
      { now },
    );
    assertFailure(unchecked, "waiver_unchecked");
    assert.equal(unchecked.message, "Accept the current waiver and type your name.");
    assert.deepEqual(unchecked.waiver, { version: 1, text: firstText });
    assert.deepEqual(Object.keys(unchecked).sort(), ["code", "message", "ok", "waiver"]);
    assert.deepEqual(Object.keys(unchecked.waiver ?? {}).sort(), ["text", "version"]);
    assert.equal(
      await proof.volunteerProfile.count({ where: { eventId } }),
      profilesBeforeUnchecked,
    );
    assert.equal(
      await proof.volunteerWaiverAcceptance.count({ where: { eventId } }),
      acceptancesBeforeUnchecked,
    );
    assert.equal(
      await proof.volunteerBenefitGrant.count({ where: { profile: { eventId } } }),
      grantsBeforeUnchecked,
    );
    const stale = await service.submitVolunteerApplication(
      eventId,
      form({
        email: "needs-waiver@example.com",
        name: "Needs Waiver",
        waiver: { accepted: true, version: 9, typedName: "Needs Waiver" },
      }),
      { now },
    );
    assertFailure(stale, "waiver_stale");
    assert.deepEqual(Object.keys(stale.waiver ?? {}).sort(), ["text", "version"]);
    assert.equal(stale.waiver?.text, firstText);
    assert.equal(
      await proof.volunteerProfile.count({
        where: { eventId, emailNormalized: "needs-waiver@example.com" },
      }),
      0,
    );

    const otherDraft = await service.createVolunteerWaiverDraft(
      otherEventId,
      { text: "Other event wording." },
      actor,
    );
    assert.equal(otherDraft.ok, true);
    if (!otherDraft.ok) throw new Error("other-event waiver draft was not saved");
    await service.approveVolunteerWaiverVersion(otherEventId, otherDraft.value.id, actor, {
      now,
    });
    const crossApprove = await service.approveVolunteerWaiverVersion(
      eventId,
      otherDraft.value.id,
      actor,
      { now },
    );
    assertFailure(crossApprove, "not_found");
    const crossSelect = await service.selectCurrentVolunteerWaiverVersion(
      eventId,
      otherDraft.value.id,
      actor,
    );
    assertFailure(crossSelect, "not_found");
    await assert.rejects(
      () =>
        proof.volunteerProgram.update({
          where: { eventId },
          data: { currentWaiverVersionId: otherDraft.value.id },
        }),
      (error: { code?: string }) => {
        assert.equal(error.code, "P2003");
        return true;
      },
    );
    const stillCurrent = await proof.volunteerProgram.findUniqueOrThrow({ where: { eventId } });
    assert.equal(stillCurrent.currentWaiverVersionId, draft.value.id);
    const primaryProfile = await proof.volunteerProfile.findFirstOrThrow({
      where: { eventId, emailNormalized: "ada@example.com" },
    });
    await assert.rejects(
      () =>
        proof.volunteerWaiverAcceptance.create({
          data: {
            eventId,
            profileId: primaryProfile.id,
            waiverVersionId: otherDraft.value.id,
            textSnapshot: "cross",
            textSha256: sha256("cross"),
            typedName: "Cross Event",
          },
        }),
      (error: { code?: string }) => {
        assert.equal(error.code, "P2003");
        return true;
      },
    );
    console.log("proof: wrong-event references failed");

    await installTrigger();
    const acceptedWaiver = await service.submitVolunteerApplication(
      eventId,
      form({
        email: "waived@example.com",
        name: "Waived Person",
        waiver: { accepted: true, version: 1, typedName: " Waived Person " },
      }),
      { now },
    );
    assert.deepEqual(acceptedWaiver, { ok: true, value: { status: "accepted" } });
    const waived = await proof.volunteerProfile.findFirstOrThrow({
      where: { eventId, emailNormalized: "waived@example.com" },
    });
    const acceptance = await proof.volunteerWaiverAcceptance.findFirstOrThrow({
      where: { profileId: waived.id },
    });
    assert.equal(acceptance.textSnapshot, firstText);
    assert.equal(acceptance.textSha256, sha256(firstText));
    assert.equal(acceptance.typedName, "Waived Person");
    assert.equal(acceptance.waiverVersionId, draft.value.id);

    const replacement = await service.createVolunteerWaiverDraft(
      eventId,
      { text: secondText },
      actor,
    );
    assert.equal(replacement.ok, true);
    if (!replacement.ok) throw new Error("replacement waiver draft was not saved");
    const currentDuringDraft = await proof.volunteerProgram.findUniqueOrThrow({
      where: { eventId },
    });
    assert.equal(currentDuringDraft.currentWaiverVersionId, draft.value.id);
    const historical = await proof.volunteerWaiverVersion.findUniqueOrThrow({
      where: { id: draft.value.id },
    });
    assert.equal(historical.text, firstText);
    const staleReplacement = await service.submitVolunteerApplication(
      eventId,
      form({
        email: "second@example.com",
        name: "Second Person",
        waiver: { accepted: true, version: 2, typedName: "Second Person" },
      }),
      { now },
    );
    assertFailure(staleReplacement, "waiver_stale");
    assert.equal(staleReplacement.waiver?.text, firstText);
    assert.equal(
      await proof.volunteerProfile.count({
        where: { eventId, emailNormalized: "second@example.com" },
      }),
      0,
    );
    await service.approveVolunteerWaiverVersion(eventId, replacement.value.id, actor, { now });
    await service.selectCurrentVolunteerWaiverVersion(eventId, replacement.value.id, actor);
    const secondAccepted = await service.submitVolunteerApplication(
      eventId,
      form({
        email: "second@example.com",
        name: "Second Person",
        waiver: { accepted: true, version: 2, typedName: "Second Person" },
      }),
      { now },
    );
    assert.equal(secondAccepted.ok, true);
    const firstAcceptance = await proof.volunteerWaiverAcceptance.findFirstOrThrow({
      where: { profileId: waived.id },
    });
    assert.equal(firstAcceptance.textSnapshot, firstText);
    const secondAcceptance = await proof.volunteerWaiverAcceptance.findFirstOrThrow({
      where: { profile: { emailNormalized: "second@example.com" } },
    });
    assert.equal(secondAcceptance.textSnapshot, secondText);
    assert.equal(secondAcceptance.textSha256, sha256(secondText));
    console.log("proof: waiver snapshots preserved");

    const wrongProfile = await service.getOrganizerVolunteerProfile(
      otherEventId,
      waived.id,
      actor,
    );
    assertFailure(wrongProfile, "not_found");
    const wrongUpdate = await service.updateOrganizerVolunteerProfile(
      otherEventId,
      waived.id,
      { phone: "999", internalNotes: "leak" },
      actor,
    );
    assertFailure(wrongUpdate, "not_found");
    const unchanged = await proof.volunteerProfile.findUniqueOrThrow({ where: { id: waived.id } });
    assert.equal(unchanged.phone, "555-0100");
    assert.equal(unchanged.internalNotes, "");

    const lockedUpdate = await service.updateOrganizerVolunteerProfile(
      eventId,
      waived.id,
      { name: "New Name", phone: "222" },
      actor,
    );
    assertFailure(lockedUpdate, "identity_locked");
    const stillNamed = await proof.volunteerProfile.findUniqueOrThrow({ where: { id: waived.id } });
    assert.equal(stillNamed.name, "Waived Person");
    assert.equal(stillNamed.phone, "555-0100");
    const noted = await service.updateOrganizerVolunteerProfile(
      eventId,
      waived.id,
      { phone: "333", internalNotes: "Bring a vest", skills: "Radios" },
      actor,
    );
    assert.equal(noted.ok, true);
    const status = await service.setVolunteerProfileStatus(
      eventId,
      waived.id,
      "APPROVED",
      actor,
      { now },
    );
    assert.equal(status.ok, true);
    if (status.ok) {
      assert.equal(status.value.status, "APPROVED");
      assert.equal(status.value.statusUpdatedById, actor.id);
      assert.equal(status.value.statusUpdatedAt, now.toISOString());
    }

    await service.saveVolunteerProgram(
      eventId,
      config({
        waiverRequired: true,
        benefits: [
          {
            id: "shirt",
            label: "Renamed shirt",
            conditions: "Rewritten conditions.",
            enabled: false,
          },
        ],
      }),
      actor,
    );
    const snap = await proof.volunteerBenefitGrant.findFirstOrThrow({
      where: { profileId: waived.id, benefitKey: "shirt" },
    });
    assert.equal(snap.labelSnapshot, "Volunteer shirt");
    assert.equal(snap.conditionsSnapshot, "While supplies last.");
    const fulfilled = await service.setVolunteerBenefitStatus(
      eventId,
      waived.id,
      "shirt",
      "FULFILLED",
      actor,
      { now },
    );
    assert.equal(fulfilled.ok, true);
    if (fulfilled.ok) {
      assert.equal(fulfilled.value.fulfilledById, actor.id);
      assert.equal(fulfilled.value.labelSnapshot, "Volunteer shirt");
    }
    assert.equal(await proof.registration.count({ where: { eventId } }), 0);
    assert.equal(await proof.ticketType.count({ where: { eventId } }), 0);
    const reset = await service.setVolunteerBenefitStatus(
      eventId,
      waived.id,
      "shirt",
      "PENDING",
      actor,
      { now: new Date(now.getTime() + 1000) },
    );
    assert.equal(reset.ok, true);
    if (reset.ok) {
      assert.equal(reset.value.status, "PENDING");
      assert.equal(reset.value.fulfilledAt, null);
      assert.equal(reset.value.fulfilledById, null);
      assert.equal(reset.value.labelSnapshot, "Volunteer shirt");
    }

    const enabledBenefit = await service.saveVolunteerProgram(
      eventId,
      config({
        waiverRequired: true,
        deadline: null,
        benefits: [
          {
            id: "shirt",
            label: "Volunteer shirt",
            conditions: "While supplies last.",
            enabled: true,
          },
        ],
      }),
      actor,
    );
    assert.equal(enabledBenefit.ok, true);
    if (!enabledBenefit.ok) throw new Error("enabled benefit was not saved");
    assert.equal(
      enabledBenefit.value.benefits.some(
        (benefit) => benefit.id === "shirt" && benefit.enabled,
      ),
      true,
    );
    const programAtFailure = await proof.volunteerProgram.findUniqueOrThrow({
      where: { eventId },
    });
    assert.equal(programAtFailure.waiverRequired, true);
    assert.equal(programAtFailure.currentWaiverVersionId, replacement.value.id);
    const benefitsAtFailure = programAtFailure.benefits as Array<{
      id?: string;
      enabled?: boolean;
    }>;
    assert.equal(
      benefitsAtFailure.some((benefit) => benefit.id === "shirt" && benefit.enabled === true),
      true,
    );
    const shirtSnapshot = await proof.volunteerBenefitGrant.findFirstOrThrow({
      where: { profileId: waived.id, benefitKey: "shirt" },
    });
    assert.equal(shirtSnapshot.labelSnapshot, "Volunteer shirt");
    assert.equal(shirtSnapshot.conditionsSnapshot, "While supplies last.");

    const beforeFail = {
      profiles: await proof.volunteerProfile.count({ where: { eventId } }),
      grants: await proof.volunteerBenefitGrant.count({
        where: { profile: { eventId } },
      }),
      acceptances: await proof.volunteerWaiverAcceptance.count({ where: { eventId } }),
    };
    await assert.rejects(
      () =>
        service.submitVolunteerApplication(
          eventId,
          form({
            email: "fail.evidence@example.com",
            name: "Fail Evidence",
            waiver: { accepted: true, version: 2, typedName: "FAIL_EVIDENCE" },
          }),
          { now },
        ),
      /induced acceptance failure/,
    );
    assert.equal(
      await proof.volunteerProfile.count({
        where: { eventId, emailNormalized: "fail.evidence@example.com" },
      }),
      0,
    );
    assert.equal(
      await proof.volunteerWaiverAcceptance.count({
        where: { eventId, typedName: "FAIL_EVIDENCE" },
      }),
      0,
    );
    assert.equal(await proof.volunteerProfile.count({ where: { eventId } }), beforeFail.profiles);
    assert.equal(
      await proof.volunteerBenefitGrant.count({ where: { profile: { eventId } } }),
      beforeFail.grants,
    );
    assert.equal(
      await proof.volunteerWaiverAcceptance.count({ where: { eventId } }),
      beforeFail.acceptances,
    );
    console.log("proof: evidence failure rolled back");

    const detail = await service.getOrganizerVolunteerProfile(eventId, waived.id, actor);
    assert.equal(detail.ok, true);
    const exported = await service.exportVolunteerRoster(eventId, {}, actor, { now });
    assert.equal(exported.ok, true);
    if (exported.ok && detail.ok) {
      assert.equal(exported.value.csv.includes("Bring a vest"), false);
      assert.equal(exported.value.csv.includes(firstText), false);
      assert.equal(exported.value.csv.includes(secondText), false);
      assert.equal(detail.value.internalNotes, "Bring a vest");
      assert.equal(detail.value.acceptances.some((row) => row.textSnapshot === firstText), true);
    }
    const publicAfter = await service.getPublicVolunteerProgram(eventId, { now });
    assert.equal(publicAfter.ok, true);
    if (publicAfter.ok) {
      const body = JSON.stringify(publicAfter.value);
      assert.equal(body.includes("waived@example.com"), false);
      assert.equal(body.includes("Bring a vest"), false);
      assert.equal(body.includes(actor.id), false);
      assert.equal(publicAfter.value.waiver?.text, secondText);
      assert.equal(publicAfter.value.waiver?.version, 2);
    }
  } finally {
    await cleanup();
    await proof.$disconnect();
    await appPrisma.$disconnect();
  }
  console.log("volunteer-program proof: ok");
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
