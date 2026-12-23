/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createSetsidPostgresRunner, describeWithPostgres } from "../helpers/postgres-harness";
import { fixture } from "./data-subject-erasure-fixture";
import { eraseDataSubject } from "@/lib/data-subject-rights";
import { DSAR_STALE_PROCESSING_MS } from "@/lib/data-subject-rights/requests";
import { ERASURE_PROCESS_ACTION, ERASURE_VERIFIED_ACTION, ERASURE_RECEIPT_COVERAGE } from "@/lib/data-subject-rights/receipts";
import * as verification from "@/lib/data-subject-rights/erasure-verification";

describeWithPostgres("execution-scoped erasure receipts (#570)", getDb => {
  it.each([true, false])("covers only this execution after interruption: %s", async (interrupt: boolean) => {
    vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "e".repeat(64));
    const f = fixture(getDb()), email = f.email("subject"), account = "user_receiptproof";
    const transcript: string[] = [];
    const verify = vi.spyOn(verification, "verifyErasure");
    try {
      await f.seed();
      await f.provenance();
      f.verified.set(email, [account]);
      const row = await f.db.session.create({ data: { id: f.id("session"), eventId: f.id("event"),
        title: "Synthetic", startTime: new Date(), endTime: new Date(),
        speakerClerkUserId: account, speakerBio: "Synthetic bio" } });
      const registration = await f.registration("registration", email);
      let terminalRegistration: typeof registration | undefined;
      let terminal: typeof row | undefined;
      let interruptedRequestId: string | undefined;
      if (interrupt) {
        const old = f.makeClient();
        let passWritten = false, stopped = false;
        // Existing injected DB boundary: after commit, deny every further query
        // from this execution, including its failure cleanup, as on connection loss.
        const interrupted = f.wrap(old, {
          query: async call => {
            if (stopped) throw new Error("STOP_AFTER_COMMITTED_ERASURE_PASS");
            const result = await call.run();
            if (call.tx && call.model === "auditLog" && call.method === "create" &&
                (call.args[0] as { data: { action: string } }).data.action === ERASURE_PROCESS_ACTION) passWritten = true;
            return result;
          },
          afterCommit: async () => {
            if (!passWritten) return;
            stopped = true;
            transcript.push("STOP_AFTER_COMMITTED_ERASURE_PASS");
            throw new Error("STOP_AFTER_COMMITTED_ERASURE_PASS");
          },
        });
        await expect(eraseDataSubject(interrupted, f.input(email))).rejects.toThrow("ERASURE_FAILED");
        expect(verify).not.toHaveBeenCalled();
        await old.$disconnect();
        const request = await f.db.dataSubjectRequest.findFirstOrThrow({ where: { eventId: f.id("event") } });
        expect(request.status).toBe("PROCESSING");
        interruptedRequestId = request.id;
        expect(await f.db.auditLog.count({ where: { entityId: request.id, action: ERASURE_PROCESS_ACTION } })).toBe(1);
        expect(await f.db.auditLog.count({ where: { entityId: request.id, action: ERASURE_VERIFIED_ACTION } })).toBe(0);
        terminal = await f.db.session.findUniqueOrThrow({ where: { id: row.id } });
        expect(terminal.speakerClerkUserId).toBeNull();
        expect(terminal.speakerBio).toBeNull();
        terminalRegistration = await f.db.registration.findUniqueOrThrow({ where: { id: registration.id } });
        expect(terminalRegistration.email === registration.email).toBe(false);
        expect(terminalRegistration.firstName === registration.firstName).toBe(false);
        expect(terminalRegistration.lastName === registration.lastName).toBe(false);
        transcript.push("committed session and registration anonymized; request still PROCESSING; no completion receipt");
        // Exercise existing stale admission deterministically; no sleep or replay.
        await f.db.dataSubjectRequest.update({ where: { id: request.id },
          data: { updatedAt: new Date(Date.now() - DSAR_STALE_PROCESSING_MS - 1000) } });
      }
      const fresh = f.wrap(f.makeClient());
      const result = await eraseDataSubject(fresh, f.input(email));
      expect(result.status).toBe("COMPLETED");
      expect(verify).toHaveBeenCalledTimes(1);
      const retained = verify.mock.calls[0][2];
      expect(retained.some(item => item.model === "Registration" && item.id === registration.id)).toBe(true);
      expect(retained.some(item => item.model === "Session" && item.id === row.id)).toBe(!interrupt);
      const snapshot: Awaited<ReturnType<typeof verification.verifyErasure>> = await verify.mock.results[0].value;
      expect(snapshot.pending).toBe(false);
      expect(snapshot.observation.retained.some(item => item.model === "Registration" && item.id === registration.id)).toBe(true);
      expect(snapshot.observation.retained.some(item => item.id === row.id)).toBe(!interrupt);
      const completedRow = await f.db.session.findUniqueOrThrow({ where: { id: row.id } });
      expect(completedRow.speakerClerkUserId).toBeNull();
      expect(completedRow.speakerBio).toBeNull();
      if (interrupt) {
        expect(completedRow).toEqual(terminal);
        expect(await f.db.registration.findUniqueOrThrow({ where: { id: registration.id } })).toEqual(terminalRegistration);
        expect(result.requestId === interruptedRequestId).toBe(false);
        expect((await f.db.dataSubjectRequest.findUniqueOrThrow({ where: { id: interruptedRequestId } })).status).toBe("FAILED");
        transcript.push("fresh execution completed; stale claim retired; session unchanged and absent from retained input; registration unchanged and present in retained input");
      }
      const receipts = await f.db.auditLog.findMany({ where: { entityId: result.requestId, action: ERASURE_VERIFIED_ACTION } });
      const events = await f.db.domainEvent.findMany({ where: { name: ERASURE_VERIFIED_ACTION,
        payload: { path: ["requestId"], equals: result.requestId } } });
      expect(receipts).toHaveLength(1);
      expect(events).toHaveLength(1);
      expect(events[0].payload).toEqual(receipts[0].diff);
      expect(Object.keys(receipts[0].diff as object).sort()).toEqual([
        "counts", "coverageStatement", "pass", "requestId", "status", "subjectKey", "verifiedAt",
      ]);
      expect(JSON.stringify([result, receipts, events]).includes(row.id)).toBe(false);
      expect(JSON.stringify([result, receipts, events]).includes(registration.id)).toBe(false);
      expect(receipts[0].diff).toHaveProperty("coverageStatement", ERASURE_RECEIPT_COVERAGE);
      expect(typeof (receipts[0].diff as Record<string, unknown>).coverageStatement).toBe("string");
      expect(createHash("sha256").update((receipts[0].diff as { coverageStatement: string }).coverageStatement).digest("hex")).toBe("a61db23397a37719bf0e75f10967f1478976534229e21cf087252b3c3c88a5a0");
      transcript.push("audit and domain completion receipts contain shared coverage statement");
      // Only fixed, non-identifying checkpoint labels reach the test transcript.
      console.info(transcript.join("\n"));
    } catch (error) {
      // Do not expose assertion values, Prisma parameters or subject identifiers.
      const location = error instanceof Error ? error.stack?.match(/data-subject-receipt-coverage\.integration\.ts:(\d+):(\d+)/) : undefined;
      throw new Error(`Receipt coverage proof failed${location ? ` at line ${location[1]}:${location[2]}` : ""}`);
    } finally {
      verify.mockRestore();
      await f.cleanup();
      await f.close();
      vi.unstubAllEnvs();
    }
  }, 60_000);
}, { runChild: createSetsidPostgresRunner() });
