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
import { discoverErasure } from "@/lib/data-subject-rights/erasure-discovery";
import { executeErasurePass } from "@/lib/data-subject-rights/erasure-pass";
import { verifyErasure } from "@/lib/data-subject-rights/erasure-verification";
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
      const enrichment = await f.db.crmContactEnrichment.create({ data: { contactId: contact.id, companyName: "Synthetic Company", jobTitle: "Synthetic Job" } });
      const foreignEnrichment = await f.db.crmContactEnrichment.create({ data: { contactId: foreignContact.id, companyName: "Purchaser Company" } });
      const foreignEula = await f.db.eulaAcceptance.create({ data: { ...acceptance, id: f.id("foreigneula"), acceptedByClerkId: "user_otherperson", acceptedByEmail: neighbour } });
      const linksBefore = await f.db.crmContactLink.findMany({ where: { contactId: foreignContact.id } });
      const exported = await exportDataSubject(f.wrap(f.db), f.input(email));
      for (const key of ["BroadcastRecipient", "CrmContact", "CrmContactLink", "CrmContactEnrichment", "EulaAcceptance"]) expect(exported.bundle.models[key].length, key).toBe(1);
      const result = await eraseDataSubject(f.wrap(f.db), f.input(email));
      expect(result.status).toBe("COMPLETED");
      expect(result.reason).toBe("COPIED_IDENTITY_ROWS_RETAINED");
      const request = await f.db.dataSubjectRequest.findUniqueOrThrow({ where: { id: result.requestId } });
      expect(request.notes).toBe("Erasure completed after catalog verification. COPIED_IDENTITY_ROWS_RETAINED: Linked records whose copied email did not match the owned registration were left unchanged and excluded from export. A registration link alone does not prove that these records belong to the subject.");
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
      expect((await f.db.crmContactEnrichment.findUniqueOrThrow({ where: { id: enrichment.id } })).companyName).toBe(null);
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
      const pending = await verifyErasure(db, subject, committed.retained, claim);
      expect(pending.pending).toBe(true);
      const repaired = await executeErasurePass(db, pending.observation, claim);
      expect((await verifyErasure(db, subject, repaired.retained, claim)).pending).toBe(false);
    } finally {
      await f.db.eulaAcceptance.deleteMany({ where: { id: { in: [f.id("eula"), f.id("foreigneula")] } } });
      await f.cleanup(); await f.close(); vi.unstubAllEnvs();
    }
  }, 60_000);
});
