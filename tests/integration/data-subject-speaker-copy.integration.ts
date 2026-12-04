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

describeWithPostgres("speaker communication copied identity (#489)", getDb => {
  it("erases a communication copied from an account-owned CFP alternate mailbox", async () => {
    vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
    const f = fixture(getDb()), email = f.email("verified"), alternate = f.email("submission"), account = "user_speakercopy";
    try {
      await f.seed(); f.verified.set(email, [account]);
      const parent = await f.db.cfpSubmission.create({ data: { id: f.id("cfp"), eventId: f.id("event"), clerkUserId: account, email: alternate, firstName: "Synthetic", lastName: "Speaker", talkTitle: "Synthetic", talkAbstract: "Synthetic", bio: "Synthetic", talkFormat: "SESSION", talkLevel: "BEGINNER" } });
      const row = await f.db.speakerComm.create({ data: { eventId: f.id("event"), cfpSubmissionId: parent.id, recipientEmail: alternate, recipientName: "Synthetic Speaker", commType: "CFP_RECEIVED", subject: "Synthetic", body: "Synthetic" } });
      const other = await f.db.speakerComm.create({ data: { ...row, id: f.id("other"), recipientEmail: f.email("other"), recipientName: "Other Speaker" } });
      const exported = await exportDataSubject(f.wrap(f.db), f.input(email));
      expect(exported.bundle.models.SpeakerComm.length).toBe(1);
      expect(exported.bundle.models.SpeakerComm[0].recipientEmail).toBe("[redacted]");
      expect((await eraseDataSubject(f.wrap(f.db), f.input(email))).status).toBe("COMPLETED");
      expect((await f.db.speakerComm.findUniqueOrThrow({ where: { id: row.id } })).recipientEmail === alternate, "copied speaker mailbox survives COMPLETED").toBe(false);
      expect(JSON.stringify(await f.db.speakerComm.findUniqueOrThrow({ where: { id: other.id } })) === JSON.stringify(other)).toBe(true);
      await f.db.cfpSubmission.update({ where: { id: parent.id }, data: { email: alternate } });
      await f.db.speakerComm.update({ where: { id: row.id }, data: { recipientEmail: alternate, recipientName: row.recipientName } });
      const db = f.wrap(f.db), claim = await createErasureRequest(db, f.input(email));
      const subject = subjectCoverageContext({ subjectEmail: email, clerkIds: [account] });
      f.hooks.query = call => call.model === "speakerComm" && call.method === "updateMany" ? Promise.resolve({ count: 1 }) : call.run();
      const committed = await executeErasurePass(db, await discoverErasure(db, subject), claim);
      delete f.hooks.query;
      const verification = await verifyErasure(db, subject, committed.retained, claim);
      expect(verification.pending).toBe(true);
      const repaired = await executeErasurePass(db, verification.observation, claim);
      expect((await verifyErasure(db, subject, repaired.retained, claim)).pending).toBe(false);
    } finally { await f.cleanup(); await f.close(); vi.unstubAllEnvs(); }
  }, 60_000);
});
