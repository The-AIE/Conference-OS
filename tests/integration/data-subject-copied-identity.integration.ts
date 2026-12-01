/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { fixture } from "./data-subject-erasure-fixture";
import { exportDataSubject } from "@/lib/data-subject-rights";
import { createErasureRequest } from "@/lib/data-subject-rights/requests";
import { subjectCoverageContext } from "@/lib/data-subject-rights/coverage";
import { discoverErasure, inspectErasureObservation } from "@/lib/data-subject-rights/erasure-discovery";
import { executeErasurePass } from "@/lib/data-subject-rights/erasure-pass";
import { verifyErasure } from "@/lib/data-subject-rights/erasure-verification";
import { anonymizeEmail, volunteerErasedAlias } from "@/lib/data-subject-rights/alias";
import { eraseDataSubject } from "@/lib/data-subject-rights/erasure-orchestration";

describeWithPostgres("copied identity ownership (#489)", getDb => {
  it.each(["BroadcastRecipient", "CrmContact", "EulaAcceptance"])("erases the account owner's alternate identity in %s before completion", async model => {
    vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
    const f = fixture(getDb()), email = f.email("verified"), alternate = f.email("form"), account = "user_copiedidentity";
    try {
      await f.seed(); f.verified.set(email, [account]);
      const parent = await f.registration("parent", alternate, { clerkUserId: account });
      await f.db.broadcast.create({ data: { id: f.id("broadcast"), requestId: f.id("send"), eventId: f.id("event"), body: "Synthetic", audience: {}, audienceLabel: "Proof", createdBy: "admin_proof" } });
      const recipient = await f.db.broadcastRecipient.create({ data: { id: f.id("recipient"), broadcastId: f.id("broadcast"), registrationId: parent.id, email: alternate, name: "Synthetic Name", phone: "+12025550123", channel: "EMAIL" } });
      await f.db.organization.create({ data: { id: f.id("org"), name: "Synthetic" } });
      const contact = await f.db.crmContact.create({ data: { id: f.id("contact"), organizationId: f.id("org"), email: alternate, firstName: "Synthetic", lastName: "Name", phone: "+12025550123", companyName: "Synthetic", jobTitle: "Synthetic" } });
      await f.db.crmContactLink.create({ data: { contactId: contact.id, eventId: f.id("event"), subjectKind: "REGISTRATION", subjectId: parent.id } });
      const acceptance = await f.db.eulaAcceptance.create({ data: { id: f.id("eula"), version: "proof", acceptedByClerkId: account, acceptedByEmail: alternate, ipAddress: "192.0.2.1" } });
      const neighbour = f.email("purchaser");
      const foreignRecipient = await f.db.broadcastRecipient.create({ data: { ...recipient, id: f.id("foreignrecipient"), channel: "SMS", email: neighbour, name: "Purchaser" } });
      const foreignContact = await f.db.crmContact.create({ data: { ...contact, id: f.id("foreigncontact"), email: neighbour } });
      await f.db.crmContactLink.create({ data: { contactId: foreignContact.id, subjectKind: "REGISTRATION", subjectId: parent.id } });
      const enrichment = await f.db.crmContactEnrichment.create({ data: { contactId: contact.id, companyName: "Synthetic Company", jobTitle: "Synthetic Job", raw: { mailbox: alternate, nested: [`Contact ${alternate}`] } } });
      const foreignEnrichment = await f.db.crmContactEnrichment.create({ data: { contactId: foreignContact.id, companyName: "Purchaser Company" } });
      const foreignEula = await f.db.eulaAcceptance.create({ data: { ...acceptance, id: f.id("foreigneula"), acceptedByClerkId: "user_otherperson", acceptedByEmail: neighbour } });
      const linksBefore = await f.db.crmContactLink.findMany({ where: { contactId: foreignContact.id } });
      const exported = await exportDataSubject(f.wrap(f.db), f.input(email));
      for (const key of ["BroadcastRecipient", "CrmContact", "CrmContactLink", "CrmContactEnrichment", "EulaAcceptance"]) expect(exported.bundle.models[key].length, key).toBe(1);
      const result = await eraseDataSubject(f.wrap(f.db), f.input(email));
      expect(result.status).toBe("COMPLETED");
      expect(result.reason).toBe("COPIED_IDENTITY_ROWS_RETAINED");
      const request = await f.db.dataSubjectRequest.findUniqueOrThrow({ where: { id: result.requestId } });
      expect(request.notes).toBe("Erasure completed after catalog verification. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned parent were left unchanged and excluded from export. A parent link alone does not prove that these records belong to the subject.");
      const stored = model === "BroadcastRecipient" ? await f.db.broadcastRecipient.findUniqueOrThrow({ where: { id: recipient.id } })
        : model === "CrmContact" ? await f.db.crmContact.findUniqueOrThrow({ where: { id: contact.id } })
          : await f.db.eulaAcceptance.findUniqueOrThrow({ where: { id: acceptance.id } });
      const copy = "email" in stored ? stored.email : stored.acceptedByEmail;
      expect(copy === alternate, "original copied mailbox survives COMPLETED").toBe(false);
      expect(await f.db.broadcastRecipient.findUniqueOrThrow({ where: { id: foreignRecipient.id } })).toEqual(foreignRecipient);
      expect(await f.db.crmContact.findUniqueOrThrow({ where: { id: foreignContact.id } })).toEqual(foreignContact);
      expect(await f.db.crmContactEnrichment.findUniqueOrThrow({ where: { id: foreignEnrichment.id } })).toEqual(foreignEnrichment);
      expect(await f.db.crmContactLink.findMany({ where: { contactId: foreignContact.id } })).toEqual(linksBefore);
      expect(await f.db.eulaAcceptance.findUniqueOrThrow({ where: { id: foreignEula.id } })).toEqual(foreignEula);
      const storedContact = await f.db.crmContact.findUniqueOrThrow({ where: { id: contact.id } });
      const storedLinks = await f.db.crmContactLink.findMany({ where: { contactId: contact.id } });
      const storedEnrichment = await f.db.crmContactEnrichment.findUniqueOrThrow({ where: { id: enrichment.id } });
      expect(storedEnrichment.companyName).toBe(null);
      expect(JSON.stringify([storedContact, storedLinks, storedEnrichment]).includes(alternate), "copied mailbox survives in a contact column").toBe(false);
      const legal = await f.db.eulaAcceptance.findUniqueOrThrow({ where: { id: acceptance.id } });
      expect(legal.acceptedByClerkId === account && legal.ipAddress === null).toBe(true);
      // Start from a live parent again and suppress exactly one child write. Verification
      // must remain pending even though the parent was anonymized in the committed pass.
      await f.db.registration.update({ where: { id: parent.id }, data: { email: alternate } });
      await f.db.broadcastRecipient.update({ where: { id: recipient.id }, data: { email: alternate, name: recipient.name, phone: recipient.phone } });
      await f.db.crmContact.update({ where: { id: contact.id }, data: { email: alternate, firstName: contact.firstName, phone: contact.phone } });
      await f.db.eulaAcceptance.update({ where: { id: acceptance.id }, data: { acceptedByEmail: alternate, ipAddress: acceptance.ipAddress } });
      const db = f.wrap(f.db), claim = await createErasureRequest(db, f.input(email));
      const subject = subjectCoverageContext({ subjectEmail: email, clerkIds: [account] });
      const delegate = model[0].toLowerCase() + model.slice(1);
      f.hooks.query = call => call.model === delegate && call.method === "updateMany" ? Promise.resolve({ count: 1 }) : call.run();
      const committed = await executeErasurePass(db, await discoverErasure(db, subject), claim);
      delete f.hooks.query;
      await f.db.crmContactEnrichment.update({ where: { id: enrichment.id }, data: { raw: { mailbox: alternate } } });
      const pending = await verifyErasure(db, subject, committed.retained, claim);
      expect(pending.pending).toBe(true);
      const rawTargets = await inspectErasureObservation(db, pending.observation);
      expect(Object.hasOwn(rawTargets.find(t => t.model === "CrmContactEnrichment")!.delta, "raw")).toBe(true);
      const repaired = await executeErasurePass(db, pending.observation, claim);
      expect((await verifyErasure(db, subject, repaired.retained, claim)).pending).toBe(false);
      await f.db.crmContactEnrichment.update({ where: { id: enrichment.id }, data: { raw: { mailbox: alternate } } });
      const rawOnly = await verifyErasure(db, subject, repaired.retained, claim);
      expect(rawOnly.pending, "raw JSON alone must prevent completion").toBe(true);
      const rawRepair = await executeErasurePass(db, rawOnly.observation, claim);
      expect((await verifyErasure(db, subject, rawRepair.retained, claim)).pending).toBe(false);
    } finally {
      await f.db.eulaAcceptance.deleteMany({ where: { id: { in: [f.id("eula"), f.id("foreigneula")] } } });
      await f.cleanup(); await f.close(); vi.unstubAllEnvs();
    }
  }, 60_000);
  it.each(["two-step", "earlier-erasure", "unprovable-earlier-erasure", "changed-parent"])("keeps copied identity proof scoped across %s", async scenario => {
    vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
    const f = fixture(getDb()), email = f.email("account"), alternate = f.email("copy"), account = "user_copycontinuity";
    try {
      await f.seed(); f.verified.set(email, [account]);
      const parent = await f.registration("parent", alternate, { clerkUserId: account });
      await f.db.broadcast.create({ data: { id: f.id("broadcast"), requestId: f.id("send"), eventId: f.id("event"), body: "Synthetic", audience: {}, audienceLabel: "Proof", createdBy: "admin_proof" } });
      const recipient = await f.db.broadcastRecipient.create({ data: { broadcastId: f.id("broadcast"), registrationId: parent.id, email: alternate, name: "Synthetic", channel: "EMAIL" } });
      const foreign = await f.db.broadcastRecipient.create({ data: { ...recipient, id: f.id("foreign"), channel: "SMS", email: f.email("foreign") } });
      const otherParent = await f.registration("other-parent", anonymizeEmail(alternate));
      const otherCopy = await f.db.broadcastRecipient.create({ data: { ...recipient, id: f.id("other-copy"), registrationId: otherParent.id } });
      const db = f.wrap(f.db), subject = subjectCoverageContext({ subjectEmail: email, clerkIds: [account] });
      if (scenario === "changed-parent") {
        // No matched child in discovery: stale continuity must still be rejected.
        await f.db.broadcastRecipient.update({ where: { id: recipient.id }, data: { email: f.email("later") } });
        const claim = await createErasureRequest(db, f.input(email));
        const observation = await discoverErasure(db, subject);
        await f.db.registration.update({ where: { id: parent.id }, data: { email: f.email("changed") } });
        const refused = await executeErasurePass(db, observation, claim).then(() => false,
          error => error instanceof Error && error.message === "Erasure ownership changed");
        expect(refused, "changed identity must abort without exposing retained projections").toBe(true);
        expect((await f.db.registration.findUniqueOrThrow({ where: { id: parent.id } })).email === f.email("changed")).toBe(true);
      } else {
        if (scenario === "two-step") {
          expect((await eraseDataSubject(db, f.input(alternate))).status).toBe("COMPLETED");
          expect((await f.db.broadcastRecipient.findUniqueOrThrow({ where: { id: recipient.id } })).email === volunteerErasedAlias(alternate, recipient.id)).toBe(true);
          await f.db.broadcastRecipient.delete({ where: { id: foreign.id } });
        } else {
          // Exact state left by the earlier entry: owned parent erased, copy still live.
          await f.db.registration.update({ where: { id: parent.id }, data: { email: anonymizeEmail(scenario === "unprovable-earlier-erasure" ? email : alternate) } });
        }
        const exported = await exportDataSubject(db, f.input(email));
        expect(exported.bundle.models.BroadcastRecipient.length).toBe(scenario === "unprovable-earlier-erasure" ? 0 : 1);
        const result = await eraseDataSubject(db, f.input(email));
        expect(result.status).toBe("COMPLETED");
        expect(result.reason).toBe(scenario === "two-step" ? undefined : "COPIED_IDENTITY_ROWS_RETAINED");
        const stored = await f.db.broadcastRecipient.findUniqueOrThrow({ where: { id: recipient.id } });
        if (scenario === "unprovable-earlier-erasure") expect(stored).toEqual(recipient);
        else expect(stored.email === alternate).toBe(false);
        if (scenario === "earlier-erasure") expect(await f.db.broadcastRecipient.findUniqueOrThrow({ where: { id: otherCopy.id } })).toEqual(otherCopy);
        if (scenario === "earlier-erasure") expect(await f.db.broadcastRecipient.findUniqueOrThrow({ where: { id: foreign.id } })).toEqual(foreign);
      }
    } finally { await f.cleanup(); await f.close(); vi.unstubAllEnvs(); }
  }, 60_000);

  it("exports direct copies in full despite a foreign parent or an earlier transfer", async () => {
    vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
    const f = fixture(getDb()), email = f.email("direct");
    try {
      await f.seed();
      const foreignParent = await f.registration("foreign-parent");
      const ownParent = await f.registration("own-parent", email, { transferredAt: new Date() });
      await f.db.broadcast.create({ data: { id: f.id("broadcast"), requestId: f.id("send"), eventId: f.id("event"), body: "Synthetic", audience: {}, audienceLabel: "Proof", createdBy: "admin_proof" } });
      const copy = await f.db.broadcastRecipient.create({ data: { broadcastId: f.id("broadcast"), registrationId: foreignParent.id, email, name: "Direct Subject", channel: "EMAIL" } });
      await f.db.organization.create({ data: { id: f.id("org"), name: "Synthetic" } });
      const contact = await f.db.crmContact.create({ data: { organizationId: f.id("org"), email, firstName: "Direct Subject", createdAt: new Date(0) } });
      await f.db.crmContactLink.create({ data: { contactId: contact.id, subjectKind: "REGISTRATION", subjectId: ownParent.id } });
      const db = f.wrap(f.db);
      const exported = await exportDataSubject(db, f.input(email));
      expect(exported.bundle.models.BroadcastRecipient.map(row => row.name)).toEqual(["Direct Subject"]);
      expect(exported.bundle.models.CrmContact.map(row => row.firstName)).toEqual(["Direct Subject"]);
      expect((await eraseDataSubject(db, f.input(email))).status).toBe("COMPLETED");
      expect((await f.db.broadcastRecipient.findUniqueOrThrow({ where: { id: copy.id } })).name).toBe("Redacted");
      expect(await f.db.registration.findUniqueOrThrow({ where: { id: foreignParent.id } })).toEqual(foreignParent);
    } finally { await f.cleanup(); await f.close(); vi.unstubAllEnvs(); }
  }, 60_000);

});
