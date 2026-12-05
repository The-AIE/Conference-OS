/**
 * Copyright (c) 2026 Mark R. Hinkle
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
import { afterEach, expect, it, vi } from "vitest";
import { describeWithPostgres } from "../helpers/postgres-harness";
import { subjectLedgerKey, anonymizeEmail, volunteerErasedAlias } from "@/lib/data-subject-rights/alias";
import { subjectCoverageContext } from "@/lib/data-subject-rights/coverage";
import { discoverErasure } from "@/lib/data-subject-rights/erasure-discovery";
import { executeErasurePass } from "@/lib/data-subject-rights/erasure-pass";
import type { DataSubjectDb, DataSubjectTransactionalDb } from "@/lib/data-subject-rights/subject";

describeWithPostgres("catalog erasure on PostgreSQL", getDb => {
 afterEach(() => vi.unstubAllEnvs());
 it("erases twice under unique constraints, retains a phone neighbour, retries serialization, and closes on timeout", async () => {
  vi.stubEnv("DATA_SUBJECT_ERASURE_KEY", "71".repeat(32));
  const db = getDb().client, peer = getDb().newClient(), email = "erasure-proof@example.test", phone = "5551234567";
  const subject = subjectCoverageContext({ subjectEmail: email, phones: [phone] });
  const event = await db.event.create({ data: { name: "Erasure proof", slug: "erasure-proof", startDate: new Date(), endDate: new Date(), ticketTypes: { create: { name: "General", price: 0, quantity: 10 } } }, include: { ticketTypes: true } });
  const registration = { eventId: event.id, ticketTypeId: event.ticketTypes[0].id, firstName: "Private", lastName: "Person", phone };
  const own = await db.registration.create({ data: { ...registration, email } });
  const neighbour = await db.registration.create({ data: { ...registration, email: "neighbour@example.test" } });
  const directory = await db.directoryProfile.create({ data: { registrationId: neighbour.id, eventId: event.id, bio: "Keep this" } });
  const session = await db.session.create({ data: { eventId: event.id, title: "Proof", startTime: new Date(), endTime: new Date(), virtualSession: { create: { provider: "ZOOM" } } }, include: { virtualSession: true } });
  const list = await db.inviteList.create({ data: { eventId: event.id, name: "Proof" } });
  const queue = await db.supportQueue.create({ data: { eventId: event.id, name: "Proof", slug: "proof" } });
  const support = await db.supportCase.create({ data: { eventId: event.id, queueId: queue.id, number: 1, subject: "Proof", fromEmail: "organizer@example.test" } });
  const insert = async (address: string) => Promise.all([
   db.newsletterSubscriber.create({ data: { email: address } }),
   db.virtualRegistration.create({ data: { virtualSessionId: session.virtualSession!.id, email: address, firstName: "Private", lastName: "Person" } }),
   db.invitee.create({ data: { inviteListId: list.id, email: address, name: "Private" } }),
   db.supportCaseParticipant.create({ data: { caseId: support.id, email: address, name: "Private", source: "MANUAL" } }),
  ]);
  const legacy = await insert(anonymizeEmail(email));
  const firstRows = await insert(email);
  const claim = await db.dataSubjectRequest.create({ data: { type: "ERASURE", status: "PROCESSING", subjectEmail: subjectLedgerKey(email), activeErasureKey: subjectLedgerKey(email) } });
  const observation = await discoverErasure(db, subject);
  // The competing writer runs outside the erasure callback, after its snapshot is established.
  let reached!: () => void, release!: () => void;
  const snapshot = new Promise<void>(resolve => { reached = resolve; });
  const changed = new Promise<void>(resolve => { release = resolve; });
  let attempts = 0;
  const errors: string[] = [];
  const racing = { ...db, $transaction: async (run: (tx: DataSubjectDb) => Promise<unknown>, options: object) => {
   const attempt = ++attempts;
   try { return await db.$transaction(async tx => {
    if (attempt === 1) { await tx.registration.findUniqueOrThrow({ where: { id: own.id } }); reached(); await changed; }
    return run(tx);
   }, options); } catch (error) { errors.push((error as { code: string }).code); throw error; }
  } } as unknown as DataSubjectTransactionalDb;
  const competing = (async () => { await snapshot; try { await peer.registration.update({ where: { id: own.id }, data: { firstName: "Concurrent" } }); } finally { release(); } })();
  const first = await executeErasurePass(racing, observation, claim);
  await competing;
  expect(errors).toEqual(["P2034"]); expect(attempts).toBe(2);
  expect(first.reason).toBe("PHONE_ONLY_ROWS_RETAINED");
  expect(await db.registration.findUnique({ where: { id: own.id } })).toMatchObject({ firstName: "Redacted", phone: null });
  await db.dataSubjectRequest.update({ where: { id: claim.id }, data: { status: "COMPLETED", activeErasureKey: null } });
  const secondRows = await insert(email), caseRows = await insert(email.toUpperCase());
  const second = await db.dataSubjectRequest.create({ data: { type: "ERASURE", status: "PROCESSING", subjectEmail: claim.subjectEmail, activeErasureKey: claim.subjectEmail } });
  await executeErasurePass(db, await discoverErasure(db, subject), second);
  const stored = await Promise.all([db.newsletterSubscriber.findMany(), db.virtualRegistration.findMany(), db.invitee.findMany(), db.supportCaseParticipant.findMany()]);
  for (const [index, rows] of stored.entries()) {
   expect(rows).toHaveLength(4);
   expect(rows.find(r => r.id === legacy[index].id)!.email).toBe(anonymizeEmail(email));
   for (const created of [firstRows, secondRows, caseRows]) expect(rows.find(r => r.id === created[index].id)!.email).toBe(volunteerErasedAlias(email, created[index].id));
  }
  const rediscovered = await discoverErasure(db, subject);
  for (const model of ["NewsletterSubscriber", "VirtualRegistration", "Invitee", "SupportCaseParticipant"]) expect(rediscovered.ids[model]).toHaveLength(4);
  expect(await db.registration.findUnique({ where: { id: neighbour.id } })).toEqual(neighbour);
  expect(await db.directoryProfile.findUnique({ where: { id: directory.id } })).toEqual(directory);
  const pending = await db.newsletterSubscriber.create({ data: { email } });
  const before = await db.auditLog.count();
  const timeout = { ...db, $transaction: async (run: (tx: DataSubjectDb) => Promise<unknown>, options: object) => db.$transaction(async tx => {
   await tx.newsletterSubscriber.update({ where: { id: pending.id }, data: { source: "rolled-back" } });
   await tx.$queryRaw`SELECT 1 AS slept FROM pg_sleep(0.1)`;
   return run(tx);
  }, { ...options, timeout: 50 }) } as unknown as DataSubjectTransactionalDb;
  const failure = await executeErasurePass(timeout, await discoverErasure(db, subject), second).catch(error => error);
  expect(failure).toMatchObject({ code: "ERASURE_TRANSACTION_TIMEOUT", message: "ERASURE_TRANSACTION_TIMEOUT" });
  expect(await db.newsletterSubscriber.findUnique({ where: { id: pending.id } })).toEqual(pending);
  expect(await db.auditLog.count()).toBe(before);
 }, 60_000);
});
