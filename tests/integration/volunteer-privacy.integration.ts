/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 *
 * Real PostgreSQL proof for volunteer data-subject coverage.
 * Vitest does not discover this file. The URL guard runs before Prisma or
 * this module's database client is imported. This file does not read .env.
 *
 * Copy-paste from the repository root, after `npx prisma migrate deploy`
 * against this same URL and with no seed. Set DATA_SUBJECT_ERASURE_KEY and
 * configure an identity provider before running:
 *
 *   DATABASE_URL=postgresql://volunteer_dev@127.0.0.1:56327/volunteer_privacy_proof \
 *   NODE_OPTIONS=--conditions=react-server \
 *   npx tsx tests/integration/volunteer-privacy.integration.ts
 *
 * Expected: refusal checks exit 1 without importing a client, then persisted
 * volunteer export and erasure checks, a waiver refusal with unchanged
 * evidence, an induced rollback plus one retry, erase → service reapply →
 * erase of both profiles, and a service acceptance that fails manual review
 * before writes. The last line is `volunteer-privacy proof: ok`.
 *
 * Synthetic rows, the fail-once trigger, and its table are removed from
 * volunteer_privacy_proof only.
 */

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { strict as assert } from "node:assert";

const PROOF_URL =
  "postgresql://volunteer_dev@127.0.0.1:56327/volunteer_privacy_proof";

function proofTargetError(raw: string | undefined): string | null {
  if (raw === undefined) return "DATABASE_URL is missing.";
  if (raw !== PROOF_URL) {
    return "DATABASE_URL is not the exact disposable volunteer privacy proof URL.";
  }
  return null;
}

function refuse(message: string): never {
  console.error(`volunteer-privacy proof refused: ${message}`);
  process.exit(1);
}

function assertProofTarget(): void {
  const error = proofTargetError(process.env.DATABASE_URL);
  if (error) refuse(error);
}

assertProofTarget();

function repoRoot(): string {
  const root = process.cwd();
  if (!existsSync(path.join(root, "tests/integration/volunteer-privacy.integration.ts"))) {
    refuse("run this proof from the repository root.");
  }
  return root;
}

function assertChildRefuses(databaseUrl: string | undefined, label: string): void {
  const root = repoRoot();
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VOLUNTEER_PRIVACY_PROOF_CHILD: "1",
  };
  if (databaseUrl === undefined) delete env.DATABASE_URL;
  else env.DATABASE_URL = databaseUrl;
  const result = spawnSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--import",
      "tsx",
      path.join(root, "tests/integration/volunteer-privacy.integration.ts"),
    ],
    { cwd: root, env, encoding: "utf8", timeout: 30_000 },
  );
  assert.notEqual(result.status, 0, `${label} should refuse`);
  const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  assert.match(output, /volunteer-privacy proof refused:/, output);
  assert.doesNotMatch(output, /proof client imported/);
  assert.doesNotMatch(output, /volunteer-privacy proof: ok/);
  console.log(`proof refusal: ${label} exit ${result.status}`);
}

const FAIL_TABLE = "volunteer_privacy_proof_fail_once";
const FAIL_FUNCTION = "volunteer_privacy_proof_fail_profile";
const FAIL_TRIGGER = "volunteer_privacy_proof_fail_profile";

