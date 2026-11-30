/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { fixture } from "./data-subject-erasure-fixture";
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
      expect((await eraseDataSubject(f.wrap(f.db), f.input(email))).status).toBe("COMPLETED");
      const stored = model === "BroadcastRecipient" ? await f.db.broadcastRecipient.findUniqueOrThrow({ where: { id: recipient.id } })
        : model === "CrmContact" ? await f.db.crmContact.findUniqueOrThrow({ where: { id: contact.id } })
          : await f.db.eulaAcceptance.findUniqueOrThrow({ where: { id: acceptance.id } });
      const copy = "email" in stored ? stored.email : stored.acceptedByEmail;
      expect(copy === alternate, "original copied mailbox survives COMPLETED").toBe(false);
    } finally {
      await f.db.eulaAcceptance.deleteMany({ where: { id: f.id("eula") } });
      await f.cleanup(); await f.close(); vi.unstubAllEnvs();
    }
  }, 60_000);
});
