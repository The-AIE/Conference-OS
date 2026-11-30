/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { fixture } from "./data-subject-erasure-fixture";
import { eraseDataSubject } from "@/lib/data-subject-rights";
import { volunteerErasedAlias } from "@/lib/data-subject-rights/alias";

describeWithPostgres("owned dependent erasure (#489)", getDb => {
 it("erases an alternate mailbox on a virtual registration anchored to a verified subject", async () => {
  vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
  const f = fixture(getDb()), email = f.email("subject"), account = "user_owneddependent";
  try {
   await f.seed(); f.verified.set(email, [account]);
   const parent = await f.registration("subject", email, { clerkUserId: account });
   const session = await f.db.session.create({ data: { eventId: f.id("event"), title: "Proof", startTime: new Date(), endTime: new Date(), virtualSession: { create: { provider: "ZOOM" } } }, include: { virtualSession: true } });
   const row = await f.db.virtualRegistration.create({ data: { virtualSessionId: session.virtualSession!.id, registrationId: parent.id, email: f.email("alternate"), firstName: "Synthetic Given", lastName: "Synthetic Family", organization: "Synthetic Organization" } });
   expect((await eraseDataSubject(f.wrap(f.db), f.input(email))).status).toBe("COMPLETED");
   const stored = await f.db.virtualRegistration.findUniqueOrThrow({ where: { id: row.id } });
   // Boolean assertions keep subject values out of failure output.
   expect(stored.email === volunteerErasedAlias(email, row.id)).toBe(true);
   expect(stored.firstName === "Redacted" && stored.lastName === "Redacted" && stored.organization === null).toBe(true);
  } finally {
   await f.db.virtualRegistration.deleteMany({ where: { virtualSession: { session: { eventId: f.id("event") } } } });
   await f.cleanup(); await f.close(); vi.unstubAllEnvs();
  }
 }, 60_000);
});