async function main(): Promise<void> {
  if (process.env.VOLUNTEER_PRIVACY_PROOF_CHILD === "1") {
    refuse("child passed the URL guard.");
  }
  for (const [url, label] of [
    [undefined, "missing URL"],
    ["postgresql://volunteer_dev@127.0.0.1:56327/volunteer_service_proof", "other proof database"],
    ["postgresql://volunteer_dev:secret@127.0.0.1:56327/volunteer_privacy_proof", "password"],
    [
      "postgresql://volunteer_dev@127.0.0.1:56327/volunteer_privacy_proof?host=example.com",
      "host override",
    ],
    ["postgresql://volunteer_dev@8.8.8.8:56327/volunteer_privacy_proof", "non-loopback host"],
    ["postgresql://volunteer_dev@127.0.0.1:5432/volunteer_privacy_proof", "wrong port"],
  ] as const) {
    assert.notEqual(proofTargetError(url), null, label);
  }
  assert.equal(proofTargetError(PROOF_URL), null);
  assertChildRefuses(undefined, "missing URL");
  assertChildRefuses(
    "postgresql://volunteer_dev@127.0.0.1:56327/volunteer_service_proof",
    "other proof database",
  );
  assertChildRefuses(
    "postgresql://volunteer_dev@8.8.8.8:56327/volunteer_privacy_proof",
    "non-loopback host",
  );

  const { PrismaClient } = await import("../../src/generated/prisma/client");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const {
    REDACTED_NAME,
    REDACTED_VOLUNTEER_GRANT_TEXT,
    VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR,
    anonymizeEmail,
    eraseDataSubject,
    exportDataSubject,
    volunteerErasedAlias,
  } = await import("../../src/lib/data-subject-rights");
  const { subjectLedgerKey } = await import("../../src/lib/data-subject-rights/alias");
  const service = await import("../../src/lib/volunteer-program-service");
  console.log("proof client imported");

  const proof = new PrismaClient({
    adapter: new PrismaPg({ connectionString: PROOF_URL }),
  });
  const runId = randomUUID().slice(0, 8);
  const slugPrefix = `vp-priv-${runId}`;
  const adaEmail = `vpriv-${runId}-ada@example.com`;
  const graceEmail = `vpriv-${runId}-grace@example.com`;
  const erasedAda = anonymizeEmail(adaEmail);
  const catalogText = `SUBJECT CATALOG WAIVER ${runId}`;
  const unrelatedCatalog = `UNRELATED CATALOG WAIVER ${runId}`;
  const acceptanceText = `I accept the volunteer waiver for proof ${runId}.`;
  const acceptanceHash = `hash-${runId}`;

  function assertSubjectProfiles(
    artifact: Awaited<ReturnType<typeof exportDataSubject>>,
    expected: Array<{ id: string; email: string; emailNormalized: string; name: string; status: string; createdAt: Date; updatedAt: Date }>,
  ): void {
    const profiles = artifact.bundle.models.VolunteerProfile;
    assert.deepEqual(artifact.bundle.volunteerProfiles, profiles);
    assert.deepEqual(JSON.parse(artifact.json).models.VolunteerProfile, profiles);
    assert.deepEqual(
      profiles.map(({ id, email, emailNormalized, name, status, createdAt, updatedAt }) => ({ id, email, emailNormalized, name, status, createdAt, updatedAt })),
      [...expected].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map((row, index) => ({
        id: `row-${index + 1}`, email: row.email.toLowerCase(), emailNormalized: row.emailNormalized.toLowerCase(), name: row.name, status: row.status,
        createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
      })),
    );
    assert.ok(profiles.every(row => row.eventId === undefined));
    for (const row of expected) assert.equal(artifact.json.includes(row.id), false);
    for (const foreign of [graceEmail, "Grace Hopper", "555-0199", "Unrelated subject", "Grace only"]) {
      assert.equal(artifact.json.includes(foreign), false);
    }
    assert.deepEqual(artifact.bundle.volunteerWaiverAcceptances, []);
    for (const withheld of [acceptanceText, acceptanceHash, catalogText, unrelatedCatalog]) {
      assert.equal(artifact.json.includes(withheld), false);
    }
  }

  async function dropFailureHook(): Promise<void> {
    await proof.$executeRawUnsafe(
      `DROP TRIGGER IF EXISTS ${FAIL_TRIGGER} ON "VolunteerProfile"`,
    );
    await proof.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${FAIL_FUNCTION}()`);
    await proof.$executeRawUnsafe(`DROP TABLE IF EXISTS ${FAIL_TABLE}`);
  }

  async function armFailureHook(): Promise<void> {
    await dropFailureHook();
    await proof.$executeRawUnsafe(
      `CREATE TABLE ${FAIL_TABLE} (armed boolean NOT NULL)`,
    );
    await proof.$executeRawUnsafe(
      `INSERT INTO ${FAIL_TABLE} (armed) VALUES (TRUE)`,
    );
    await proof.$executeRawUnsafe(`
      CREATE FUNCTION ${FAIL_FUNCTION}()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        IF NEW.name = 'Redacted' AND EXISTS (
          SELECT 1 FROM ${FAIL_TABLE} WHERE armed
        ) THEN
          RAISE EXCEPTION 'volunteer_privacy_proof induced profile failure'
            USING ERRCODE = 'P0001';
        END IF;
        RETURN NEW;
      END;
      $$;
    `);
    await proof.$executeRawUnsafe(`
      CREATE TRIGGER ${FAIL_TRIGGER}
      BEFORE UPDATE ON "VolunteerProfile"
      FOR EACH ROW
      EXECUTE FUNCTION ${FAIL_FUNCTION}()
    `);
  }

  async function cleanup(): Promise<void> {
    await dropFailureHook();
    const events = await proof.event.findMany({
      where: { slug: { startsWith: slugPrefix } },
      select: { id: true },
    });
    const ids = events.map((event) => event.id);
    const requests = await proof.dataSubjectRequest.findMany({
      where: { requestedByClerkId: "user_ProofAdmin" },
      select: { id: true },
    });
    const requestIds = requests.map((request) => request.id);
    if (requestIds.length > 0) {
      await proof.auditLog.deleteMany({ where: { entityId: { in: requestIds } } });
      await proof.dataSubjectRequest.deleteMany({ where: { id: { in: requestIds } } });
    }
    if (ids.length === 0) return;
    await proof.volunteerWaiverAcceptance.deleteMany({ where: { eventId: { in: ids } } });
    await proof.volunteerBenefitGrant.deleteMany({
      where: { profile: { eventId: { in: ids } } },
    });
    await proof.volunteerProfile.deleteMany({ where: { eventId: { in: ids } } });
    await proof.volunteerProgram.deleteMany({ where: { eventId: { in: ids } } });
    await proof.volunteerWaiverVersion.deleteMany({ where: { eventId: { in: ids } } });
    await proof.registration.deleteMany({ where: { eventId: { in: ids } } });
    await proof.ticketType.deleteMany({ where: { eventId: { in: ids } } });
    await proof.event.deleteMany({ where: { id: { in: ids } } });
  }

  try {
    await dropFailureHook();
    const profileTable = await proof.$queryRawUnsafe<Array<{ reg: string | null }>>(
      `SELECT to_regclass('"VolunteerProfile"')::text AS reg`,
    );
    if (profileTable[0]?.reg == null) {
      refuse("VolunteerProfile is missing. Apply committed migrations to the proof database. Do not seed.");
    }

    const primary = await proof.event.create({
      data: {
        name: "Privacy proof primary",
        slug: `${slugPrefix}-primary`,
        startDate: new Date("2027-09-01T13:00:00.000Z"),
        endDate: new Date("2027-09-02T21:00:00.000Z"),
      },
      select: { id: true },
    });
    const otherEvent = await proof.event.create({
      data: {
        name: "Privacy proof other",
        slug: `${slugPrefix}-other`,
        startDate: new Date("2027-09-03T13:00:00.000Z"),
        endDate: new Date("2027-09-03T21:00:00.000Z"),
      },
      select: { id: true },
    });
    const version = await proof.volunteerWaiverVersion.create({
      data: {
        eventId: primary.id,
        version: 3,
        text: catalogText,
        textSha256: `catalog-${runId}`,
        createdById: "proof_organizer",
      },
    });
    await proof.volunteerWaiverVersion.create({
      data: {
        eventId: otherEvent.id,
        version: 1,
        text: unrelatedCatalog,
        textSha256: `unrelated-${runId}`,
        createdById: "proof_organizer",
      },
    });
    const legacyAda = adaEmail.toUpperCase();
    const live = await proof.volunteerProfile.create({
      data: {
        eventId: primary.id,
        email: legacyAda,
        emailNormalized: legacyAda,
        name: "Ada Lovelace",
        phone: "555-0100",
        interests: ["check-in", "other"],
        availability: "Mornings",
        skills: "Desks",
        otherHelp: "Anywhere useful",
        internalNotes: "Called Tuesday",
        status: "APPROVED",
        statusUpdatedAt: new Date("2026-06-01T00:00:00.000Z"),
        statusUpdatedById: "proof_organizer",
      },
    });
    const secondEventProfile = await proof.volunteerProfile.create({
      data: {
        eventId: otherEvent.id,
        email: adaEmail,
        emailNormalized: adaEmail,
        name: "Ada Lovelace",
        phone: "555-0101",
        interests: ["usher"],
        availability: "Afternoons",
        skills: "Wayfinding",
        otherHelp: "",
        internalNotes: "Second event",
        status: "INTERESTED",
      },
    });
    const grace = await proof.volunteerProfile.create({
      data: {
        eventId: primary.id,
        email: graceEmail,
        emailNormalized: graceEmail,
        name: "Grace Hopper",
        phone: "555-0199",
        interests: ["slides"],
        availability: "All day",
        skills: "Compilers",
        otherHelp: "",
        internalNotes: "Unrelated subject",
        status: "CONTACTED",
        statusUpdatedById: adaEmail,
      },
    });
    const grant = await proof.volunteerBenefitGrant.create({
      data: {
        profileId: live.id,
        benefitKey: "shirt",
        labelSnapshot: `Shirt for ${adaEmail}`,
        conditionsSnapshot: "Hand to Ada at check-in",
        status: "FULFILLED",
        fulfilledAt: new Date("2026-06-02T15:00:00.000Z"),
        fulfilledById: "proof_organizer",
      },
    });
    await proof.volunteerBenefitGrant.create({
      data: {
        profileId: grace.id,
        benefitKey: "meal",
        labelSnapshot: `Meal for ${graceEmail}`,
        conditionsSnapshot: "Grace only",
        status: "PENDING",
        fulfilledById: adaEmail,
      },
    });
    const acceptance = await proof.volunteerWaiverAcceptance.create({
      data: {
        eventId: primary.id,
        profileId: live.id,
        waiverVersionId: version.id,
        textSnapshot: acceptanceText,
        textSha256: acceptanceHash,
        typedName: "Ada Lovelace",
        acceptedAt: new Date("2026-05-03T12:00:00.000Z"),
      },
    });
    const exported = await exportDataSubject(proof, {
      subjectEmail: `  ${adaEmail.toUpperCase()} `,
      requestedByClerkId: "user_ProofAdmin",
      eventId: primary.id,
    });
    assert.equal(exported.alreadyEmpty, false);
    assert.equal(exported.bundle.registrations.length, 0);
    assert.equal(exported.csv.includes("Ada"), false);
    assert.equal(exported.csv.includes(adaEmail), false);
    assert.match(exported.csv, /^registrationId,eventSlug,eventName,/);
    assertSubjectProfiles(exported, [live, secondEventProfile]);
    assert.equal(exported.json.includes(acceptanceText), false);
    assert.equal(exported.json.includes(acceptanceHash), false);
    assert.equal(exported.json.includes("Ada Lovelace"), true);
    assert.equal(exported.json.includes(`"version": 3`), false);
    assert.equal(exported.json.includes(catalogText), false);
    assert.equal(exported.json.includes(unrelatedCatalog), false);
    assert.equal(exported.json.includes(graceEmail), false);
    assert.equal(exported.json.includes("Grace Hopper"), false);
    assert.equal(exported.json.includes(`Meal for ${graceEmail}`), false);
    assert.equal(exported.json.includes("Called Tuesday"), false);
    assert.ok(exported.bundle.models.VolunteerProfile.every(row => row.internalNotes === "[redacted]"));
    assert.equal(exported.json.includes(`Shirt for ${adaEmail}`), false);
    assert.deepEqual(exported.bundle.volunteerBenefitGrants, [{
      id: "row-1", labelSnapshot: "[redacted]", conditionsSnapshot: "[redacted]",
      status: grant.status, fulfilledAt: grant.fulfilledAt!.toISOString(),
      createdAt: grant.createdAt.toISOString(), updatedAt: grant.updatedAt.toISOString(),
    }]);
    const request = await proof.dataSubjectRequest.findUniqueOrThrow({
      where: { id: exported.requestId },
    });
    assert.equal(request.eventId, primary.id);
    assert.equal(request.status, "COMPLETED");
    assert.equal(
      await proof.volunteerProfile.count({ where: { eventId: { in: [primary.id, otherEvent.id] } } }),
      3,
    );
    console.log("proof: volunteer-only export");

    await expectFailure(async () => {
      await eraseDataSubject(proof, {
        subjectEmail: adaEmail,
        requestedByClerkId: "user_ProofAdmin",
        eventId: primary.id,
        confirm: true,
      });
    }, VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR);
    const refusedProfile = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: live.id },
    });
    assert.equal(refusedProfile.name, "Ada Lovelace");
    assert.equal(refusedProfile.emailNormalized, legacyAda);
    assert.equal(refusedProfile.phone, "555-0100");
    assert.equal(refusedProfile.internalNotes, "Called Tuesday");
    assert.equal(refusedProfile.status, "APPROVED");
    const refusedGrant = await proof.volunteerBenefitGrant.findUniqueOrThrow({
      where: { id: grant.id },
    });
    assert.equal(refusedGrant.labelSnapshot, `Shirt for ${adaEmail}`);
    assert.equal(refusedGrant.benefitKey, "shirt");
    assert.equal(refusedGrant.status, "FULFILLED");
    assert.equal(refusedGrant.fulfilledById, "proof_organizer");
    const refusedAcceptance = await proof.volunteerWaiverAcceptance.findUniqueOrThrow({
      where: { id: acceptance.id },
      include: { waiverVersion: true },
    });
    assert.equal(refusedAcceptance.typedName, "Ada Lovelace");
    assert.equal(refusedAcceptance.textSnapshot, acceptanceText);
    assert.equal(refusedAcceptance.textSha256, acceptanceHash);
    assert.equal(refusedAcceptance.waiverVersion.version, 3);
    assert.equal(refusedAcceptance.waiverVersion.text, catalogText);
    const failed = await proof.dataSubjectRequest.findFirstOrThrow({
      where: { subjectEmail: subjectLedgerKey(adaEmail), type: "ERASURE" },
      orderBy: { requestedAt: "desc" },
    });
    assert.equal(failed.status, "FAILED");
    assert.equal(failed.notes, VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR);
    assert.equal(
      await proof.auditLog.count({
        where: { entityId: failed.id, action: "data_subject.erasure" },
      }),
      0,
    );
    const graceAfterRefusal = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: grace.id },
    });
    assert.equal(graceAfterRefusal.name, "Grace Hopper");
    const stillExports = await exportDataSubject(proof, {
      subjectEmail: adaEmail,
      requestedByClerkId: "user_ProofAdmin",
    });
    assertSubjectProfiles(stillExports, [live, secondEventProfile]);
    assert.equal(stillExports.json.includes(acceptanceText), false);
    console.log("proof: waiver refusal leaves evidence");

    await proof.volunteerWaiverAcceptance.delete({ where: { id: acceptance.id } });
    const ordinary = await eraseDataSubject(proof, {
      subjectEmail: adaEmail,
      requestedByClerkId: "user_ProofAdmin",
      confirm: true,
    });
    assert.equal(ordinary.status, "COMPLETED");
    assert.equal(ordinary.alreadyErased, false);
    assert.equal(ordinary.volunteerProfilesUpdated, 2);
    assert.equal(ordinary.volunteerBenefitGrantsUpdated, 1);
    assert.equal(ordinary.registrationsUpdated, 0);
    const liveAlias = volunteerErasedAlias(adaEmail, live.id);
    const otherAlias = volunteerErasedAlias(adaEmail, secondEventProfile.id);
    const anonymized = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: live.id },
    });
    assert.equal(anonymized.name, REDACTED_NAME);
    assert.equal(anonymized.email, liveAlias);
    assert.equal(anonymized.emailNormalized, liveAlias);
    assert.notEqual(liveAlias, erasedAda);
    assert.notEqual(liveAlias, otherAlias);
    assert.equal(anonymized.phone, null);
    assert.deepEqual(anonymized.interests, []);
    assert.equal(anonymized.availability, "");
    assert.equal(anonymized.skills, "");
    assert.equal(anonymized.otherHelp, "");
    assert.equal(anonymized.internalNotes, "");
    assert.equal(anonymized.status, "WITHDRAWN");
    assert.equal(anonymized.statusUpdatedAt, null);
    assert.equal(anonymized.statusUpdatedById, null);
    assert.equal(anonymized.eventId, primary.id);
    const anonymizedGrant = await proof.volunteerBenefitGrant.findUniqueOrThrow({
      where: { id: grant.id },
    });
    assert.equal(anonymizedGrant.labelSnapshot, REDACTED_VOLUNTEER_GRANT_TEXT);
    assert.equal(anonymizedGrant.conditionsSnapshot, REDACTED_VOLUNTEER_GRANT_TEXT);
    assert.equal(anonymizedGrant.benefitKey, "shirt");
    assert.equal(anonymizedGrant.status, "FULFILLED");
    assert.equal(
      anonymizedGrant.fulfilledAt?.toISOString(),
      "2026-06-02T15:00:00.000Z",
    );
    assert.equal(anonymizedGrant.fulfilledById, "proof_organizer");
    const otherEventProfile = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: secondEventProfile.id },
    });
    assert.equal(otherEventProfile.email, otherAlias);
    assert.equal(otherEventProfile.emailNormalized, otherAlias);
    assert.equal(otherEventProfile.status, "WITHDRAWN");
    const graceUntouched = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: grace.id },
    });
    assert.equal(graceUntouched.email, graceEmail);
    assert.equal(graceUntouched.name, "Grace Hopper");
    assert.equal(graceUntouched.internalNotes, "Unrelated subject");
    const repeat = await eraseDataSubject(proof, {
      subjectEmail: adaEmail,
      requestedByClerkId: "user_ProofAdmin",
      confirm: true,
    });
    assert.equal(repeat.alreadyErased, true);
    assert.equal(repeat.volunteerProfilesUpdated, 0);
    assert.equal(repeat.volunteerBenefitGrantsUpdated, 0);
    const repeatRow = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: live.id },
    });
    assert.equal(repeatRow.email, liveAlias);
    assert.equal(repeatRow.emailNormalized, liveAlias);
    const byOriginal = await exportDataSubject(proof, {
      subjectEmail: adaEmail,
      requestedByClerkId: "user_ProofAdmin",
    });
    const byExact = await exportDataSubject(proof, {
      subjectEmail: liveAlias,
      requestedByClerkId: "user_ProofAdmin",
    });
    const byCanonical = await exportDataSubject(proof, {
      subjectEmail: erasedAda,
      requestedByClerkId: "user_ProofAdmin",
    });
    assert.equal(byOriginal.alreadyEmpty, false);
    const redactedAlias = (row: typeof anonymized) => ({ ...row, email: "[redacted]", emailNormalized: "[redacted]" });
    assertSubjectProfiles(byOriginal, [redactedAlias(anonymized), redactedAlias(otherEventProfile)]);
    assertSubjectProfiles(byExact, [anonymized]);
    assert.equal(byCanonical.alreadyEmpty, true);
    console.log("proof: ordinary erasure and idempotence");

    const ticket = await proof.ticketType.create({
      data: {
        eventId: primary.id,
        name: "Proof admission",
        price: 0,
        quantity: 10,
      },
    });
    const skippedEmail = `vpriv-${runId}-skip@example.com`;
    const skippedErased = anonymizeEmail(skippedEmail);
    await proof.registration.create({
      data: {
        eventId: primary.id,
        ticketTypeId: ticket.id,
        firstName: REDACTED_NAME,
        lastName: REDACTED_NAME,
        email: skippedErased,
        phone: null,
      },
    });
    const skippedProfile = await proof.volunteerProfile.create({
      data: {
        eventId: otherEvent.id,
        email: skippedEmail,
        emailNormalized: skippedEmail,
        name: "Skip Volunteer",
        phone: "555-0166",
        interests: ["bags"],
        availability: "Morning",
        skills: "Line",
        otherHelp: "",
        internalNotes: "Must still erase",
        status: "INTERESTED",
      },
    });
    const skipped = await eraseDataSubject(proof, {
      subjectEmail: skippedEmail,
      requestedByClerkId: "user_ProofAdmin",
      confirm: true,
    });
    assert.equal(skipped.registrationsUpdated, 0);
    assert.equal(skipped.volunteerProfilesUpdated, 1);
    assert.equal(skipped.alreadyErased, false);
    const skippedRow = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: skippedProfile.id },
    });
    assert.equal(skippedRow.email, volunteerErasedAlias(skippedEmail, skippedProfile.id));
    assert.equal(skippedRow.emailNormalized, skippedRow.email);
    assert.notEqual(skippedRow.email, skippedErased);
    assert.equal(skippedRow.name, REDACTED_NAME);
    const skippedRegistration = await proof.registration.findFirstOrThrow({
      where: { eventId: primary.id, email: skippedErased },
    });
    assert.equal(skippedRegistration.email, skippedErased);
    console.log("proof: matching erased registration still erases the profile");

    const rollbackProfile = await proof.volunteerProfile.create({
      data: {
        eventId: primary.id,
        email: `vpriv-${runId}-rollback@example.com`,
        emailNormalized: `vpriv-${runId}-rollback@example.com`,
        name: "Rollback Volunteer",
        phone: "555-0155",
        interests: ["doors"],
        availability: "Early",
        skills: "Badges",
        otherHelp: "Signs",
        internalNotes: "Must survive the failure",
        status: "CONTACTED",
        statusUpdatedAt: new Date("2026-07-02T00:00:00.000Z"),
        statusUpdatedById: "proof_organizer",
      },
    });
    const rollbackEmail = `vpriv-${runId}-rollback@example.com`;
    await proof.volunteerBenefitGrant.create({
      data: {
        profileId: rollbackProfile.id,
        benefitKey: "badge",
        labelSnapshot: "Badge for Rollback Volunteer",
        conditionsSnapshot: "Photo id required",
        status: "PENDING",
      },
    });
    await armFailureHook();
    await expectFailure(async () => {
      await eraseDataSubject(proof, {
        subjectEmail: rollbackEmail,
        requestedByClerkId: "user_ProofAdmin",
        confirm: true,
      });
    }, /induced profile failure/);
    const rolled = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: rollbackProfile.id },
    });
    assert.equal(rolled.name, "Rollback Volunteer");
    assert.equal(rolled.email, rollbackEmail);
    assert.equal(rolled.internalNotes, "Must survive the failure");
    assert.equal(rolled.status, "CONTACTED");
    const rolledGrant = await proof.volunteerBenefitGrant.findFirstOrThrow({
      where: { profileId: rollbackProfile.id },
    });
    assert.equal(rolledGrant.labelSnapshot, "Badge for Rollback Volunteer");
    const rolledRequest = await proof.dataSubjectRequest.findFirstOrThrow({
      where: { subjectEmail: subjectLedgerKey(rollbackEmail), type: "ERASURE" },
      orderBy: { requestedAt: "desc" },
    });
    assert.equal(rolledRequest.status, "FAILED");
    assert.equal(
      await proof.auditLog.count({
        where: { entityId: rolledRequest.id, action: "data_subject.erasure" },
      }),
      0,
    );
    await proof.$executeRawUnsafe(`UPDATE ${FAIL_TABLE} SET armed = FALSE`);
    const retried = await eraseDataSubject(proof, {
      subjectEmail: rollbackEmail,
      requestedByClerkId: "user_ProofAdmin",
      confirm: true,
    });
    assert.equal(retried.volunteerProfilesUpdated, 1);
    assert.equal(retried.volunteerBenefitGrantsUpdated, 1);
    assert.equal(retried.alreadyErased, false);
    const retriedRow = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: rollbackProfile.id },
    });
    assert.equal(retriedRow.name, REDACTED_NAME);
    assert.equal(retriedRow.email, volunteerErasedAlias(rollbackEmail, rollbackProfile.id));
    assert.notEqual(retriedRow.email, anonymizeEmail(rollbackEmail));
    assert.equal(retriedRow.internalNotes, "");
    const retriedGrant = await proof.volunteerBenefitGrant.findFirstOrThrow({
      where: { profileId: rollbackProfile.id },
    });
    assert.equal(retriedGrant.labelSnapshot, REDACTED_VOLUNTEER_GRANT_TEXT);
    await dropFailureHook();
    console.log("proof: induced rollback then one successful retry");

    const actor = { id: "user_ProofAdmin" };
    const now = new Date("2026-11-05T15:00:00.000Z");
    const programConfig = {
      enabled: true,
      signupOpen: true,
      deadline: null,
      intro: "Tell us how you would like to help.",
      eligibility: "An organizer reviews each application.",
      interests: [
        { id: "check-in", label: "Check-in and registration", enabled: true },
      ],
      benefits: [
        {
          id: "shirt",
          label: "Volunteer shirt",
          conditions: "While supplies last.",
          enabled: true,
        },
      ],
      waiverRequired: false,
    };
    const savedProgram = await service.saveVolunteerProgram(
      primary.id,
      programConfig,
      actor,
      { now },
    );
    assert.equal(savedProgram.ok, true, JSON.stringify(savedProgram));
    const legacyEvent = await proof.event.create({
      data: {
        name: "Privacy proof legacy",
        slug: `${slugPrefix}-legacy`,
        startDate: new Date("2027-09-04T13:00:00.000Z"),
        endDate: new Date("2027-09-04T21:00:00.000Z"),
      },
      select: { id: true },
    });
    const decoyEvent = await proof.event.create({
      data: {
        name: "Privacy proof decoy",
        slug: `${slugPrefix}-decoy`,
        startDate: new Date("2027-09-05T13:00:00.000Z"),
        endDate: new Date("2027-09-05T21:00:00.000Z"),
      },
      select: { id: true },
    });
    const subjectHash = erasedAda.slice("erased+".length, erasedAda.indexOf("@"));
    const decoyEmail = `erased+${subjectHash}.zzzzzzzzzzzzzzzz@erased.invalid`;
    const decoy = await proof.volunteerProfile.create({
      data: {
        eventId: decoyEvent.id,
        email: decoyEmail,
        emailNormalized: decoyEmail,
        name: "Decoy Not Subject",
        phone: "555-0177",
        interests: ["decoy"],
        availability: "Never",
        skills: "None",
        otherHelp: "",
        internalNotes: "Unrelated alias shape",
        status: "INTERESTED",
      },
    });
    const legacyProfile = await proof.volunteerProfile.create({
      data: {
        eventId: legacyEvent.id,
        email: erasedAda.toUpperCase(),
        emailNormalized: erasedAda.toUpperCase(),
        name: "Legacy Ada",
        phone: "555-0188",
        interests: ["legacy"],
        availability: "Old",
        skills: "Canonical",
        otherHelp: "Keep alias",
        internalNotes: "Legacy canonical mailbox",
        status: "APPROVED",
        statusUpdatedAt: new Date("2026-06-03T00:00:00.000Z"),
        statusUpdatedById: "proof_organizer",
      },
    });
    const reapplied = await service.submitVolunteerApplication(
      primary.id,
      {
        name: "Ada Lovelace",
        email: `  ${adaEmail.toUpperCase()} `,
        phone: "555-0102",
        interests: ["check-in"],
        availability: "Evenings",
        skills: "Reapply",
        otherHelp: "",
      },
      { now },
    );
    assert.deepEqual(reapplied, { ok: true, value: { status: "accepted" } });
    const reapplyProfile = await proof.volunteerProfile.findFirstOrThrow({
      where: { eventId: primary.id, emailNormalized: adaEmail },
    });
    assert.notEqual(reapplyProfile.id, live.id);
    assert.equal(reapplyProfile.name, "Ada Lovelace");
    assert.equal(reapplyProfile.phone, "555-0102");
    assert.equal(reapplyProfile.internalNotes, "");
    assert.equal(
      await proof.volunteerWaiverAcceptance.count({ where: { profileId: reapplyProfile.id } }),
      0,
    );
    const duplicate = await service.submitVolunteerApplication(
      primary.id,
      {
        name: "Overwrite Ada",
        email: adaEmail,
        phone: "555-0199",
        interests: ["check-in"],
        availability: "Nights",
        skills: "Should not write",
        otherHelp: "",
      },
      { now },
    );
    assert.deepEqual(duplicate, reapplied);
    assert.equal(
      await proof.volunteerProfile.count({
        where: { eventId: primary.id, emailNormalized: adaEmail },
      }),
      1,
    );
    const duplicateRow = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: reapplyProfile.id },
    });
    assert.equal(duplicateRow.name, "Ada Lovelace");
    assert.equal(duplicateRow.phone, "555-0102");
    assert.equal(
      await proof.volunteerWaiverAcceptance.count({ where: { eventId: primary.id } }),
      0,
    );
    console.log("proof: new application serializes after erasure; duplicate writes nothing");

    const secondErase = await eraseDataSubject(proof, {
      subjectEmail: adaEmail,
      requestedByClerkId: "user_ProofAdmin",
      confirm: true,
    });
    assert.equal(secondErase.status, "COMPLETED");
    assert.equal(secondErase.alreadyErased, false);
    assert.equal(secondErase.volunteerProfilesUpdated, 2);
    assert.equal(secondErase.volunteerBenefitGrantsUpdated, 1);
    const reapplyAlias = volunteerErasedAlias(adaEmail, reapplyProfile.id);
    const reapplyRow = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: reapplyProfile.id },
    });
    assert.equal(reapplyRow.id, reapplyProfile.id);
    assert.equal(reapplyRow.email, reapplyAlias);
    assert.equal(reapplyRow.emailNormalized, reapplyAlias);
    assert.equal(reapplyRow.name, REDACTED_NAME);
    assert.equal(reapplyRow.phone, null);
    assert.equal(reapplyRow.skills, "");
    assert.equal(reapplyRow.status, "WITHDRAWN");
    assert.notEqual(reapplyAlias, liveAlias);
    const stableLive = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: live.id },
    });
    assert.equal(stableLive.email, liveAlias);
    assert.equal(stableLive.emailNormalized, liveAlias);
    const legacyRow = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: legacyProfile.id },
    });
    assert.equal(legacyRow.email, erasedAda);
    assert.equal(legacyRow.emailNormalized, erasedAda);
    assert.equal(legacyRow.name, REDACTED_NAME);
    assert.equal(legacyRow.phone, null);
    assert.equal(legacyRow.internalNotes, "");
    assert.equal(legacyRow.status, "WITHDRAWN");
    assert.notEqual(legacyRow.email, volunteerErasedAlias(adaEmail, legacyProfile.id));
    const reapplyGrant = await proof.volunteerBenefitGrant.findFirstOrThrow({
      where: { profileId: reapplyProfile.id },
    });
    assert.equal(reapplyGrant.profileId, reapplyProfile.id);
    assert.equal(reapplyGrant.benefitKey, "shirt");
    assert.equal(reapplyGrant.labelSnapshot, REDACTED_VOLUNTEER_GRANT_TEXT);
    assert.equal(reapplyGrant.conditionsSnapshot, REDACTED_VOLUNTEER_GRANT_TEXT);
    const decoyRow = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: decoy.id },
    });
    assert.equal(decoyRow.name, "Decoy Not Subject");
    assert.equal(decoyRow.email, decoyEmail);
    assert.equal(decoyRow.internalNotes, "Unrelated alias shape");
    const graceStill = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: grace.id },
    });
    assert.equal(graceStill.email, graceEmail);
    assert.equal(graceStill.name, "Grace Hopper");
    assert.equal(graceStill.internalNotes, "Unrelated subject");
    const foundAgain = await exportDataSubject(proof, {
      subjectEmail: adaEmail,
      requestedByClerkId: "user_ProofAdmin",
    });
    assertSubjectProfiles(foundAgain, [redactedAlias(stableLive), redactedAlias(otherEventProfile), redactedAlias(reapplyRow), legacyRow]);
    assert.equal(foundAgain.json.includes("Decoy Not Subject"), false);
    assert.equal(foundAgain.json.includes(graceEmail), false);
    assert.equal(foundAgain.json.includes("Ada Lovelace"), false);
    assert.equal(foundAgain.json.includes("555-0102"), false);
    const byReapplyAlias = await exportDataSubject(proof, {
      subjectEmail: reapplyAlias,
      requestedByClerkId: "user_ProofAdmin",
    });
    assertSubjectProfiles(byReapplyAlias, [reapplyRow]);
    const byLegacy = await exportDataSubject(proof, {
      subjectEmail: erasedAda,
      requestedByClerkId: "user_ProofAdmin",
    });
    assertSubjectProfiles(byLegacy, [legacyRow]);
    const third = await eraseDataSubject(proof, {
      subjectEmail: adaEmail,
      requestedByClerkId: "user_ProofAdmin",
      confirm: true,
    });
    assert.equal(third.alreadyErased, true);
    assert.equal(third.volunteerProfilesUpdated, 0);
    assert.equal(third.volunteerBenefitGrantsUpdated, 0);
    const thirdRow = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: reapplyProfile.id },
    });
    assert.equal(thirdRow.email, reapplyAlias);
    console.log("proof: erase, reapply, erase finds both aliases");

    const waiverEvent = await proof.event.create({
      data: {
        name: "Privacy proof service waiver",
        slug: `${slugPrefix}-service-waiver`,
        startDate: new Date("2027-09-06T13:00:00.000Z"),
        endDate: new Date("2027-09-06T21:00:00.000Z"),
      },
      select: { id: true },
    });
    const waiverEmail = `vpriv-${runId}-waived@example.com`;
    const waiverText = `Service waiver wording ${runId}.`;
    const opened = await service.saveVolunteerProgram(
      waiverEvent.id,
      programConfig,
      actor,
      { now },
    );
    assert.equal(opened.ok, true, JSON.stringify(opened));
    const draft = await service.createVolunteerWaiverDraft(
      waiverEvent.id,
      { text: waiverText },
      actor,
      { now },
    );
    assert.equal(draft.ok, true, JSON.stringify(draft));
    if (!draft.ok) throw new Error("waiver draft was not saved");
    const approved = await service.approveVolunteerWaiverVersion(
      waiverEvent.id,
      draft.value.id,
      actor,
      { now },
    );
    assert.equal(approved.ok, true, JSON.stringify(approved));
    const selected = await service.selectCurrentVolunteerWaiverVersion(
      waiverEvent.id,
      draft.value.id,
      actor,
    );
    assert.equal(selected.ok, true, JSON.stringify(selected));
    const required = await service.saveVolunteerProgram(
      waiverEvent.id,
      { ...programConfig, waiverRequired: true },
      actor,
      { now },
    );
    assert.equal(required.ok, true, JSON.stringify(required));
    const waived = await service.submitVolunteerApplication(
      waiverEvent.id,
      {
        name: "Waived Person",
        email: waiverEmail,
        phone: "555-0133",
        interests: ["check-in"],
        availability: "Morning",
        skills: "Evidence",
        otherHelp: "",
        waiver: { accepted: true, version: 1, typedName: "Waived Person" },
      },
      { now },
    );
    assert.deepEqual(waived, { ok: true, value: { status: "accepted" } });
    const waivedProfile = await proof.volunteerProfile.findFirstOrThrow({
      where: { eventId: waiverEvent.id, emailNormalized: waiverEmail },
    });
    const waivedAcceptance = await proof.volunteerWaiverAcceptance.findFirstOrThrow({
      where: { profileId: waivedProfile.id },
    });
    assert.equal(waivedAcceptance.textSnapshot, waiverText);
    assert.equal(waivedAcceptance.typedName, "Waived Person");
    const waivedDuplicate = await service.submitVolunteerApplication(
      waiverEvent.id,
      {
        name: "Different Person",
        email: waiverEmail.toUpperCase(),
        phone: "555-0000",
        interests: ["check-in"],
        availability: "Late",
        skills: "No second acceptance",
        otherHelp: "",
        waiver: { accepted: true, version: 1, typedName: "Different Person" },
      },
      { now },
    );
    assert.deepEqual(waivedDuplicate, waived);
    assert.equal(
      await proof.volunteerProfile.count({ where: { eventId: waiverEvent.id } }),
      1,
    );
    assert.equal(
      await proof.volunteerWaiverAcceptance.count({ where: { eventId: waiverEvent.id } }),
      1,
    );
    assert.equal(waivedProfile.name, "Waived Person");
    await expectFailure(async () => {
      await eraseDataSubject(proof, {
        subjectEmail: waiverEmail,
        requestedByClerkId: "user_ProofAdmin",
        confirm: true,
      });
    }, VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR);
    const waivedAfter = await proof.volunteerProfile.findUniqueOrThrow({
      where: { id: waivedProfile.id },
    });
    assert.equal(waivedAfter.name, "Waived Person");
    assert.equal(waivedAfter.email, waiverEmail);
    assert.equal(waivedAfter.phone, "555-0133");
    assert.equal(waivedAfter.skills, "Evidence");
    const evidenceAfter = await proof.volunteerWaiverAcceptance.findUniqueOrThrow({
      where: { id: waivedAcceptance.id },
    });
    assert.equal(evidenceAfter.textSnapshot, waiverText);
    assert.equal(evidenceAfter.textSha256, waivedAcceptance.textSha256);
    assert.equal(evidenceAfter.typedName, "Waived Person");
    const waivedGrant = await proof.volunteerBenefitGrant.findFirstOrThrow({
      where: { profileId: waivedProfile.id },
    });
    assert.equal(waivedGrant.labelSnapshot, "Volunteer shirt");
    const waivedRequest = await proof.dataSubjectRequest.findFirstOrThrow({
      where: { subjectEmail: subjectLedgerKey(waiverEmail), type: "ERASURE" },
      orderBy: { requestedAt: "desc" },
    });
    assert.equal(waivedRequest.status, "FAILED");
    assert.equal(waivedRequest.notes, VOLUNTEER_WAIVER_ERASURE_MANUAL_REVIEW_ERROR);
    assert.equal(
      await proof.auditLog.count({
        where: { entityId: waivedRequest.id, action: "data_subject.erasure" },
      }),
      0,
    );
    console.log("proof: service acceptance fails manual review before writes");
    console.log("volunteer-privacy proof: ok");
  } finally {
    await cleanup().catch((error: unknown) => {
      console.error("volunteer-privacy proof cleanup failed", error);
    });
    await proof.$disconnect();
  }
}

async function expectFailure(
  run: () => Promise<unknown>,
  expected: string | RegExp,
): Promise<void> {
  let thrown: unknown;
  try {
    await run();
  } catch (error) {
    thrown = error;
  }
  assert.ok(thrown instanceof Error, "expected an error");
  if (typeof expected === "string") assert.equal(thrown.message, expected);
  else assert.match(thrown.message, expected);
}

void main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
