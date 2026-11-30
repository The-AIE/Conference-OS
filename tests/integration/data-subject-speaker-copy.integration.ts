/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { fixture } from "./data-subject-erasure-fixture";
import { eraseDataSubject } from "@/lib/data-subject-rights/erasure-orchestration";

describeWithPostgres("speaker communication copied identity (#489)", getDb => {
  it("erases a communication copied from an account-owned CFP alternate mailbox", async () => {
    vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
    const f = fixture(getDb()), email = f.email("verified"), alternate = f.email("submission"), account = "user_speakercopy";
    try {
      await f.seed(); f.verified.set(email, [account]);
      const parent = await f.db.cfpSubmission.create({ data: { id: f.id("cfp"), eventId: f.id("event"), clerkUserId: account, email: alternate, firstName: "Synthetic", lastName: "Speaker", talkTitle: "Synthetic", talkAbstract: "Synthetic", bio: "Synthetic", talkFormat: "SESSION", talkLevel: "BEGINNER" } });
      const row = await f.db.speakerComm.create({ data: { eventId: f.id("event"), cfpSubmissionId: parent.id, recipientEmail: alternate, recipientName: "Synthetic Speaker", commType: "CFP_RECEIVED", subject: "Synthetic", body: "Synthetic" } });
      expect((await eraseDataSubject(f.wrap(f.db), f.input(email))).status).toBe("COMPLETED");
      expect((await f.db.speakerComm.findUniqueOrThrow({ where: { id: row.id } })).recipientEmail === alternate, "copied speaker mailbox survives COMPLETED").toBe(false);
    } finally { await f.cleanup(); await f.close(); vi.unstubAllEnvs(); }
  }, 60_000);
});
