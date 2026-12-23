/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { expect, it, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import pg from "pg";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { proofTarget, runProof } from "./data-subject-proof-helpers";
import { exportDataSubject } from "@/lib/data-subject-rights/export";
import * as discovery from "@/lib/data-subject-rights/erasure-discovery";
import { collectSubjectExport } from "@/lib/data-subject-rights/export-read";
import { EXPORT_POLICIES } from "@/lib/data-subject-rights/export-fields";
import { subjectLedgerKey } from "@/lib/data-subject-rights/alias";
import { findIdsByLowerEmail } from "@/lib/data-subject-rights/email-lookup";
import { sealRegistrationAnswerValue } from "@/lib/registration-answer-encryption";
import { sealJsonField, FIELD_AAD } from "@/lib/field-encryption";
import { verifyDsarIndexes } from "../../scripts/dsar-index-validity.mjs";
vi.mock("@/lib/identity/provider", () => ({ findUserIdsWithVerifiedEmail: async () => ["user_SyntheticAda"] }));
const email = "synthetic-ada@example.invalid", other = "synthetic-bob@example.invalid";
const foreignText = `${other} Bob Brown +45 20.25.55.01`;
const stamp = new Date("2026-01-01T00:00:00.000Z");

describeWithPostgres("catalog subject export PostgreSQL proof", getDb => {
  it("proves multi-model artifacts, one-connection snapshots, keyed receipts and unchanged sources", async () => {
    // The harness owns this server; the proof never consumes an ambient datasource.
    await getDb().client.$executeRawUnsafe("CREATE DATABASE dsar_coverage_proof");
    const target = new URL(getDb().databaseUrl); target.pathname = "/dsar_coverage_proof";
    const url = proofTarget(target.href).href;
    execFileSync("npx", ["prisma", "migrate", "deploy"], { env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 1, connectionTimeoutMillis: 5000 }) });
    const control = new pg.Client({ connectionString: url });
    vi.stubEnv("SECRETS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", randomBytes(32).toString("hex"));
    await runProof(async () => {
      await control.connect();
      await verifyDsarIndexes(url, "prisma/migrations");
      const organization = await db.organization.create({ data: { name: "Synthetic organization" } });
      const event = await db.event.create({ data: { name: "Synthetic event", slug: "export-proof", startDate: stamp, endDate: stamp,
        ticketTypes: { create: { name: "Pass", price: 100, quantity: 50 } },
        registrationQuestions: { create: { label: "Dietary requirements", type: "TEXT", displayOrder: 0 } },
      }, include: { ticketTypes: true, registrationQuestions: true } });
      const registration = await db.registration.create({ data: { eventId: event.id, ticketTypeId: event.ticketTypes[0].id,
        firstName: "Ada", lastName: "Synthetic", email, clerkUserId: "user_ForeignAccount",
        answers: { create: { questionId: event.registrationQuestions[0].id, value: sealJsonField(["Synthetic answer"], FIELD_AAD.REGISTRATION_ANSWER_SENSITIVE) } },
        directoryProfile: { create: { eventId: event.id, bio: "Ada's biography" } },
      } });
      const neighbour = await db.registration.create({ data: { eventId: event.id, ticketTypeId: event.ticketTypes[0].id,
        firstName: "Bob", lastName: "Brown", email: other, phone: "+45 20.25.55.01" } });
      await db.userProfile.create({ data: { clerkUserId: "user_ForeignAccount", bio: foreignText } });
      await db.userProfile.create({ data: { clerkUserId: "user_SyntheticAda", bio: "Verified account biography" } });
      await db.ticketOrder.create({ data: { requestKey: "synthetic-request", eventId: event.id,
        purchaserFirstName: "Bob", purchaserLastName: "Brown", purchaserEmail: other,
        billingCompany: foreignText, billingContactName: "ForeignBillingContact", billingEmail: email, billingAddress: foreignText,
        amountCents: 100, dueAt: stamp } });
      const group = await db.groupOrder.create({ data: { requestKey: "synthetic-group", eventId: event.id, ticketTypeId: event.ticketTypes[0].id,
        purchaserFirstName: "Bob", purchaserLastName: "Brown", purchaserEmail: other,
        quantity: 2, unitPriceCents: 100, amountCents: 200, paymentMethod: "INVOICE", claimExpiresAt: stamp } });
      await db.groupSeat.create({ data: { groupOrderId: group.id, inviteEmail: email } });
      await db.groupSeat.create({ data: { groupOrderId: group.id, inviteEmail: other } });
      const volunteer = await db.volunteerProfile.create({ data: { eventId: event.id, email, emailNormalized: email, name: "Ada Synthetic" } });
      await db.volunteerBenefitGrant.create({ data: { profileId: volunteer.id, benefitKey: "pass", labelSnapshot: foreignText, conditionsSnapshot: foreignText } });
      const contact = await db.crmContact.create({ data: { organizationId: organization.id, email, firstName: "Ada",
        enrichment: { create: { companyName: "Synthetic company", raw: { [other]: foreignText } } } } });
      await db.crmContact.create({ data: { organizationId: organization.id, email: other, firstName: "Bob", phone: "+45 20.25.55.01" } });
      await db.crmContactLink.create({ data: { contactId: contact.id, subjectKind: "REGISTRATION", subjectId: registration.id } });
      await db.attendeeConsent.create({ data: { attendeeEmail: email, purpose: "sponsor_data_sharing", consentText: foreignText, granted: true } });
      await db.commPreference.create({ data: { email, channel: "email", category: "transactional" } });
      await db.directoryConnection.create({ data: { eventId: event.id, fromRegistrationId: registration.id, toRegistrationId: neighbour.id } });
      await db.session.create({ data: { eventId: event.id, title: "Synthetic session", startTime: stamp, endTime: stamp,
        speakerClerkUserId: "user_SyntheticAda", speakerName: foreignText } });
      await db.bugReport.create({ data: { title: foreignText, description: foreignText, reporterEmail: email, pageContext: { recipients: { [other]: foreignText } } } });
      for (const actorId of ["user_SyntheticAda", "user_Staff"]) {
        await db.auditLog.create({ data: { actorType: "HUMAN", actorId, action: "ordinary", entityType: "Registration", entityId: registration.id, diff: { [other]: foreignText } } });
        await db.domainEvent.create({ data: { actorType: "HUMAN", actorId, name: "ordinary", payload: { [other]: foreignText } } });
      }
      const historical = await db.dataSubjectRequest.create({ data: { type: "EXPORT", status: "COMPLETED", subjectEmail: email } });
      await db.auditLog.create({ data: { actorType: "HUMAN", actorId: "user_Staff", action: "data_subject.export", createdAt: stamp,
        entityType: "DataSubjectRequest", entityId: historical.id, diff: { subjectEmail: email, [other]: foreignText } } });
      const tables = ["Registration", "RegistrationAnswer", "DirectoryProfile", "UserProfile", "TicketOrder", "GroupOrder", "GroupSeat",
        "VolunteerProfile", "VolunteerBenefitGrant", "CrmContact", "CrmContactEnrichment", "CrmContactLink", "AttendeeConsent", "CommPreference",
        "DirectoryConnection", "Session", "BugReport", "AuditLog", "DomainEvent", "DataSubjectRequest", "Event", "Organization"];
      const snapshot = async () => {
        const result: Record<string, Record<string, unknown>[]> = {};
        for (const table of tables) result[table] = (await control.query<Record<string, unknown>>(`SELECT * FROM "${table}" ORDER BY id`)).rows;
        return result;
      };
      const before = await snapshot();
      const expected = Object.fromEntries(EXPORT_POLICIES.map(p => [p.model, 0]));
      for (const model of tables.filter(t => !["GroupOrder", "DataSubjectRequest", "Event", "Organization"].includes(t))) expected[model] = 1;
      expected.AuditLog = 2;
      const first = await exportDataSubject(db, { subjectEmail: email, requestedByClerkId: "user_Operator" });
      expect(Object.fromEntries(Object.entries(first.bundle.models).map(([model, rows]) => [model, rows.length]))).toEqual(expected);
      expect(first.bundle.models.RegistrationAnswer[0].value).toEqual(["Synthetic answer"]);
      expect(first.bundle.models.UserProfile[0].bio).toBe("Verified account biography");
      expect(first.bundle.models.TicketOrder[0].billingContactName).toBe("[redacted]");
      expect(JSON.parse(first.json)).toEqual(first.bundle);
      expect(first.csv.split(/\r?\n/)[1]).toContain("row-1");
      // Only the historical process receipt has this timestamp; count alone cannot prove its inclusion.
      expect(first.bundle.models.AuditLog.filter(row => row.createdAt === stamp.toISOString())).toHaveLength(1);
      for (const value of [other, "Bob", "Brown", "ForeignBillingContact", "+45 20.25.55.01", "user_ForeignAccount"]) {
        expect(first.json).not.toContain(value); expect(first.csv).not.toContain(value);
      }
      const second = await exportDataSubject(db, { subjectEmail: email, requestedByClerkId: "user_Operator" });
      expect(second.bundle.models).toEqual(first.bundle.models);
      expect(second.csv).toBe(first.csv);
      const after = await snapshot();
      for (const table of tables) expect(after[table].filter(row => before[table].some(old => old.id === row.id)), table).toEqual(before[table]);
      const requests = after.DataSubjectRequest.filter(row => row.id !== historical.id);
      expect(requests).toHaveLength(2);
      for (const row of requests) expect(row).toMatchObject({ subjectEmail: subjectLedgerKey(email), status: "COMPLETED", notes: "Export completed.", resultUrl: null });
      const receipts = after.AuditLog.filter(row => !before.AuditLog.some(old => old.id === row.id));
      expect(receipts).toHaveLength(2);
      for (const row of receipts) {
        expect(row.diff).toMatchObject({ subjectKey: subjectLedgerKey(email), modelCounts: expected, formatVersion: 2 });
        expect(JSON.stringify(row)).not.toContain(email);
      }
      await control.query(`CREATE FUNCTION reject_export_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.action = 'data_subject.export' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$`);
      await control.query('CREATE TRIGGER reject_export_receipt BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION reject_export_receipt()');
      await runProof(async () => {
        await expect(exportDataSubject(db, { subjectEmail: email, requestedByClerkId: "user_Operator" })).rejects.toThrow(/^EXPORT_FAILED$/);
        const failed = await db.dataSubjectRequest.findMany({ where: { id: { notIn: [historical.id, first.requestId, second.requestId] } } });
        expect(failed).toHaveLength(1);
        expect(failed[0]).toMatchObject({ status: "FAILED", notes: "EXPORT_FAILED", subjectEmail: subjectLedgerKey(email) });
        expect(await db.auditLog.count()).toBe(after.AuditLog.length);
      }, [async () => {
        await control.query('DROP TRIGGER reject_export_receipt ON "AuditLog"');
        await control.query('DROP FUNCTION reject_export_receipt()');
      }], []);
      // Exercise row-bound ciphertext in the same one-connection export path as the legacy fixture.
      const question = event.registrationQuestions[0];
      const rowBound = sealRegistrationAnswerValue(["Synthetic answer"], question.label, {
        registrationId: registration.id, questionId: question.id,
      });
      expect(rowBound).toEqual({ sealed: expect.stringMatching(/^enc:v1:row:/) });
      await db.registrationAnswer.updateMany({ where: { registrationId: registration.id }, data: { value: rowBound } });
      const rowBoundExport = await collectSubjectExport(db, { subjectEmail: email });
      expect(rowBoundExport.models.RegistrationAnswer[0].value).toEqual(["Synthetic answer"]);
      // Commit after all indexed discovery, before the first hydration query.
      // The application adapter still has only one connection.
      let transferred = false;
      const discover = discovery.discoverSubjectRows;
      const barrier = vi.spyOn(discovery, "discoverSubjectRows").mockImplementationOnce(async (...args) => {
        const observation = await discover(...args);
        expect(observation.ids.Registration).toContain(registration.id);
        expect(observation.ids.NewsletterSubscriber).toEqual([]);
        await control.query('BEGIN');
        try {
          await control.query('UPDATE "Registration" SET email = $1, "clerkUserId" = NULL, "transferredAt" = now() WHERE id = $2', [other, registration.id]);
          await control.query('INSERT INTO "NewsletterSubscriber" (id, email, source) VALUES ($1, $2, $3)', ["snapshot-insert", email, "proof"]);
          await control.query('COMMIT');
        } catch (error) { await control.query('ROLLBACK'); throw error; }
        transferred = true;
        return observation;
      });
      const during = await collectSubjectExport(db, { subjectEmail: email });
      barrier.mockRestore();
      expect(transferred).toBe(true);
      expect(during.models.Registration).toHaveLength(1);
      expect(during.models.RegistrationAnswer[0].value).toEqual(["Synthetic answer"]);
      expect(during.models.NewsletterSubscriber).toEqual([]);
      const next = await collectSubjectExport(db, { subjectEmail: email });
      expect(next.models.Registration).toEqual([]);
      expect(next.models.RegistrationAnswer).toEqual([]);
      expect(next.models.DirectoryProfile).toEqual([]);
      expect(next.models.NewsletterSubscriber).toHaveLength(1);
      // Natural plan at analyzed cardinality, separately from forced available-index checks.
      await control.query(`INSERT INTO "NewsletterSubscriber" (id, email, source)
        SELECT 'plan-' || n, 'plan-' || n || '@example.invalid', 'proof' FROM generate_series(1, 10000) n`);
      await control.query('ANALYZE "NewsletterSubscriber"');
      await findIdsByLowerEmail({ $queryRaw: async (query: { text: string; values: unknown[] }) => {
        for (const force of [false, true]) {
          await control.query(`SET enable_seqscan = ${force ? "off" : "on"}`);
          const plan = await control.query(`EXPLAIN (FORMAT JSON) ${query.text}`, query.values);
          expect(JSON.stringify(plan.rows)).toContain("NewsletterSubscriber_email_lower_idx");
        }
        return [];
      } }, "NewsletterSubscriber", "email", [email]);
    }, [], [() => db.$disconnect(), () => control.end(), async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); }]);
  }, 180_000);
});
